"""Exercise the archived Windows launcher with a confirmed non-display fixture and offline dummy entry scripts."""
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile

ENTRY = '''param([uri]$Server,[string]$Name,[int]$Port,[string]$BinDir)
if ((Resolve-Path -LiteralPath $BinDir).Path -ne $env:POCA_VERIFY_STAGE) {throw 'Incorrect BinDir'}
[PSCustomObject]@{ Gate=$env:POCA_DISPLAY_TOOLS; Entry=$MyInvocation.MyCommand.Name; Server=[string]$Server; Name=$Name; Port=$Port }
'''
VERIFY = r'''$ErrorActionPreference='Stop'; $d=$env:POCA_VERIFY_STAGE;$launcher=Join-Path $d 'start-display-host.ps1'
$env:POCA_DISPLAY_TOOLS='preexisting'; $env:POCA_FIXTURE_CASE='ok'
$x=@(& $launcher -BinDir $d -Name alpha -Port 34180)[-1]
if($x.Entry -ne 'start-ip-host.ps1' -or $x.Gate -ne 'virtual' -or $x.Name -ne 'alpha' -or $x.Port -ne 34180) {throw 'Default entry/arguments'}
if($env:POCA_DISPLAY_TOOLS -ne 'preexisting') {throw 'Leaked basic opt-in'}
$x=@(& $launcher -BinDir $d -AllowPrivacy -Server 'https://127.0.0.1:38443')[-1]
if($x.Entry -ne 'start-account-host.ps1' -or $x.Gate -ne 'privacy' -or $x.Server.TrimEnd('/') -ne 'https://127.0.0.1:38443') {throw 'Custom entry/consent'}
if($env:POCA_DISPLAY_TOOLS -ne 'preexisting') {throw 'Leaked privacy opt-in'}
$env:POCA_FIXTURE_CASE='missing'; $denied=$false
try {& $launcher -BinDir $d -AllowPrivacy | Out-Null} catch {$denied=$true}
if(!$denied -or $env:POCA_DISPLAY_TOOLS -ne 'preexisting') {throw 'No driver must not start anything'}
'''


def main(launcher, fixture):
    if sp.run([fixture,'--verify-fake-backend'],capture_output=True,timeout=4).stdout.strip() != b'POCA_TEST_BACKEND_324':
        raise SystemExit('Refusing to run against a non-fixture binary')
    with tempfile.TemporaryDirectory(prefix='poca-launcher-fixture-') as temp:
        root=Path(temp).resolve()
        shutil.copyfile(launcher,root/'start-display-host.ps1');shutil.copyfile(fixture,root/'poca-display-guard.exe')
        for entry in ['start-ip-host.ps1','start-account-host.ps1']:(root/entry).write_text(ENTRY,encoding='utf-8-sig')
        (root/'verify.ps1').write_text(VERIFY,encoding='utf-8-sig')
        for shell in ['powershell.exe','pwsh.exe']:
            if not shutil.which(shell):continue
            sp.run([shell,'-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',root/'verify.ps1'],
                   env={**os.environ,'POCA_VERIFY_STAGE':str(root),'LOCALAPPDATA':str(root)},check=True,timeout=20)
            print('PASS: launcher consent and fail-closed preflight:',shell,flush=True)


if __name__ == '__main__':main(*sys.argv[1:])
