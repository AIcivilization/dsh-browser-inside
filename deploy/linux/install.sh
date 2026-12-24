#!/bin/bash
# Positional parameters are host-generated and shell-quoted. stdin is the verified tarball.
set -euo pipefail
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 022
fail(){ echo "RB_FAIL $1"; exit 1; }
step(){ echo "RB_STAGE $1"; }
base=/opt/dsh-remote-browser
home=/var/lib/dsh-rb
data="$home/.local/share/dsh-remote-browser"
account=dsh-rb
[ "$(id -u)" = 0 ] || fail sudo
[ "$(sha256sum /etc/machine-id | cut -c1-32)" = "$1" ] || fail changed
. /etc/os-release
case "$ID:$VERSION_ID" in debian:12|debian:13|ubuntu:22.04|ubuntu:24.04) ;; *) fail changed;; esac
case "$(uname -m)" in
  x86_64) arch=x64; hash=4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb;;
  aarch64) arch=arm64; hash=6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c;;
  *) fail changed;;
esac
exec 9>/run/dsh-remote-browser-install.lock
flock -n 9 || fail conflict
if [ ! -e "$base/.managed-v2" ]; then
  if [ -e "$base" ] || [ -e "$home" ] || id "$account" >/dev/null 2>&1 || [ -e /etc/systemd/system/dsh-rb.service ]; then fail conflict; fi
  mkdir -m 0755 "$base"
  touch "$base/.managed-v2"
fi
# Bind approval to the primary public key observed by this inspection.
# A second DSH can only be added explicitly; never replace the existing key.
auth="$home/.ssh/authorized_keys"
prefix="restrict,command=\"$base/current/relay\" "
public_key=$3
entry="$prefix$public_key"
[[ "$3" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\ dsh-(remote-browser|browser-inside)$ ]] || fail account
owner=none
if [ -e "$base/device.pub" ]; then
  owner=$(sha256sum "$base/device.pub" | cut -d' ' -f1)
  [ "$owner" = "$5" ] || fail changed
  if [ "$(cat "$base/device.pub")" != "$3" ] && ! grep -Fxq -- "$entry" "$auth" 2>/dev/null; then
    [ "$6" = add ] || [ "$6" = grant-link ] || fail account
  fi
else
  [ "$5" = none ] && [ ! -s "$auth" ] || fail changed
fi
commit_device(){
  [ ! -L "$auth" ] || fail account
  if grep -Fxq -- "$entry" "$auth" 2>/dev/null; then return; fi
  local tmp
  tmp=$(mktemp "$home/.ssh/.dsh-keys.XXXXXXXX")
  if [ -s "$auth" ]; then cat "$auth" >"$tmp"; fi
  printf '%s\n' "$entry" >>"$tmp"
  chmod 0644 "$tmp"
  if [ "$owner" = none ]; then
    printf '%s\n' "$public_key" >"$base/device.pub.tmp"
    mv -T "$base/device.pub.tmp" "$base/device.pub"
  fi
  if ! mv -T "$tmp" "$auth"; then
    rm -f -- "$tmp"
    if [ "$owner" = none ]; then rm -f "$base/device.pub"; fi
    fail account
  fi
}
# Linking another device to an already running browser must not restart it.
if [ "$6" = link ] || [ "$6" = grant-link ]; then
  step account
  systemctl is-active --quiet dsh-rb.service && test -s "$data/ready" && test -S "$data/control.sock" && test -S "$data/work/screen.sock" || fail changed
  "$base/node-24.22.3/bin/node" -e '
    const current = require(process.argv[1])
    const next = JSON.parse(Buffer.from(process.argv[2], "base64"))
    if (current.origins !== "web" || current.hostId !== next.hostId || current.envId !== next.envId ||
        (next.allowAI && !current.allowAI)) process.exit(1)
  ' "$base/current/config.json" "$4" || fail changed
  commit_device
  echo RB_READY
  exit 0
