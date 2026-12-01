"""Build the Windows 329 update on the developer machine. Never modifies/runs an
installed host or remote service.

The matching server (pocad 0.2.3-p2p2 with --p2p-relay and --p2p-probe-udp) is
deployed separately with its own backup/rollback set; this script only produces
the Windows agent bundle and, with --smoke, an isolated local integration run.
"""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT/'dist/p2p329-build'
DIST = ROOT/'dist/p2p-preview'
NOTE = """PocaRemote Windows 329：只更新账号代理 pocahost-agent.exe（pocahost-agent/0.2.3-p2p2），需与 Android 329 搭配。
退出串流并关闭原启动器；备份原目录后，只用此包中的 pocahost-agent.exe 替换安装目录内同名文件，再启动 start-display-host.ps1。不要同时启动两份。
行为：先直连打洞；2.5 秒未验证到对端即自动走服务器中继（服务器出口约 4 Mbps，仅适合低码率桌面，长期串流会消耗 300 GB/月流量包）。
日志：%LOCALAPPDATA%\\PocaRemote\\AccountHost\\agent.log，含 local-nat / peer-check / path=udp-quic-direct|udp-quic-relay。
若失败，报告会话号与上述日志行；请勿发送令牌、seed 或完整日志。回退：换回备份的 328 代理即可，329 服务端仍兼容 328 的 LAN 路径。
"""

def main():
    ap = argparse.ArgumentParser(description=__doc__); ap.add_argument('--smoke',action='store_true',help='Windows: isolated real Sunshine/agent/pocad, with capture disabled'); args=ap.parse_args()
    go=os.environ.get('POCA_GO') or str(ROOT/'tools/go/bin/go.exe'); go=go if Path(go).is_file() else shutil.which('go')
    BUILD.mkdir(parents=True,exist_ok=True);DIST.mkdir(parents=True,exist_ok=True)
    def build(module,kind,target,name):
        subprocess.run([go,'build','-mod=readonly','-trimpath','-ldflags','-s -w','-o',str(BUILD/name),target],cwd=ROOT/module,env={**os.environ,'CGO_ENABLED':'0','GOOS':kind,'GOARCH':'amd64'},check=True)
    build('host/pocahost-agent','windows','./cmd/pocahost-agent','pocahost-agent.exe')
    if args.smoke:
        build('server','windows','./cmd/pocad','pocad.exe');build('common/p2p','windows','./cmd/loopback-fixture','loopback-fixture.exe')
        subprocess.run([sys.executable,str(ROOT/'tools/account_lan_smoke.py'),'--bin-dir',str(ROOT/'dist/m1'),'--p2p-bin',str(BUILD),'--display-host',str(ROOT/'dist/m1/PocaRemote-Windows-Host-326/sunshine.exe')],check=True)
    # The Linux server binary is packaged by the deployment step, not here.
    bundle='PocaRemote-Windows-P2P-329-update.zip'
    with ZipFile(DIST/bundle,'w',ZIP_DEFLATED) as z:
        z.write(BUILD/'pocahost-agent.exe','pocahost-agent.exe');z.writestr('UPDATE-329.txt',NOTE.encode('utf-8-sig'))
    with ZipFile(DIST/bundle) as z: assert not z.testzip() and set(z.namelist())=={'pocahost-agent.exe','UPDATE-329.txt'}
    sums=hashlib.sha256((DIST/bundle).read_bytes()).hexdigest()+'  '+bundle+'\n'
    (DIST/'Windows-329-SHA256SUMS.txt').write_text(sums,encoding='ascii');print(sums)
if __name__=='__main__':main()
