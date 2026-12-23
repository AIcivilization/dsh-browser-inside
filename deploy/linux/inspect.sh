#!/bin/bash
set -eu
export LC_ALL=C
# Probe only. No package writes or changes to the selected server.
. /etc/os-release
admin=none
if [ "$(id -u)" = 0 ]; then admin=root
elif command -v sudo >/dev/null; then
  if sudo -n true 2>/dev/null; then admin=sudo; else admin=password; fi
fi
base=/opt/dsh-remote-browser
install=new
if [ -e "$base/.managed-v2" ]; then install=managed
elif [ -e "$base" ] || [ -e /var/lib/dsh-rb ] || id dsh-rb >/dev/null 2>&1 || [ -e /etc/systemd/system/dsh-rb.service ] || [ -e /etc/systemd/system/dsh-rb-site.service ]; then install=conflict
elif [ -e /tmp/.X91-lock ] || (command -v ss >/dev/null && ss -H -lnt 'sport = :18321' | grep -q .); then install=occupied
fi
missing=
for x in Xvnc tigervncconfig openbox xauth curl xz; do
  if ! command -v "$x" >/dev/null; then missing="$missing $x"; fi
done
if ! test -x /usr/bin/chromium && ! test -x /usr/bin/google-chrome; then missing="$missing Chromium"; fi
if ! test -x "$base/node-24.22.3/bin/node"; then missing="$missing Node.js"; fi
init=no
if [ -d /run/systemd/system ] && command -v systemctl >/dev/null && command -v apt-get >/dev/null; then init=yes; fi
printf 'RB_INFO|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s\n' "$ID" "$VERSION_ID" "$(uname -m)" "$(awk '/MemTotal:/{print int($2/1024)}' /proc/meminfo)" "$(df -Pm /opt | awk 'END{print $4}')" "$admin" "$install" "$init" "$(sha256sum /etc/machine-id | cut -c1-32)" "$missing"
