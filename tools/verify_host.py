"""Verify the host is up: GameStream ports, device online in panel.

Environment variables (required):
    POCA_SERVER          account service base URL, e.g. https://poca.example.org:8443
    POCA_ADMIN_PASSWORD  account password used for the read-only checks
Optional:
    POCA_ADMIN_USER      account name (default: admin)
    POCA_DEVICE_NAME     device name to look up (default: windows-desk-live)

Requests are issued through `wsl -e bash -c "curl ..."` because the original
test host reached the account service from WSL's egress; drop the `wsl` wrapper
if this machine can reach the service directly.
"""
import json, os, socket, subprocess, sys

SERVER = os.environ.get("POCA_SERVER", "").rstrip("/")
USER = os.environ.get("POCA_ADMIN_USER", "admin")
PASSWORD = os.environ.get("POCA_ADMIN_PASSWORD", "")
DEVICE_NAME = os.environ.get("POCA_DEVICE_NAME", "windows-desk-live")
if not SERVER or not PASSWORD:
    sys.exit("set POCA_SERVER and POCA_ADMIN_PASSWORD")

def wsl(path):
    return subprocess.run(["wsl", "-e", "bash", "-c", "curl -sk " + path],
                          capture_output=True, text=True, timeout=30).stdout.strip()

payload = json.dumps({"name": USER, "password": PASSWORD})
login = json.loads(wsl("-X POST " + SERVER + "/api/auth/login "
    '-H "Content-Type: application/json" '
    "-d '" + payload + "'"))
devs = json.loads(wsl(SERVER + "/api/devices "
    '-H "Authorization: Bearer ' + login["token"] + '"'))
me = [d for d in devs if d["name"] == DEVICE_NAME]
for d in me:
    print("device #%d online=%s approved=%s" % (d["id"], d["online"], d["approved"]))
for p in (47989, 47984, 48010):
    s = socket.socket(); s.settimeout(3)
    ok = s.connect_ex(("127.0.0.1", p)) == 0; s.close()
    print("port %d: %s" % (p, "UP" if ok else "DOWN"))
