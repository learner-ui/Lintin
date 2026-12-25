#!/bin/bash
# Run interactively on the Mac after reproducing. Uses Apple's log utility;
# no app installation, configuration changes, full sysdiagnose or uploads.
set -euo pipefail
device=${1:-}
bundle=${2:-app.wind4557.anteater5891}
if [[ ! "$device" =~ ^[A-Fa-f0-9-]{24,36}$ || ! "$bundle" =~ ^[A-Za-z0-9.-]+$ ]]; then
  echo "Usage: sudo bash $0 <iPhone-UDID> [installed-bundle-id]" >&2
  exit 64
fi
if [[ "$(id -u)" != 0 ]]; then
  echo "Apple log collect requires administrator privileges. Run this script with sudo in your own Terminal." >&2
  exit 77
fi
directory=$(mktemp -d /tmp/lintin-playback-XXXXXX)
output="$directory/system.logarchive"
predicate="subsystem == 'app.lintin.mobile' OR ((process == 'SpringBoard' OR process == 'runningboardd' OR process == 'mediaserverd' OR process == 'mediaremoted') AND (eventMessage CONTAINS[c] '$bundle' OR eventMessage CONTAINS[c] 'Lintin'))"
# The collection runs as root, but its results must be readable by the user and
# their local diagnostic tools. The fresh directory is owned by root until this
# exit handler runs; it never changes ownership of an existing/user-supplied path.
finish() {
  if [[ "${SUDO_UID:-}" =~ ^[0-9]+$ && "${SUDO_GID:-}" =~ ^[0-9]+$ ]]; then
    chown -R "$SUDO_UID:$SUDO_GID" "$directory"
  fi
}
trap finish EXIT
/usr/bin/log collect --device-udid "$device" --last 5m --size 3m \
  --predicate "$predicate" --output "$output"
/usr/bin/log show --archive "$output" --style ndjson --info --debug \
  --predicate "$predicate" > "$directory/Lintin-system-events.ndjson"
printf 'Local device logs: %s\n' "$directory"
