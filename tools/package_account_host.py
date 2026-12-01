"""Pack only Windows runtime assets; never package config/, credentials, or test state."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def user_doc(root, names):
    """User-facing docs ship inside the host package.

    The public docs/ tree is authoritative; the internal working copy is only a
    local fallback so packaging keeps working when an internal doc is kept out
    of the public tree. ``names`` is an ordered preference list.
    """
    for name in names:
        for candidate in (root / 'docs' / name, root / 'internal/docs' / name):
            if candidate.is_file():
                return candidate
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bin-dir', type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    bins = args.bin_dir.resolve()
    files = {name: bins / name for name in ('sunshine.exe', 'pocahost-agent.exe', 'zlib1.dll')}
    files.update({'start-account-host.ps1': root/'tools/start-account-host.ps1', 'start-ip-host.ps1': root/'tools/start-ip-host.ps1', 'LICENSE': root/'LICENSE'})
    quick = user_doc(root, ['host-quickstart.md']) or (root / 'README.md')
    files['README-M1.md'] = quick
    if not (bins/'assets/apps.json').is_file(): raise SystemExit('missing Sunshine runtime assets')
    for path in sorted((bins/'assets').rglob('*')):
        if path.is_file(): files[path.relative_to(bins).as_posix()] = path
    target = bins/'PocaRemote-Windows-Host-M1.zip'
    with ZipFile(target.with_suffix('.zip.tmp'), 'w', ZIP_DEFLATED, compresslevel=6) as archive:
        for name, source in files.items(): archive.write(source,name)
    target.with_suffix('.zip.tmp').replace(target)
    with ZipFile(target) as archive:
        if archive.testzip() is not None: raise SystemExit('archive checksum failed')
    print(f'Packed {len(files)} files: {target.name}')

if __name__ == '__main__': main()
