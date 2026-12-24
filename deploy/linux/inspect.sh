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
elif [ -e "$base" ] || [ -e /var/lib/dsh-rb ] || id dsh-rb >/dev/null 2>&1 || [ -e /etc/systemd/system/dsh-rb.service ]; then install=conflict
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
if [ "$ID:$VERSION_ID" = ubuntu:24.04 ] && [ ! -x /usr/bin/google-chrome ] &&
   [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)" = 1 ]; then
  echo RB_APPARMOR
fi
if [ "$install" = managed ]; then
  if [ ! -e "$base/current" ]; then echo RB_INCOMPLETE; fi
  if [ -f "$base/device.pub" ]; then
    printf 'RB_OWNER|%s\n' "$(sha256sum "$base/device.pub" | cut -d' ' -f1)"
    auth=/var/lib/dsh-rb/.ssh/authorized_keys
    prefix="restrict,command=\"$base/current/relay\" "
    if [ -r "$auth" ]; then
      while IFS= read -r entry; do
        case "$entry" in
          "$prefix"ssh-ed25519\ *) printf 'RB_DEVICE|%s\n' "$(printf '%s\n' "${entry#"$prefix"}" | sha256sum | cut -d' ' -f1)";;
        esac
      done <"$auth"
    fi
    if systemctl is-active --quiet dsh-rb.service && [ -r "$base/current/config.json" ]; then
      "$base/node-24.22.3/bin/node" -e '
        const c = require(process.argv[1])
        if (c.origins === "web") console.log("RB_RUNNING|" + (c.allowAI ? "ai" : "manual"))
      ' "$base/current/config.json" 2>/dev/null || true
    fi
  fi
fi
