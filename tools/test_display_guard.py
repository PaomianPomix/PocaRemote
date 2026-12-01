"""Windows regression harness for the separately compiled POCA_DISPLAY_TEST_FIXTURE only (no real desktop, hotkey, or driver)."""
import argparse
import ctypes as C
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import time
from ctypes import wintypes as W

K=C.WinDLL('kernel32',use_last_error=True)
def fn(name,returns,*args):
    f=getattr(K,name); f.restype=returns; f.argtypes=args; return f
create=fn('CreateFileMappingW',W.HANDLE,W.HANDLE,C.c_void_p,W.DWORD,W.DWORD,W.DWORD,W.LPCWSTR)
view=fn('MapViewOfFile',C.c_void_p,W.HANDLE,W.DWORD,W.DWORD,W.DWORD,C.c_size_t)
open_process=fn('OpenProcess',W.HANDLE,W.DWORD,W.BOOL,W.DWORD)
inherit=fn('SetHandleInformation',W.BOOL,W.HANDLE,W.DWORD,W.DWORD)
close=fn('CloseHandle',W.BOOL,W.HANDLE); unmap=fn('UnmapViewOfFile',W.BOOL,C.c_void_p)
ticks=fn('GetTickCount',W.DWORD)
class Block(C.Structure):
    _fields_=[(n,C.c_int32) for n in 'abi status output privacy can_private width height fps stop captured pulse viewer'.split()]

def wait(check):
    until=time.monotonic()+8
    while time.monotonic()<until:
        if check():return
        time.sleep(.03)
    raise AssertionError('fixture timed out')

def test(exe,case,check_modes=False):
    with tempfile.TemporaryDirectory(prefix='poca-display-fixture-') as tmp:
        d=Path(tmp);log=d/'actions.txt';env={**os.environ,'LOCALAPPDATA':tmp,'POCA_FIXTURE_LOG':str(log),'POCA_FIXTURE_CASE':case,
            'POCA_DISPLAY_TOOLS':'off' if case=='local-no-optin' else 'virtual' if case=='local-no-privacy' else 'privacy'}
        parent=sp.Popen([sys.executable,'-c','import time;time.sleep(60)'],creationflags=sp.CREATE_NO_WINDOW)
        hp=open_process(0x100000,True,parent.pid); sec=create(C.c_void_p(-1),None,4,0,C.sizeof(Block),None); addr=view(sec,0xf001f,0,0,0)
        assert hp and addr and inherit(sec,1,1); b=Block.from_address(addr); b.abi=324;b.width=1920;b.height=1080;b.fps=60;b.pulse=ticks()
        si=sp.STARTUPINFO(lpAttributeList={'handle_list':[hp,sec]});child=None
        try:
            child=sp.Popen([exe,'--inherited',str(sec),str(hp)],env=env,startupinfo=si,creationflags=sp.CREATE_NO_WINDOW)
            if case in ('missing','local-no-optin','attachfail','no-identity','slot-unavailable','slot-physical-drift'):
                assert child.wait(timeout=6)!=0
            else:
                wait(lambda:b.status==1);assert b.output==3
                # Pending capture never authorizes physical isolation, even with explicit local consent.
                b.privacy=1;wait(lambda:b.privacy==0);assert b.status==1;b.captured=1
                if case in ('nohotkey','local-no-privacy'):
                    assert b.can_private==0;b.privacy=1;wait(lambda:b.privacy==0);b.stop=1
                else:
                    assert b.can_private==1;b.viewer=ticks();b.privacy=1
                    if case!='privacyfail':
                        wait(lambda:b.status==2)
                        if case in ('off','slot-match'):b.privacy=0;wait(lambda:b.status==1);b.stop=1
                        elif case=='parent-death':parent.terminate();parent.wait(timeout=3)
                        elif case=='local-restore':sp.run([exe,'--restore'],env=env,check=True,stdout=sp.DEVNULL,timeout=3)
                        elif case in ('client-timeout','slot-disconnect'):b.viewer=ticks()-12500
                        elif case=='host-hung':b.pulse=ticks()-8000
                        else:b.stop=1
                child.wait(timeout=6)
            actions=log.read_text().splitlines() if log.exists() else []
            if case in ('missing','local-no-optin'):assert not actions
            elif case=='bad-layout':assert actions[-3:]==['physical-original','saved-local','unplug-owned'],actions
            elif case.startswith('slot-'):
                expected=['extended','only-virtual','physical-original']
                if case=='slot-match':expected.insert(2,'extended')
                if case=='slot-unavailable':expected=['physical-original']
                if case=='slot-physical-drift':expected=['extended','physical-original']
                assert actions==expected,actions
            elif case=='cold-slot':assert actions==['extended','only-virtual','physical-original'],actions
            else:
                assert actions[0]=='plug-owned' and actions[-2:]==['physical-original','unplug-owned'], actions
                assert ('only-virtual' in actions)==(case not in ('attachfail','no-identity','privacyfail','local-no-privacy','nohotkey'))
            if check_modes and (case.startswith('slot-') or case in ('cold-slot','cold-plug')):
                modes=(d/'actions.txt.modes').read_text().splitlines()
                primary='2560x1440 60000/1001'
                selected={'slot-size-fallback':'800x600 60/1','slot-rate-fallback':'2560x1440 60/1',
                          'slot-substitute':'1280x720 60000/1001'}.get(case,primary)
                expect=[]
                for op in actions:
                    if op=='plug-owned':expect.append('plug 2560x1440 59940/1000')
                    if op=='extended':expect.append('extend '+selected)
                    if op=='only-virtual':expect.append('private '+selected)
                    if op=='physical-original':expect.append('restore '+primary)
                assert modes==expect,(case,modes,expect)
            assert not (d/'PocaRemote/DisplayRecovery/v324.pending').exists()
        finally:
            if child and child.poll() is None:child.terminate();child.wait(timeout=3)
            if parent.poll() is None:parent.terminate();parent.wait(timeout=3)
            unmap(addr);close(sec);close(hp)

