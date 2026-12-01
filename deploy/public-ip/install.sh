#!/bin/sh
# Run from this directory as root. Only this project's named drop-ins are touched.
set -eu
[ "$(id -u)" = 0 ] || exit 1
cd "$(dirname "$0")"
mode=${1:?usage: install.sh http|tools|https IPv4}
ip=$(python3 -c 'import ipaddress,sys; i=ipaddress.IPv4Address(sys.argv[1]); assert i.is_global; print(i)' "${2:?public IPv4 required}")
# Existing named (domain) vhost to health-check after reload. Override with POCA_SITE_NAME.
site_name=${POCA_SITE_NAME:-poca.example.org}
base=/etc/pocaremote/ip-entry
state=/var/lib/pocaremote-ip-acme
install -d -m 0700 "$base" "$state"
if [ -f "$base/address" ] && [ "$(cat "$base/address")" != "$ip" ]; then echo 'Different IP already configured; refusing in-place identity change.' >&2; exit 1; fi
printf '%s\n' "$ip" > "$base/address"
case "$mode" in
 http)
    install -d -m 0755 /var/www/pocaremote-ip-acme /var/www/pocaremote-ip-acme/.well-known /var/www/pocaremote-ip-acme/.well-known/acme-challenge ;;
 https)
    test -s "$base/current/fullchain.pem"; test -s "$base/current/privkey.pem" ;;
 tools)
    install -m 0755 poca-ip-cert /usr/local/sbin/pocaremote-ip-cert
    for unit in pocaremote-ip-cert.service pocaremote-ip-cert.timer pocaremote-ip-cert-alert.service; do
        install -m 0644 "$unit" "/etc/systemd/system/$unit"
    done
    systemctl daemon-reload
    exit 0 ;;
 *) exit 2 ;;
esac
check_site() {
    [ "$mode" = https ] || return 0
    # A graceful reload leaves old workers alive momentarily. Test both named and IP identities.
    for n in 1 2 3 4 5; do
        if /usr/local/sbin/pocaremote-ip-cert check && curl --noproxy '*' --resolve "$site_name:443:127.0.0.1" --fail --silent --show-error --max-time 6 "https://$site_name/api/healthz" | python3 -c 'import json,sys; j=json.load(sys.stdin);sys.exit(not(j.get("status")=="ok" and j.get("version")))'; then return 0; fi
        sleep 1
    done
    return 1
}
name="/etc/nginx/conf.d/pocaremote-ip-$mode.conf"
backup=$(mktemp "$base/previous-$mode.XXXXXXXX")
new=$(mktemp "/etc/nginx/conf.d/.pocaremote-$mode.XXXXXXXX")
trap 'rm -f -- "$new" "$backup"' EXIT
sed "s/@IP@/$ip/g" "$mode.conf.in" > "$new"; chmod 0644 "$new"
existed=0
if [ -e "$name" ]; then
    grep -q '^# PocaRemote IP entry' "$name" || { echo "Refusing to replace non-project vhost." >&2; exit 1; }
    if cmp -s "$new" "$name"; then nginx -t; check_site; exit 0; fi
    cp -p "$name" "$backup"; existed=1
fi
mv -f "$new" "$name"
if ! nginx -t || ! systemctl reload nginx || ! check_site; then
    if [ "$existed" = 1 ]; then cp -p "$backup" "$name"; else rm -f -- "$name"; fi
    nginx -t && systemctl reload nginx
    exit 1
fi
printf 'Enabled challenge/API vhost: %s\n' "$name"
