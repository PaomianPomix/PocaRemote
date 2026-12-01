"""Isolated Windows ticket tests; only the temp account, fixture children and loopback sockets."""
import _winapi
import os
import select
import socket
import socketserver
import subprocess
import threading
import time


def start_parent(stack, root, exe, args, device_env, name):
    # Use the same Start-Process mechanism as the production Windows PowerShell launcher.
    pidfile=root/(name+'.pid'); script=root/'fixture-launcher.ps1'
    script.write_text('''$ErrorActionPreference='Stop'
$p=Start-Process -FilePath $env:FIXTURE_AGENT -ArgumentList "$env:FIXTURE_ARGS --launcher-pid $PID" -WorkingDirectory $env:FIXTURE_ROOT -WindowStyle Hidden -RedirectStandardError "$env:FIXTURE_PIDFILE.log" -PassThru
[IO.File]::WriteAllText($env:FIXTURE_PIDFILE,[string]$p.Id)
$p.WaitForExit()
''',encoding='utf-8-sig')
    env={**os.environ,**device_env,'FIXTURE_ROOT':str(root),'FIXTURE_PIDFILE':str(pidfile),'FIXTURE_AGENT':str(exe),
         'FIXTURE_ARGS':subprocess.list2cmdline([str(a) for a in args])}
    p=subprocess.Popen(['powershell.exe','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],
        env=env,cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
    def stop_parent():
        if p.poll() is None: p.terminate(); p.wait(timeout=4)
    stack.callback(stop_parent)
    end=time.monotonic()+8
    while time.monotonic()<end and not (pidfile.exists() and pidfile.stat().st_size): time.sleep(.04)
    # This handle refers to the exact newly spawned fixture, never a process found by name.
    handle=_winapi.OpenProcess(_winapi.SYNCHRONIZE|1,False,int(pidfile.read_text()))
    def ended(): return _winapi.WaitForSingleObject(handle,0)==0
    def cleanup():
        stop_parent()
        if _winapi.WaitForSingleObject(handle,4000)!=0:
            _winapi.TerminateProcess(handle,1); _winapi.WaitForSingleObject(handle,4000)
        _winapi.CloseHandle(handle)
    stack.callback(cleanup)
    return p,ended


def idle_proxy(stack, upstream_port, watchdog):
    # Like proxy_read_timeout: only WSS bytes *from* the server reset the clock.
    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            with self.server.lock:
                self.server.accepts+=1
                self.server.clients.add(self.request)
            try:
                with socket.create_connection(('127.0.0.1',upstream_port),timeout=4) as upstream:
                    edge=self.request; last=time.monotonic()
                    while True:
                        remaining=watchdog-(time.monotonic()-last)
                        if remaining<=0: self.server.timeouts+=1; return
                        for src in select.select([edge,upstream],[],[],remaining)[0]:
                            data=src.recv(65536)
                            if not data: return
                            if src is upstream: last=time.monotonic(); edge.sendall(data)
                            else: upstream.sendall(data)
            except OSError: pass
            finally:
                with self.server.lock:
                    self.server.clients.discard(self.request)

    class Proxy(socketserver.ThreadingTCPServer):
        daemon_threads=True

        def drop_fixture_connection(self):
            with self.lock:
                if len(self.clients)!=1: raise AssertionError('expected exactly one fixture connection')
                next(iter(self.clients)).shutdown(socket.SHUT_RDWR)

    server=Proxy(('127.0.0.1',0),Handler)
    server.lock=threading.Lock(); server.clients=set()
    server.port=server.server_address[1]; server.accepts=server.timeouts=0
    thread=threading.Thread(target=server.serve_forever,daemon=True); thread.start()
    stack.callback(server.server_close); stack.callback(server.shutdown)
    return server
