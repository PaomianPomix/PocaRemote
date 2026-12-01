"""Local M1 integration test: real pocad + Windows agent + Sunshine. No PIN,
existing device state, remote service, desktop capture, or system CA changes.
Run on Windows: python tools/account_lan_smoke.py --bin-dir dist/m1 (requires cryptography).
Add --account-ipv4-only for numeric HTTPS/WSS with no Sunshine or media listeners.
Add --display-host (322) and --ticket-agent (323) to compare against an unmodified M1 agent.
"""
import argparse
import base64
import datetime as dt
import http.client
import ipaddress
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET
from contextlib import ExitStack
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


def certificate(root, name, issuer=None, usage=None):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    dn = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = dt.datetime.now(dt.timezone.utc)
    is_ca = issuer is None
    signing_key = key if is_ca else issuer[1]
    b = (x509.CertificateBuilder().subject_name(dn).issuer_name(issuer[0].subject if issuer else dn)
         .public_key(key.public_key()).serial_number(x509.random_serial_number())
         .not_valid_before(now - dt.timedelta(minutes=1)).not_valid_after(now + dt.timedelta(hours=2))
         .add_extension(x509.BasicConstraints(ca=is_ca, path_length=0 if is_ca else None), critical=True)
         .add_extension(x509.KeyUsage(digital_signature=not is_ca, content_commitment=False,
                                      key_encipherment=usage == ExtendedKeyUsageOID.SERVER_AUTH,
                                      data_encipherment=False, key_agreement=False, key_cert_sign=is_ca,
                                      crl_sign=is_ca, encipher_only=False, decipher_only=False), critical=True)
         .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
         .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(signing_key.public_key()), critical=False))
    if usage:
        b = b.add_extension(x509.ExtendedKeyUsage([usage]), critical=False)
    if usage == ExtendedKeyUsageOID.SERVER_AUTH:
        b = b.add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), critical=False)
    cert = b.sign(signing_key, hashes.SHA256())
    (root / (name+'.pem')).write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (root / (name+'.key')).write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return cert, key


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
        try: proc.wait(timeout=6)
        except subprocess.TimeoutExpired: proc.kill(); proc.wait()


def until(check, desc, timeout=15):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            if check(): return
        except (ConnectionRefusedError, ConnectionResetError, http.client.RemoteDisconnected): pass
        time.sleep(.15)
    raise RuntimeError('timeout: '+desc)


