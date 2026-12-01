"""Build and check the local Windows 324 update. Never write into the installed M1 or change a real desktop."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FORK = ROOT / 'host/Sunshine'
DEST = ROOT / 'dist/toolbar-preview'
NAME = 'PocaRemote-Windows-Virtual-324-update.zip'
EXE, GUARD, START = 'sunshine.exe', 'poca-display-guard.exe', 'start-display-host.ps1'
AGENT = 'pocahost-agent.exe'
NOTE='''PocaRemote Windows 324：虚拟屏与隐私屏。配套 Android 工具栏 324，保留 Windows 323 票据更新。
退出串流，在原启动器 Ctrl+C 后备份 sunshine.exe；若有本包其他同名文件也先备份。只把 sunshine.exe、poca-display-guard.exe、start-display-host.ps1 放入原 M1 目录。不要替换账号代理、证书或配置。
先在本机运行 .\\poca-display-guard.exe --probe（只读）。需要交互桌面和至少一块物理屏。支持已有的、空闲并启用看门狗的 SudoVDA 0.2 系列（会话独立创建/删除监视器）；或者本地专门预留的一块 Amyuni USB Mobile Monitor v2（usbmmIdd）或 MttVDD 目标（事先在 Windows 显示设置中断开该虚拟屏与桌面的连接，不能禁用适配器；会话内只接入/分离）。不要断开物理屏。驱动须来自可信渠道并通过本机正常签名策略；本包不安装驱动，不导入根证书。不要借用 UU 驱动，不关闭 Secure Boot 或签名检查。
只有 UU 虚拟驱动时预检会返回 UNAVAILABLE，不要关闭物理屏。自愿准备独立测试机时，Amyuni 厂商包 https://www.amyuni.com/downloads/usbmmidd_v2.zip（SHA-256 629b51e9944762bae73948171c65d09a79595cf4c771a82ebc003fbba5b24f51）内有 License.txt 和 idd_instructions.txt；文档面向 Windows 10，许可说明可能显示广告。本包不再分发驱动。
原 IP 入口：.\\start-display-host.ps1 -AllowPrivacy 。若只要虚拟屏，去掉 -AllowPrivacy；原先用自选地址的保留 -Server 参数。继续用原启动器则默认不开这些权限。不开两份。
手机：工具 → 切换屏幕 → 连接虚拟屏。看到虚拟桌面的画面后再返回此面板 → 开启隐私屏 → 确认。物理屏此时不再有桌面输出，非关机，不锁定本地键鼠。退出隐私恢复物理输出，退出虚拟屏恢复原布局。
紧急恢复：本机同时按 Ctrl+Alt+Shift+F11；或在原目录运行 .\\poca-display-guard.exe --restore。先用无敏感内容的桌面测试。断线、租约丢失或账号票据到期都会优先恢复物理桌面（恢复不等于锁屏）。当前单张票据仍是 10 分钟。若驱动或热插拔使原布局无法复原，回退到 Windows 已保存的布局；必要时在本机显示设置中恢复。
回退：退出串流，停止该启动器，恢复原 sunshine.exe 并改用原来的 start-ip-host.ps1 或 start-account-host.ps1。手机仍可连接旧主机。
'''

def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--toolbin', type=Path, default=Path('C:/msys64/ucrt64/bin'))
    parser.add_argument('--smoke', action='store_true', help='test the archive with a loopback account service, the shipped 323 agent, and a separate fake display backend')
    args = parser.parse_args()
    DEST.mkdir(exist_ok=True, parents=True)
    env = {**os.environ, 'PATH': str(args.toolbin) + os.pathsep + os.environ['PATH']}

    def run(*cmd):
        sp.run(cmd, env=env, check=True)

    with tempfile.TemporaryDirectory(prefix='virtual-package-', dir=DEST) as tmp:
        stage = Path(tmp)
        run(args.toolbin/'strip.exe', '--strip-all', '-o', stage/EXE, FORK/'cmake-build-win64'/EXE)
        cxx = [args.toolbin/'g++.exe', '-std=c++20', '-DUNICODE', '-D_UNICODE', '-municode', '-O2', '-static', '-s',
               FORK/'tools/poca_display_guard.cpp', '-lsetupapi', '-luser32', '-lole32']
        run(*cxx, '-o', stage/GUARD)
        payload = {EXE: (stage/EXE).read_bytes(), GUARD: (stage/GUARD).read_bytes(), START: (ROOT/'tools'/START).read_bytes(),
                   'UPDATE-324.txt': NOTE.replace('\n', '\r\n').encode('utf-8-sig')}
        payload['SHA256SUMS.txt'] = ''.join(f'{sha(v)}  {k}\n' for k,v in payload.items()).encode('ascii')
        archive = stage/NAME
        with ZipFile(archive, 'w') as z:
            for key, value in payload.items():
                z.writestr(ZipInfo(key), value, compress_type=ZIP_DEFLATED)
        with ZipFile(archive) as z:
            if sorted(z.namelist()) != sorted(payload) or z.testzip() or any(z.read(k) != v for k,v in payload.items()):
                raise RuntimeError('Bad overlay contents')
            for key in (EXE, GUARD, START):
                (stage/key).write_bytes(z.read(key))
        if sp.run([stage/GUARD, '--verify-fake-backend'], capture_output=True, env=env).returncode == 0:
            raise RuntimeError('Refusing to publish a fixture')
        if args.smoke:
            fixture = stage/'poca-guard-fixture.exe'
            run(*cxx, '-DPOCA_DISPLAY_TEST_FIXTURE', '-o', fixture)
            run(sys.executable, ROOT/'tools/test_display_guard.py', fixture)
            run(sys.executable, ROOT/'tools/test_display_launcher.py', stage/START, fixture)
            # Match the installed combination, keeping this previous package read-only.
            ticket = DEST/'PocaRemote-Windows-Ticket-323-update.zip'
            if sha(ticket.read_bytes()) != ticket.with_suffix('.zip.sha256').read_text(encoding='ascii').split()[0]:
                raise RuntimeError('Bad 323 archive checksum')
            with ZipFile(ticket) as z:
                agent = z.read(AGENT)
                if f'{sha(agent)}  {AGENT}' not in z.read('SHA256SUMS.txt').decode('ascii').splitlines():
                    raise RuntimeError('Bad 323 agent checksum')
                (stage/AGENT).write_bytes(agent)
            run(sys.executable, ROOT/'tools/account_lan_smoke.py', '--bin-dir', ROOT/'dist/m1', '--display-host', stage/EXE,
                '--virtual-guard', stage/GUARD, '--installed-agent', stage/AGENT)
        checksum = sha(archive.read_bytes())
        manifest = NAME+'.sha256'
        (stage/manifest).write_text(f'{checksum}  {NAME}\n', encoding='ascii')
        archive.replace(DEST/NAME)
        (stage/manifest).replace(DEST/manifest)
        print(f'SHA-256 {checksum}  {DEST/NAME}')


if __name__ == '__main__':
    main()