fi
[ "$(df -Pm /opt|awk 'END{print $4}')" -ge 2048 ] || fail memory
release=$(mktemp -d "$base/release.XXXXXXXX")
old=$(readlink "$base/current" || true)
# A pre-0.2.1 release may own a separate lab site. Never stop another listener.
unit=/etc/systemd/system/dsh-rb.service
legacy=/etc/systemd/system/dsh-rb-site.service
own_site=0
if [ -n "$old" ] && [ -f "$old/dsh-rb-site.service" ] && cmp -s "$legacy" "$old/dsh-rb-site.service" &&
   [ "$(systemctl show -p FragmentPath --value dsh-rb-site.service)" = "$legacy" ] &&
   [ -z "$(systemctl show -p DropInPaths --value dsh-rb-site.service)" ]; then
  own_site=1
fi
switching=0
done_ok=0
activate(){
  ln -s "$1" "$base/.switch.$$"
  mv -Tf "$base/.switch.$$" "$base/current"
}
# Ubuntu 24.04 restricts user namespaces for Chromium outside its stock
# installation path. Only the root-owned binary in this release gets userns.
drop_profile(){
  local dir="$1" file
  [[ "$dir" =~ ^/opt/dsh-remote-browser/release\.[a-zA-Z0-9]{8}$ ]] || return 0
  file="/etc/apparmor.d/dsh-rb-${dir##*.}"
  if [ -f "$dir/apparmor" ] && cmp -s "$file" "$dir/apparmor"; then
    apparmor_parser -R "$file" >/dev/null 2>&1 || true
    rm -f -- "$file"
  fi
}
browser_profile(){
  [ "$ID" = ubuntu ] && [ "$VERSION_ID" = 24.04 ] && [ -n "${PLAYWRIGHT_BROWSERS_PATH:-}" ] || return 0
  [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)" = 1 ] || return 0
  step sandbox
  command -v apparmor_parser >/dev/null || fail sandbox
  local path name file
  path=$(realpath -e "$exe") || fail sandbox
  [[ "$path" =~ ^/opt/dsh-remote-browser/release\.[a-zA-Z0-9]{8}/browsers/chromium-[0-9]+/chrome-linux(64|-arm64|-x64)?/chrome$ ]] || fail sandbox
  [[ "$path" = "$release"/browsers/* ]] && [ "$(stat -c %u "$path")" = 0 ] || fail sandbox
  chgrp "$account" "$release/browsers"
  chmod 0750 "$release/browsers"
  name="dsh-rb-${release##*.}"
  file="/etc/apparmor.d/$name"
  [ ! -e "$file" ] && [ ! -L "$file" ] || fail sandbox
  printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile %s "%s" flags=(unconfined) {\n  userns,\n}\n' "$name" "$path" >"$release/apparmor"
  install -m 0644 "$release/apparmor" "$file"
  if ! apparmor_parser -a "$file"; then
    rm -f -- "$file"
    fail sandbox
  fi
}
rollback(){
  if [ "$done_ok" = 1 ]; then return; fi
  set +e
  if [ "$switching" = 1 ]; then
    systemctl stop dsh-rb.service
    if [ -n "$old" ]; then
      activate "$old"
      install -m 0644 "$old/dsh-rb.service" "$unit"
      systemctl daemon-reload
      systemctl start dsh-rb.service
    else
      systemctl disable dsh-rb.service
      rm -f "$base/current" "$unit"
      systemctl daemon-reload
    fi
  fi
  if [ "$(readlink "$base/current")" != "$release" ]; then
    drop_profile "$release"
    rm -rf -- "$release"
  fi
}
trap rollback EXIT
step upload
cat >"$release/runtime.tgz"
echo "$2  $release/runtime.tgz" | sha256sum -c - >/dev/null
tar --no-same-owner -xzf "$release/runtime.tgz" -C "$release"
rm "$release/runtime.tgz"
chmod 0755 "$release"
step packages
packages=(ca-certificates curl xz-utils tigervnc-standalone-server tigervnc-tools openbox xauth fonts-noto-cjk)
if [ "$ID" = debian ]; then packages+=(chromium chromium-sandbox); fi
apt-get -o Acquire::Retries=2 update -qq >/dev/null
apt-get -o DPkg::Lock::Timeout=90 install -qy --no-install-recommends "${packages[@]}" >/dev/null
step node
nodepath="$base/node-24.22.3"
if [ ! -x "$nodepath/bin/node" ]; then
  curl --proto '=https' -fsSL --retry 2 --max-time 210 "https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-$arch.tar.xz" -o "$release/node.tar.xz"
  echo "$hash  $release/node.tar.xz" | sha256sum -c - >/dev/null
  mkdir "$release/node"
  tar -xJf "$release/node.tar.xz" -C "$release/node" --strip-components=1
  rm "$release/node.tar.xz"
  mv "$release/node" "$nodepath"
fi
export PATH="$nodepath/bin:$PATH"
cd "$release"
npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=2 >/dev/null
step browser
if [ "$ID" = ubuntu ] && [ ! -x /usr/bin/google-chrome ]; then
  export PLAYWRIGHT_BROWSERS_PATH="$release/browsers"
  node node_modules/playwright-core/cli.js install --with-deps --no-shell chromium >/dev/null
  exe=$(node -p 'require("playwright-core").chromium.executablePath()')
elif [ "$ID" = ubuntu ]; then exe=/usr/bin/google-chrome
else exe=/usr/bin/chromium; fi
test -x "$exe"
node --input-type=module -e 'const c=JSON.parse(Buffer.from(process.argv[1],"base64"));c.executablePath=process.argv[2];console.log(JSON.stringify(c))' "$4" "$exe" >config.json
cat >relay <<'RELAY'
#!/bin/sh
case "$SSH_ORIGINAL_COMMAND" in
  control|display) exec /opt/dsh-remote-browser/node-24.22.3/bin/node /opt/dsh-remote-browser/current/main.js "$SSH_ORIGINAL_COMMAND";;
  *) exit 1;;
esac
RELAY
chmod 0755 relay
step account
if ! id "$account" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$home" --no-create-home --shell /bin/sh "$account"
fi
[ "$(getent passwd "$account"|cut -d: -f6)" = "$home" ] || fail conflict
install -d -m 0755 -o root -g root "$home" "$home/.ssh"
install -d -m 0700 -o "$account" -g "$account" "$home/.local"
browser_profile
step start
switching=1
systemctl stop dsh-rb.service 2>/dev/null || true
activate "$release"
install -m 0644 "$release/dsh-rb.service" "$unit"
systemctl daemon-reload
systemctl enable dsh-rb.service >/dev/null
systemctl start dsh-rb.service
for i in {1..180}; do
  if systemctl is-active --quiet dsh-rb.service && test -s "$data/ready" && test -S "$data/control.sock" && test -S "$data/work/screen.sock"; then
    # A failed first launch must not claim the device or grant SSH access.
    commit_device
    done_ok=1
    if [ "$own_site" = 1 ] && cmp -s "$legacy" "$old/dsh-rb-site.service"; then
      if systemctl disable --now dsh-rb-site.service; then
        rm -f "$legacy"
        systemctl daemon-reload
      fi
    fi
    if [ -n "$old" ]; then
      previous=$(readlink "$base/previous" || true)
      ln -sfn "$old" "$base/previous"
      if [[ "$previous" =~ ^/opt/dsh-remote-browser/release\.[a-zA-Z0-9]{8}$ && "$previous" != "$old" && "$previous" != "$release" ]]; then
        drop_profile "$previous"
        rm -rf -- "$previous"
      fi
    fi
    echo RB_READY
    exit 0
  fi
  if systemctl is-failed --quiet dsh-rb.service; then break; fi
  sleep .25
done
fail ready