def expect_tls_rejection(port, ctx, expected_ip, description):
    # Only a loopback handshake: never send an account request to a rejected peer.
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=5) as raw:
            with ctx.wrap_socket(raw, server_hostname=expected_ip):
                pass
    except ssl.SSLCertVerificationError:
        return
    raise AssertionError('TLS accepted ' + description)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bin-dir', type=Path, required=True)
    parser.add_argument('--account-ipv4-only', action='store_true', help='check account HTTPS and the Windows agent over WSS; do not launch Sunshine')
    parser.add_argument('--display-host', type=Path, help='check display API on this replacement sunshine.exe in a temporary installation; never start a media session')
    parser.add_argument('--ticket-agent', type=Path, help='verify a replacement account agent against the old two-agent case, heartbeat and parent death on loopback')
    parser.add_argument('--installed-agent', type=Path, help='use the verified field agent without repeating the separate 323 dual-agent regression')
    parser.add_argument('--virtual-guard', type=Path, help='run 324 privacy/virtual authorization tests, with actual desktop writes disabled in all cases')
    parser.add_argument('--p2p-bin',type=Path,help='use staged pocad, agent and loopback-fixture for a real direct-only account route (no capture)')
    args = parser.parse_args()
    if args.p2p_bin and (args.account_ipv4_only or args.ticket_agent or args.installed_agent): parser.error('select one agent test mode')
    p2p_bin = args.p2p_bin.resolve() if args.p2p_bin else None
    if args.virtual_guard and not args.display_host: parser.error('--virtual-guard requires --display-host')
    if args.ticket_agent and not args.display_host: parser.error('--ticket-agent requires a staged --display-host')
    if args.display_host and args.account_ipv4_only: parser.error('select one smoke mode')
    if args.installed_agent and (not args.virtual_guard or args.ticket_agent): parser.error('--installed-agent is only for the virtual display overlay')
    installed_agent = args.installed_agent.resolve() if args.installed_agent else None
    out = args.bin_dir.resolve()
    with tempfile.TemporaryDirectory(prefix='poca-m1-') as tmp, ExitStack() as stack:
        root = Path(tmp)
        host_dir = out
        if args.display_host:
            host_dir = root / 'host-bin'; host_dir.mkdir()
            shutil.copy2(args.display_host, host_dir / 'sunshine.exe')
            if args.virtual_guard: shutil.copy2(args.virtual_guard,host_dir/'poca-display-guard.exe')
            shutil.copy2(out / 'zlib1.dll', host_dir)
            shutil.copytree(out / 'assets', host_dir / 'assets')
        def run(exe,args,env):
            log = stack.enter_context((root / (exe+'.log')).open('wb'))
            folder = host_dir if exe == 'sunshine' else out
            image = installed_agent if exe=='pocahost-agent' and installed_agent else folder/(exe+'.exe')
            if p2p_bin and exe in ('pocad','pocahost-agent'): image=p2p_bin/(exe+'.exe')
            p = subprocess.Popen([image,*args],cwd=folder,env={**os.environ,**env},stdout=log,stderr=log,creationflags=subprocess.CREATE_NO_WINDOW)
            stack.callback(stop,p); return p
        ca = certificate(root,'test-ca')
        certificate(root,'api',ca,ExtendedKeyUsageOID.SERVER_AUTH)
        stream_cert,_ = certificate(root,'stream',ca,ExtendedKeyUsageOID.SERVER_AUTH)
        client,_ = certificate(root,'client',ca,ExtendedKeyUsageOID.CLIENT_AUTH)
        certificate(root,'other-client',ca,ExtendedKeyUsageOID.CLIENT_AUTH)
        ctx = ssl.create_default_context(cafile=str(root/'test-ca.pem'))
        # Reserve a distinct loopback port for pocad. Sunshine uses several fixed offsets.
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0)); api_port = sock.getsockname()[1]
        port = 30000 + secrets.randbelow(10000)
        password = secrets.token_urlsafe(24)
        run('pocad',['--addr',f'127.0.0.1:{api_port}','--data',root/'db','--tls-cert',root/'api.pem','--tls-key',root/'api.key',*(['--p2p-udp','127.0.0.1:0'] if p2p_bin else [])],{'POCA_BOOTSTRAP_ADMIN':'smoke:'+password})
        def api(method,path,body=None,bearer=None,status=200):
            conn = http.client.HTTPSConnection('127.0.0.1',api_port,context=ctx,timeout=8)
            headers = {'Content-Type':'application/json'}
            if bearer: headers['Authorization']='Bearer '+bearer
            try:
                conn.request(method,path,json.dumps(body) if body is not None else None,headers)
                res=conn.getresponse(); data=res.read()
                if res.status!=status: raise RuntimeError(f'{method} {path}: expected {status}, got {res.status}')
                return json.loads(data) if data else None
            finally: conn.close()
        until(lambda:api('GET','/api/healthz').get('status')=='ok','pocad')
        # Same listener and certificate throughout. Vary just the expected IP or the trust store.
        expect_tls_rejection(api_port, ctx, '127.0.0.2', 'the wrong IP identity')
        no_ca = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)  # No trust anchors loaded.
        expect_tls_rejection(api_port, no_ca, '127.0.0.1', 'an unknown CA')
        assert not api('GET','/api/meta')['turn']['enabled']
        bearer=api('POST','/api/auth/login',{'name':'smoke','password':password})['token']
        host=api('POST','/api/me/devices',{'name':'Test Windows','platform':'windows'},bearer,201)
        assert not api('GET','/api/me/devices',bearer=bearer)[0]['online']
        if not args.account_ipv4_only:
            path=root/'poca-session.json'; cfg=root/'sunshine.conf'
            cfg.write_text('\n'.join([f'port = {port}','bind_address = 127.0.0.1','system_tray = disabled','upnp = disabled','origin_web_ui_allowed = pc',f'cert = {root/"stream.pem"}',f'pkey = {root/"stream.key"}',f'log_path = {root/"sun.log"}', f'file_state = {root/"sun.json"}', f'file_apps = {root/"apps.json"}'])+'\n',encoding='utf8')
            run('sunshine',[cfg],{'POCAREMOTE_ACCOUNT_HOST':'1','POCAREMOTE_SESSION_FILE':str(path),'POCA_DISPLAY_TOOLS':'off'})
        agent_env={'POCA_DEVICE_TOKEN':host['device_token']}
        agent_args=['--server',f'wss://127.0.0.1:{api_port}/api/ws','--server-ca',root/'test-ca.pem','--state',root,'--stream-cert',root/'stream.pem','--stream-port',str(port)]
        first=run('pocahost-agent',agent_args,agent_env)
        until(lambda:api('GET','/api/me/devices',bearer=bearer)[0]['online'],'registered Windows agent')
        if args.account_ipv4_only:
            print('PASS: IPv4-only loopback HTTPS health/login/enrollment/directory and the real agent online over WSS. Wrong IP and unknown CA rejected, no Sunshine or relay.')
            return
        # Capture disabled: verifying negative launch authorization must never capture the desktop.
        for cap in ('capture_desktop','capture_window'):
            api('PUT',f'/api/capabilities/device/{host["id"]}/{cap}',{'allow':False},bearer)
        def grant(**extra): return api('POST','/api/session/request',{'host_device_id':host['id'],'client_cert_sha256':client.fingerprint(hashes.SHA256()).hex(),**extra},bearer,201)
        ticket=grant(); assert 'turn' not in ticket and ticket['https_port']==port-5
        der=base64.b64decode(ticket['server_cert_der'],validate=True)
        assert der == stream_cert.public_bytes(serialization.Encoding.DER)
        assert ticket['candidates'] and all(c['kind']=='local' for c in ticket['candidates'])
        def gs(identity,route,secret=None,method='GET',direct=False):
            pinned=ssl.create_default_context(cadata=ssl.DER_cert_to_PEM_cert(der))
            pinned.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
            pinned.load_cert_chain(root/(identity+'.pem'),root/(identity+'.key'))
            c=http.client.HTTPSConnection('127.0.0.1',port-5,context=pinned,timeout=4)
            if direct: # change only the TCP destination; TLS still verifies the fixture certificate SAN and DER.
                c._create_connection=lambda addr,timeout,source: socket.create_connection(('127.77.0.2',addr[1]),timeout)
            try:
                c.connect(); assert c.sock.getpeercert(binary_form=True)==der
                c.request(method,route,headers={'X-Poca-Token':secret} if secret else {})
                return ET.fromstring(c.getresponse().read())
            finally: c.close()
        def probe():
            info=gs('client','/serverinfo?uniqueid=account-test',ticket['token'])
            return info.get('status_code')=='200' and info.findtext('PairStatus')=='1'
        until(probe,'PIN-free GameStream mutual TLS',25)
        def open_direct(previous):
            assert previous['account_p2p']=='poca-quic-v1'
            g=grant(transport='poca-quic-v1')
            assert g['session_id']!=previous['session_id'] and g['token']!=previous['token'] and 'turn' not in g
            assert 'p2p' not in json.loads(path.read_bytes())  # no transport seed on disk
            child=subprocess.Popen([p2p_bin/'loopback-fixture.exe'],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
            stack.callback(stop,child)
            with child.stdin as pipe: pipe.write(json.dumps({k:g[k] for k in ('session_id','https_port','p2p','expires_at')}).encode())
            def verified():
                if child.poll() is not None: raise RuntimeError('direct fixture exited before host verification')
                return gs('client','/serverinfo',g['token'],direct=True).get('status_code')=='200'
            until(verified,'Sunshine through the direct account route',12)
            return g,child
        if p2p_bin:
            direct,child=open_direct(ticket)
            assert 'Desktop' in [a.text for a in gs('client','/applist',direct['token'],direct=True).findall('App/AppTitle')]
            # serverinfo verifies the active client certificate; launch also enforces the exact ticket.
            assert gs('client','/launch',ticket['token'],direct=True).get('status_code')=='401'
            assert gs('other-client','/serverinfo',direct['token'],direct=True).get('status_code')=='401'
            assert gs('client','/launch',direct['token'],direct=True).get('status_code')=='403'
            ticket=grant(); assert probe()
            until(lambda:child.poll() is not None,'replacement closes both ends of direct transport',5)
            print('PASS: real account grant, matching TLS pins, Desktop and scope over QUIC; wrong cert/old ticket denied; LAN re-grant closed old route.',flush=True)
        if args.ticket_agent:
            from ticket_agent_fixture import start_parent, idle_proxy
            # Old shipping agent, two legitimate launches of the same isolated device.
            duplicate=run('pocahost-agent',agent_args,agent_env)
            until(lambda:not path.exists() and gs('client','/serverinfo',ticket['token']).get('status_code')=='401','legacy duplicate loses a recent grant')
            stop(duplicate); stop(first)
            online=lambda:api('GET','/api/me/devices',bearer=bearer)[0]['online']
            until(lambda:not online(),'old fixture agents offline')
            print('PASS: reproduced loss of a newly issued grant with two M1 agents on the same temp identity.',flush=True)
            agent_exe=args.ticket_agent.resolve()
            proxy=idle_proxy(stack,api_port,34)
            agent_args[1]=f'wss://127.0.0.1:{proxy.port}/api/ws'
            parent,child_ended=start_parent(stack,root,agent_exe,agent_args,agent_env,'first')
            until(online,'managed replacement online'); ticket=grant(); assert probe()
            # This endpoint actually checks the ticket, not just the peer certificate.
            # The fixture has deliberately denied capture: 403 = valid ticket / denied scope, 401 = invalid ticket.
            def gated(secret): return gs('client','/pocadisplays',secret).get('status_code')
            assert gated(ticket['token'])=='403' and gated(None)=='401'
            saved=path.read_bytes()
            second=subprocess.run([agent_exe,*agent_args],env={**os.environ,**agent_env},cwd=root,
                stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5,creationflags=subprocess.CREATE_NO_WINDOW)
            assert second.returncode==24 and saved==path.read_bytes() and probe() and proxy.accepts==1
            # No new grants or traffic over signaling except heartbeats while idle.
            time.sleep(55)
            assert proxy.accepts==1 and proxy.timeouts==0 and saved==path.read_bytes() and probe()
            assert json.loads(saved)['expires_at']==ticket['expires_at'] and gated(ticket['token'])=='403'
            print('PASS: duplicate refused before dial; the same unextended ticket survived an idle 34s upstream timeout over 55s.',flush=True)
            proxy.drop_fixture_connection()
            until(lambda:not path.exists(),'signal loss clears installed fixture grant')
            assert gated(ticket['token'])=='401'
            until(lambda:proxy.accepts==2 and online(),'same owner reconnects after WSS loss')
            assert not path.exists()  # reconnect alone must not authorize a controller
            ticket=grant(); assert gated(ticket['token'])=='403'
            # Simulate expiry only in this temporary fixture; never adjust the service clock or production TTL.
            stale=json.loads(path.read_bytes()); stale['expires_at']=int(time.time())-1
            tmp_grant=root/'fixture-expired.json'; tmp_grant.write_text(json.dumps(stale),encoding='utf8'); tmp_grant.replace(path)
            assert gated(ticket['token'])=='401'
            ticket=grant(); assert gated(ticket['token'])=='403'
            print('PASS: genuine WSS loss and simulated expiry still invalidate the ticket; reconnect alone cannot restore it.',flush=True)
            stop(parent); until(child_ended,'agent exits with killed fixture launcher',5)
            until(lambda:not online() and not path.exists(),'owner exit releases WSS and clears grant')
            assert gs('client','/serverinfo',ticket['token']).get('status_code')=='401'
            old=ticket['token']; start_parent(stack,root,agent_exe,agent_args,agent_env,'next'); until(online,'new owner online')
            ticket=grant(); assert ticket['token']!=old and probe()
            assert gs('client','/pocadisplays',old).get('status_code')=='401'
            print('PASS: closing the fixture parent cleared its ticket; subsequent launcher obtained a fresh grant.',flush=True)
        apps=gs('client','/applist?uniqueid=account-test',ticket['token']); assert 'Desktop' in [v.text for v in apps.findall('App/AppTitle')]
        assert gs('other-client','/serverinfo?uniqueid=untrusted').get('status_code')=='401'
        assert gs('client','/launch?uniqueid=account-test').get('status_code')=='401'
        assert gs('client','/launch?uniqueid=account-test',ticket['token']).get('status_code')=='403'
        ticket=grant(); assert probe()
        if args.display_host:
            status = '/pocadisplays'
            def checked(code, identity='client', token=None):
                result=gs(identity, status, token)
                assert result.get('status_code')==str(code), (code,result.get('status_code'))
                assert result.find('PocaCurrent') is None and result.find('PocaOutputs') is None
            assert gs('client','/serverinfo',ticket['token']).findtext('PocaDisplaysVersion')=='1'
            plain=http.client.HTTPConnection('127.0.0.1',port,timeout=4)
            try:
                plain.request('GET','/serverinfo'); assert ET.fromstring(plain.getresponse().read()).find('PocaDisplaysVersion') is None
            finally: plain.close()
            checked(401); checked(401,'other-client',ticket['token']); checked(403,token=ticket['token'])
            api('PUT',f'/api/capabilities/device/{host["id"]}/capture_window',{'allow':True},bearer)
            ticket=grant(); checked(403,token=ticket['token'])
            # Valid parameters except for the intentionally forbidden/invalid selection. No RTSP client.
            launch='/launch?appid=0&rikey='+'00'*16+'&rikeyid=1&localAudioPlayMode=0&pocaOutput='
            assert gs('client',launch+'1',ticket['token']).get('status_code')=='403'
            old=ticket['token']
            api('PUT',f'/api/capabilities/device/{host["id"]}/capture_desktop',{'allow':True},bearer)
            ticket=grant(); checked(401,token=old); checked(409,token=ticket['token'])
            assert gs('client',launch+'00',ticket['token']).get('status_code')=='400'
            assert gs('client',launch+'1&pocaOutput=2',ticket['token']).get('status_code')=='400'
            checked(409,token=ticket['token'])
            if args.virtual_guard:
                assert gs('client','/serverinfo',ticket['token']).findtext('PocaVirtualVersion')=='1'
                def privacy(token, flag='1', who='client'):return gs(who,'/pocaprivacy?enabled='+flag,token,'POST').get('status_code')
                assert privacy(None)=='401' and privacy(ticket['token'],who='other-client')=='401' and privacy(old)=='401'
                assert privacy(ticket['token'],'1&enabled=0')=='400' and privacy(ticket['token'],'bogus')=='400'
                assert all(privacy(ticket['token'],v)=='409' for v in ('1','0','keep'))  # no active virtual capture
                base=launch.split('pocaOutput=')[0]
                assert gs('client',base+'pocaVirtual=1&pocaOutput=1',ticket['token']).get('status_code')=='400'
                assert gs('client',base+'pocaVirtual=1&pocaVirtual=1',ticket['token']).get('status_code')=='400'
                assert gs('client',base+'pocaVirtual=1',ticket['token']).get('status_code')=='409'  # local opt-in is off
                api('PUT',f'/api/capabilities/device/{host["id"]}/virtual_display',{'allow':False},bearer)
                ticket=grant();assert privacy(ticket['token'])=='403' and gs('client',base+'pocaVirtual=1',ticket['token']).get('status_code')=='403'
                print('PASS: pinned privacy POST, virtual capability denial, no local permission, malformed requests, no current capture, missing/replaced ticket, and wrong peer.')
            print('PASS: pinned display capability, no plain-HTTP advertisement, missing/replaced grants, wrong peer, window-only scope, no active capture, and invalid/duplicate selectors.')
        if p2p_bin: direct,child=open_direct(ticket)
        api('DELETE',f'/api/me/devices/{host["id"]}',bearer=bearer,status=204)
        if p2p_bin:
            until(lambda:child.poll() is not None,'device removal closes both ends of direct transport',5)
            print('PASS: device removal cuts the live direct route.',flush=True)
        until(lambda:not path.exists(),'agent clears removed device grant')
        assert not api('GET','/api/me/devices',bearer=bearer)
        assert gs('client','/serverinfo?uniqueid=removed').get('status_code')=='401'
        print('PASS: account login/enrollment, directory, ready-ack, certificate pins, PIN-free serverinfo/Desktop, credential and scope checks, reconnect, removal. No stream capture or relay.')

if __name__=='__main__': main()
