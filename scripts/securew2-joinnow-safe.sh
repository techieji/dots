#!/usr/bin/env nix-shell
#!nix-shell -i bash -p bash coreutils gnused gzip gnutar ripgrep openssl python3 python3Packages.dbus-python xdg-utils wpa_supplicant

set -euo pipefail

check_only=false
if [[ "${1:-}" == "--check" ]]; then
  check_only=true
  shift
fi

installer="${1:-${HOME}/Downloads/SecureW2_JoinNow.run}"

if [[ ! -r "$installer" ]]; then
  echo "SecureW2 installer not found or unreadable: $installer" >&2
  exit 1
fi

workdir="$(mktemp -d /tmp/securew2-joinnow-safe.XXXXXX)"
cleanup() {
  rm -rf -- "$workdir"
}
trap cleanup EXIT

sed '0,/^#ARCHIVE#$/d' "$installer" \
  | gzip -dc \
  | tar -xf - -C "$workdir"

required_files=(actions.py client.py detect.py main.py SecureW2.cloudconfig)
for required_file in "${required_files[@]}"; do
  if [[ ! -f "$workdir/$required_file" ]]; then
    echo "Invalid SecureW2 payload: missing $required_file" >&2
    exit 1
  fi
done

# NixOS keeps programs outside the FHS paths hard-coded by SecureW2.
sed -i \
  's/from os import access, listdir, path, walk, X_OK/from os import access, environ, listdir, path, walk, X_OK/' \
  "$workdir/detect.py"
sed -i \
  "s|BIN_DIRS = \[ '/bin', '/usr/bin', '/usr/local/bin' \]|BIN_DIRS = environ.get('PATH', '').split(':') + [ '/bin', '/usr/bin', '/usr/local/bin' ]|" \
  "$workdir/detect.py"

# wpa_supplicant is sandboxed away from home directories on NixOS. The NixOS
# configuration bind-mounts the persisted enrollment at this service-visible
# location.
sed -i '1i import os' "$workdir/dbusproxies.py"
sed -i \
  "s|dbus_path(credentials.certificate.file)|dbus_path(credentials.certificate.file.replace(os.path.expanduser('~/.joinnow'), '/persist/home/prajasekar/.joinnow'))|" \
  "$workdir/dbusproxies.py"
sed -i \
  "s|dbus_path(credentials.certificate.private_key.uri())|dbus_path(credentials.certificate.private_key.uri().replace(os.path.expanduser('~/.joinnow'), '/persist/home/prajasekar/.joinnow'))|" \
  "$workdir/dbusproxies.py"
sed -i \
  "s|dbus_path(networksetting.get_certificate_file())|dbus_path(networksetting.get_certificate_file().replace(os.path.expanduser('~/.joinnow'), '/persist/home/prajasekar/.joinnow'))|" \
  "$workdir/dbusproxies.py"

# Use a localhost OAuth callback. Browser-title scanning is unreliable under
# Wayland/XWayland and is unnecessary for the SecureW2 flow.
sed -i \
  "s/auth_type = self.enrollconfig.int('webSSOConfirmType', default=1)/auth_type = SW2_PALADIN_TLS_ENROLL_WEBSSO_CONFIRM_TYPE_LOCAL_SERVER/" \
  "$workdir/actions.py"

# Helium does not reliably handle xdg-open. Bypass browser detection entirely
# and print the one-time SSO URL from the action that generated it.
sed -i \
  's/browser = websso.try_find_browser()/browser = None/' \
  "$workdir/actions.py"
sed -i \
  "s/browser.navigate_to(url)/print(); print('Open this URL in Helium:'); print(url); print('', flush=True)/" \
  "$workdir/actions.py"

# Creating an autoconnect profile while eduroam is in range can switch networks
# before the installer exits. Keep the profile manual so nmtui is the only thing
# that activates it.
sed -i \
  's/self.autoconnect = True if self.config.int('\''connection\/connectionMode'\'') == AddWLANAction.SW2_PALADIN_SSID_CONNECTIONMODE_AUTO else False/self.autoconnect = False/' \
  "$workdir/actions.py"

# Keep enrollment, CA installation, and profile creation, but omit SecureW2's
# final Connect action and any RemoveSSID actions.
sed -i \
  's/self.actions = \[ factory.create(a) for a in self.devicecfg.findall('\''actions\/action'\'') \]/self.actions = [ action for action in [ factory.create(a) for a in self.devicecfg.findall('\''actions\/action'\'') ] if action.ID not in (12, 16) ]/' \
  "$workdir/client.py"

if rg -q "self.autoconnect = True if|self.actions = \[ factory.create|browser.navigate_to\(url\)|browser = websso.try_find_browser" \
  "$workdir/actions.py" "$workdir/client.py"; then
  echo "SecureW2 payload did not match the expected version; refusing to run it." >&2
  exit 1
fi
if ! rg -q "Open this URL in Helium" "$workdir/actions.py"; then
  echo "Failed to install the manual authentication URL hook; refusing to run." >&2
  exit 1
fi
if rg -q "dbus_path\(credentials.certificate.file\)|dbus_path\(credentials.certificate.private_key.uri\(\)\)|dbus_path\(networksetting.get_certificate_file\(\)\)" \
  "$workdir/dbusproxies.py"; then
  echo "Failed to install the NixOS certificate-path mapping; refusing to run." >&2
  exit 1
fi

main_args=()
if $check_only; then
  main_args=(--interpreter-detect --verbose-detect-external)
  echo "Checking the adapted SecureW2 payload without making system changes."
else
  echo "This will enroll a Cornell client certificate and replace the saved eduroam profile."
  echo "It will not activate eduroam or remove the currently connected network."
fi
echo

(
  cd "$workdir"
  python3 main.py "${main_args[@]}"
)
