"""Build a Windows account-ticket overlay offline, without touching the installed host or its state."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'dist/toolbar-preview'
NAME = 'PocaRemote-Windows-Ticket-323-update.zip'
AGENT = 'pocahost-agent.exe'
LAUNCHER = 'start-account-host.ps1'
DOC = 'UPDATE-323.txt'
MANIFEST = 'SHA256SUMS.txt'
NOTE = '''PocaRemote · Windows 被控端票据稳定性更新 323（Android 仍用 322）
这是原 Windows Host M1 的增量更新，不是独立安装程序。只替换 pocahost-agent.exe 和 start-account-host.ps1。
1. 保存工作、退出串流，在原被控启动窗口按 Ctrl+C 并等它退出。如有旧版残留、窗口丢失或无法确认代理归属，正常重启一次 Windows；不要批量结束进程。
2. 先备份 M1 目录中的以上两个原文件到单独目录，然后将本包的两个同名文件覆盖到原处。无需替换 Sunshine、手机 APK 或服务器，也不要删除设备、配置或登录凭据。
3. 像之前一样启动一份。原来走 IP 的继续在 M1 目录用 .\\start-ip-host.ps1。若提示已有信令代理，新启动器不会清票或抢连接。
4. 手机点原设备，切一次屏，然后在同一会话停留 2–3 分钟，确认不再很快提示票据无效。无需反复测试切屏坐标和键盘。
账号的连接授权仍是 10 分钟；信令确实断开、设备被移除、新票替换旧票或过期时，旧票不能用于新请求。不会自动续票或恢复旧票。需要时回设备列表重新点选。
回退：退出串流、在原启动窗口按 Ctrl+C，停止后把备份的两个文件一并恢复，再照常启动。
'''


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--go', default=str(ROOT/'tools/go/bin/go.exe') if (ROOT/'tools/go/bin/go.exe').exists() else 'go')
    parser.add_argument('--bin-dir', type=Path, default=ROOT/'dist/m1', help='original M1 binaries and assets only for the comparative smoke test')
    parser.add_argument('--display-package', type=Path, default=OUT/'PocaRemote-Windows-Display-322-update.zip', help='existing 322 display overlay for the smoke test')
    parser.add_argument('--smoke', action='store_true', help='test the archived script and the exact archived agent in isolation before publishing')
    args = parser.parse_args()
    OUT.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix='ticket-package-', dir=OUT) as tmp:
        stage = Path(tmp); archive = stage/NAME
        env = {**os.environ, 'GOTOOLCHAIN':'local', 'GOPROXY':'off', 'CGO_ENABLED':'0', 'GOOS':'windows', 'GOARCH':'amd64'}
        subprocess.run([args.go, 'build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', stage/AGENT, './cmd/pocahost-agent'],
                       cwd=ROOT/'host/pocahost-agent', env=env, check=True)
        payload = {AGENT:(stage/AGENT).read_bytes(), LAUNCHER:(ROOT/'tools'/LAUNCHER).read_bytes(), DOC:NOTE.replace('\n','\r\n').encode('utf-8-sig')}
        sums = ''.join(f'{sha(data)}  {name}\n' for name,data in payload.items()).encode('ascii')
        expected = {**payload, MANIFEST:sums}
        with ZipFile(archive,'w') as z:
            for name, data in expected.items():
                z.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED, compresslevel=6)
        with ZipFile(archive) as z:
            if sorted(z.namelist()) != sorted(expected) or z.testzip() is not None or any(z.read(n)!=b for n,b in expected.items()):
                raise RuntimeError('overlay contents failed verification')
            for name in (AGENT, LAUNCHER): (stage/name).write_bytes(z.read(name))
        if args.smoke:
            with ZipFile(args.display_package) as old:
                sunshine = old.read('sunshine.exe')
                if f'{sha(sunshine)}  sunshine.exe' not in old.read(MANIFEST).decode('ascii').splitlines():
                    raise RuntimeError('display fixture hash mismatch')
                (stage/'sunshine.exe').write_bytes(sunshine)
            for shell in ('powershell.exe','pwsh.exe'):
                if shell=='pwsh.exe' and not shutil.which(shell): continue
                subprocess.run([shell,'-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',ROOT/'tools/test-account-host-owner.ps1','-Launcher',stage/LAUNCHER],check=True)
            subprocess.run([sys.executable,ROOT/'tools/account_lan_smoke.py','--bin-dir',args.bin_dir,'--display-host',stage/'sunshine.exe','--ticket-agent',stage/AGENT],check=True)
        outer = sha(archive.read_bytes())
        (stage/(NAME+'.sha256')).write_text(f'{outer}  {NAME}\n',encoding='ascii')
        archive.replace(OUT/NAME); (stage/(NAME+'.sha256')).replace(OUT/(NAME+'.sha256'))
        print(f'Agent: {sha(payload[AGENT])}\nZIP: {outer}  {OUT/NAME}')


if __name__=='__main__':
    main()
