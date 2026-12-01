"""Build a Windows capture-only overlay without touching the M1 installation or account state."""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
NAME = 'PocaRemote-Windows-Display-322-update.zip'
NOTE = '''PocaRemote · Windows 被控端物理屏切换（工具栏 build 322）
这是原 Windows Host M1 的更新文件，不是独立安装程序。不要单独启动本包的 sunshine.exe。
1. 结束串流。在原被控端启动窗口按 Ctrl+C，等本次启动的进程退出。不要强停其他 Sunshine 服务。
2. 将原 M1 目录的 sunshine.exe 备份为 sunshine-M1-backup.exe（已有备份不要覆盖）。
3. 将本包的 sunshine.exe 复制到原 M1 目录，替换同名文件。不要替换 assets、配置、证书、agent 或登录数据。
4. 运行原启动脚本（IP 入口继续用 start-ip-host.ps1）。手机覆盖安装 Android 工具栏 build 322，点选原设备。
5. 工具 → 切换屏幕，查看当前采集屏号。点另一块屏会短暂重连。单屏不会出现切换目标。
回退：结束串流并停止该启动器，只将备份还原为 sunshine.exe，再照常启动。Android 322 兼容旧主机。
虚拟屏、隐私屏不在本更新中；无需变更服务器、端口或驱动。
'''

TARGET_NAME = 'PocaRemote-Windows-Encoder-325-update.zip'
TARGET_NOTE = """PocaRemote · Windows 被控端 325（在 324 虚拟屏版上更新）
修复混合显卡主机切屏后能连接却没有首帧：首次连接和重连均按照实际所选屏幕探测编码器；退出显式目标后不复用其编码能力。
本包只更新 sunshine.exe；不替换 324 显示守护、323 账号代理、启动脚本、证书、驱动或任何账号数据。不用改 Android 或服务端。
先退出手机串流，在原 Windows 启动窗口按 Ctrl+C。备份原 sunshine.exe 后，将本包中的同名文件复制到原 Windows 324 目录。不要同时启动两份。
首次复测用 start-display-host.ps1（不加 -AllowPrivacy）：手机连到物理桌面 → 工具 → 切换屏幕 → 连接虚拟屏。确认图像、点按和切回原物理屏。未验证虚拟画面前不要开隐私屏。
回退：停止该启动器，只还原备份的 324 sunshine.exe，再用原启动脚本。无需卸载虚拟显示器。
"""


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build', choices=('322','325'), default='322', help='325 is a host-only hotfix over the existing 324 virtual-display installation')
    parser.add_argument('--host', type=Path, default=ROOT/'host/Sunshine/cmake-build-win64/sunshine.exe')
    parser.add_argument('--strip', type=Path, required=True, help='local MSYS2 UCRT64 strip.exe')
    parser.add_argument('--bin-dir', type=Path, default=ROOT/'dist/m1')
    parser.add_argument('--smoke', action='store_true', help='run the loopback contract against the actual archived exe before publishing')
    args = parser.parse_args()
    name, note = (TARGET_NAME, TARGET_NOTE) if args.build == '325' else (NAME, NOTE)
    notes_file = f'UPDATE-{args.build}.txt'
    dest = ROOT/'dist/toolbar-preview'; dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest, prefix='display-package-') as tmp:
        stage = Path(tmp); exe = stage/'sunshine.exe'
        subprocess.run([args.strip, '--strip-all', '-o', exe, args.host],check=True)
        checksum = digest(exe)
        archive = stage/name
        with ZipFile(archive,'w',ZIP_DEFLATED,compresslevel=6) as z:
            z.write(exe,'sunshine.exe')
            z.writestr(notes_file, ('\ufeff'+note.replace('\n','\r\n')).encode())
            z.writestr('SHA256SUMS.txt', checksum+'  sunshine.exe\n')
        with ZipFile(archive) as z:
            assert set(z.namelist()) == {'sunshine.exe',notes_file,'SHA256SUMS.txt'} and z.testzip() is None
            with z.open('sunshine.exe') as packed: assert hashlib.file_digest(packed,'sha256').hexdigest()==checksum
        shutil.copy2(args.bin_dir/'zlib1.dll', stage)
        (stage/'assets').mkdir(); shutil.copy2(args.bin_dir/'assets/apps.json', stage/'assets/apps.json')
        version = subprocess.run([exe,'--version'],cwd=stage,timeout=30,check=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        lines = version.stdout.decode('utf8',errors='replace').splitlines()
        version_line = next((line for line in lines if 'sunshine version:' in line.lower()), None)
        if not version_line: raise RuntimeError('Packaged binary did not report its version: '+str(lines[-3:]))
        if args.build == '325' and '2026.1122.325 ' not in version_line:
            raise RuntimeError('Refusing to package a mismatched host: '+version_line)
        print(version_line, flush=True)
        if args.smoke:
            subprocess.run([sys.executable,ROOT/'tools/account_lan_smoke.py','--bin-dir',args.bin_dir,'--display-host',exe],check=True)
        outer=digest(archive); archive.replace(dest/name)
        (dest/(name+'.sha256')).write_text(outer+'  '+name+'\n',encoding='ascii')
        print('EXE:',checksum,'ZIP:',outer, dest/name)


if __name__ == '__main__': main()