def stale(exe):
    with tempfile.TemporaryDirectory(prefix='poca-saved-fixture-') as tmp:
        d=Path(tmp); log=d/'actions.txt'; marker=d/'PocaRemote/DisplayRecovery/v324.pending'
        env={**os.environ,'LOCALAPPDATA':tmp,'POCA_FIXTURE_LOG':str(log)}
        def restore():return sp.run([exe,'--restore'],env=env,capture_output=True,timeout=4).returncode
        assert restore()==0 and not log.exists() and not marker.exists()
        marker.parent.mkdir(parents=True);marker.touch();env['POCA_FIXTURE_CASE']='saved-fail'
        assert restore()!=0 and marker.exists() and not log.exists()
        env['POCA_FIXTURE_CASE']='saved-ok'; assert restore()==0 and not marker.exists() and log.read_text().splitlines()==['saved-local']
        print('PASS: marker-gated orphan recovery (absent, failure, success)',flush=True)

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('fixture',type=Path)
    p.add_argument('--mode-326',action='store_true',help='also verify actual desktop modes across virtual, private, fallback and restore transitions')
    args=p.parse_args();exe=args.fixture.resolve()
    # Handshake before ever providing inherited handles. The shipping helper deliberately doesn't accept this option.
    if sp.run([exe,'--verify-fake-backend'],capture_output=True,timeout=4).stdout.strip()!=b'POCA_TEST_BACKEND_324':raise SystemExit('Refusing to run against a non-fixture binary')
    cases=('missing','local-no-optin','attachfail','no-identity','cold-plug','cold-slot','nohotkey','local-no-privacy','privacyfail','off','bad-layout','parent-death','local-restore','client-timeout','host-hung','ticket-revoked')
    if args.mode_326:cases+=('slot-match','slot-disconnect','slot-rate-fallback','slot-size-fallback','slot-substitute','slot-unavailable','slot-physical-drift')
    for case in cases:
        test(exe,case,args.mode_326);print('PASS:',case,flush=True)
    stale(exe)
if __name__=='__main__':main()
