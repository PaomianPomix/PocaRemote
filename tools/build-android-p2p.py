"""Build the four client-only JNI transport libraries locally using the project's NDK."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
ABI = {'arm64-v8a':('arm64','aarch64-linux-android'), 'armeabi-v7a':('arm','armv7a-linux-androideabi'),
       'x86_64':('amd64','x86_64-linux-android'), 'x86':('386','i686-linux-android')}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ndk', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    windows = os.name == 'nt'
    bundled = ROOT/'tools/go/bin'/('go.exe' if windows else 'go')
    go = os.environ.get('POCA_GO') or (str(bundled) if bundled.exists() else shutil.which('go'))
    if not go: parser.error('Go toolchain not found')
    host = 'windows-x86_64' if windows else ('darwin-x86_64' if sys.platform=='darwin' else 'linux-x86_64')
    bindir = args.ndk.resolve()/'toolchains/llvm/prebuilt'/host/'bin'
    for abi,(arch,target) in ABI.items():
        # Use clang directly: Windows cmd wrappers cannot quote a Go-generated response file reliably.
        clang = bindir/('clang.exe' if windows else 'clang')
        cc = f'"{clang}" --target={target}21' if ' ' in str(clang) else f'{clang} --target={target}21'
        dest = args.out.resolve()/abi/'libpocadirect.so'; dest.parent.mkdir(parents=True,exist_ok=True)
        env={**os.environ,'GOOS':'android','GOARCH':arch,'CGO_ENABLED':'1','CC':cc};
        if arch=='arm':env['GOARM']='7'
        subprocess.run([go,'build','-mod=readonly','-trimpath','-buildmode=c-shared','-ldflags','-s -w -extldflags=-Wl,-z,max-page-size=16384','-o',str(dest),'./android'],cwd=ROOT/'common/p2p',env=env,check=True)
        dest.with_suffix('.h').unlink(missing_ok=True)
        print(f'Built {abi}',flush=True)

if __name__=='__main__':main()
