"""Build/test a guard-only Windows 326 overlay for a 325 host, without touching a running desktop."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'dist/toolbar-preview'
NAME = 'PocaRemote-Windows-VirtualMode-326-update.zip'
GUARD = 'poca-display-guard.exe'
NOTE = '''PocaRemote Windows 被控 326：在 325 上仅更新虚拟显示守护，无需更新手机、账号服务或驱动。
退出手机串流，再在原被控启动窗口按 Ctrl+C。备份原 poca-display-guard.exe，再用本包中的同名文件替换它；不要覆盖 sunshine.exe、配置、证书、账号代理或驱动。
沿用 start-display-host.ps1；需要隐私屏时加 -AllowPrivacy。不要同时开两份启动器。325 本机的 start-virtual-test.ps1 固定校验旧守护，不用它启动新版。
每次接入之前读取 Windows 当前主桌面的像素尺寸和刷新率，仅向本次独立虚拟输出请求该模式。先尝试同尺寸同刷新率；无法通过预检时优先保留尺寸，让驱动选择刷新率；两者均不支持则沿用驱动可用模式。手机串流分辨率、帧率、码率独立不变，不复制 DPI 或 HDR。
可运行 .\\poca-display-guard.exe --probe-mode：预留屏未接入时只验证计划，已接入时读取专用虚拟屏的实际规格。均不改桌面、不启动串流。首次实测可不开隐私屏。
隐私退出、断线恢复、原物理布局和紧急键 Ctrl+Alt+Shift+F11 均沿用旧版。回退只需停止启动器后换回旧守护；若使用另备的 326 目录，直接改用原 325 目录即可。
'''

BUILD = '''set -eu
src=$(cygpath -u "$POCA_GUARD_SOURCE")
flags=(-std=c++20 -DUNICODE -D_UNICODE -municode -O2 -static -s -Wl,--no-insert-timestamp)
g++ "${flags[@]}" "$src" -lsetupapi -luser32 -lole32 -o poca-display-guard.exe
g++ "${flags[@]}" -DPOCA_DISPLAY_TEST_FIXTURE "$src" -lsetupapi -luser32 -lole32 -o poca-guard-fixture.exe
'''


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--msys', type=Path, default=Path('C:/msys64'))
    parser.add_argument('--smoke', action='store_true', help='also verify the existing 325 host/323 agent on loopback with actual display writes disabled')
    parser.add_argument('--host-325', type=Path, default=ROOT/'dist/m1/PocaRemote-Windows-Host-325')
    args = parser.parse_args()
    DEST.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix='guard326-', dir=DEST) as tmp:
        stage = Path(tmp)
        (stage/'build.sh').write_bytes(BUILD.encode('ascii'))
        subprocess.run([args.msys/'msys2_shell.cmd', '-defterm', '-here', '-no-start', '-ucrt64', '-c', 'bash build.sh'],
                       cwd=stage, env={**os.environ, 'POCA_GUARD_SOURCE': str(ROOT/'host/Sunshine/tools/poca_display_guard.cpp')}, check=True)
        fixture, guard = stage/'poca-guard-fixture.exe', stage/GUARD
        subprocess.run([sys.executable, ROOT/'tools/test_display_guard.py', fixture, '--mode-326'], check=True)
        subprocess.run([sys.executable, ROOT/'tools/test_display_launcher.py', ROOT/'tools/start-display-host.ps1', fixture], check=True)
        if subprocess.check_output([guard, '--version']).strip() != b'PocaRemote Display Guard 326 (wire 324)' or subprocess.run([guard, '--verify-fake-backend']).returncode == 0:
            raise RuntimeError('Refusing to publish a fixture or mismatched guard')
        if args.smoke:
            subprocess.run([sys.executable, ROOT/'tools/account_lan_smoke.py', '--bin-dir', ROOT/'dist/m1',
                            '--display-host', args.host_325/'sunshine.exe', '--virtual-guard', guard, '--installed-agent', args.host_325/'pocahost-agent.exe'], check=True)
        payload = {GUARD: guard.read_bytes(), 'UPDATE-326.txt': NOTE.replace('\n', '\r\n').encode('utf-8-sig')}
        payload['SHA256SUMS.txt'] = ''.join(f'{sha(v)}  {k}\n' for k, v in payload.items()).encode('ascii')
        archive = stage/NAME
        with ZipFile(archive, 'w') as z:
            for k, v in payload.items():
                z.writestr(ZipInfo(k), v, compress_type=ZIP_DEFLATED)
        with ZipFile(archive) as z:
            if set(z.namelist()) != set(payload) or z.testzip() or any(z.read(k) != v for k, v in payload.items()):
                raise RuntimeError('Archive verification failed')
        digest = sha(archive.read_bytes())
        archive.replace(DEST/NAME)
        (DEST/(NAME+'.sha256')).write_text(f'{digest}  {NAME}\n', encoding='ascii')
        print(f'{digest}  {DEST/NAME}')


if __name__ == '__main__':
    main()
