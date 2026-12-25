#!/usr/bin/env bash
# Atomically point /srv/lintin/current at a verified release; restores units, env and
# the previous release on any failure. Run as root under the deployment lock:
#   flock -n /run/lintin-deployment.lock bash switch_release.sh <new_release> <expected_current>
set -euo pipefail
new=$1; expected_old=$2
old=$(readlink -f /srv/lintin/current)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
keep=/var/backups/lintin-bootstrap/$stamp-pre-switch
[ "$old" = "$expected_old" ]
[ ! -e /srv/lintin/current.next ]
[ -f "$new/web/.next/BUILD_ID" ] && [ -x "$new/.venv/bin/uvicorn" ]
install -d -m 0700 "$keep"
cp -a /etc/systemd/system/lintin-api.service /etc/systemd/system/lintin-web.service \
      /etc/systemd/system/lintin-backup.service /etc/systemd/system/lintin-backup.timer \
      /etc/lintin/web.env "$keep/"
for unit in lintin-discovery.service lintin-discovery.timer \
            lintin-upload-retention.service lintin-upload-retention.timer \
            lintin-library-refresh.service lintin-library-refresh.timer; do
  [ -f "/etc/systemd/system/$unit" ] && cp -a "/etc/systemd/system/$unit" "$keep/"
done
[ -f /etc/nginx/conf.d/lintin.conf ] && cp -a /etc/nginx/conf.d/lintin.conf "$keep/nginx-lintin.conf"
[ -f /etc/nginx/snippets/lintin-proxy.inc ] && cp -a /etc/nginx/snippets/lintin-proxy.inc "$keep/nginx-lintin-proxy.inc"
printf '%s\n' "$old" > "$keep/previous-release"
echo "saved previous units/env/nginx to $keep"
rollback() {
  echo "!! rollback to $old"
  systemctl stop lintin-web lintin-api || true
  cp -a "$keep"/lintin-*.service "$keep"/lintin-backup.timer /etc/systemd/system/
  install -o root -g lintin -m 0640 "$keep/web.env" /etc/lintin/web.env
  ln -sfn "$old" /srv/lintin/current.next && mv -Tf /srv/lintin/current.next /srv/lintin/current
  # Units the previous release did not have are switched off rather than left dangling.
  for timer in lintin-discovery.timer lintin-upload-retention.timer lintin-library-refresh.timer; do
    [ -f "$keep/$timer" ] || systemctl disable --now "$timer" 2>/dev/null || true
  done
  if [ -f "$keep/nginx-lintin.conf" ]; then
    install -o root -g root -m 0644 "$keep/nginx-lintin.conf" /etc/nginx/conf.d/lintin.conf
  fi
  if [ -f "$keep/nginx-lintin-proxy.inc" ]; then
    install -d -o root -g root -m 0755 /etc/nginx/snippets
    install -o root -g root -m 0644 "$keep/nginx-lintin-proxy.inc" /etc/nginx/snippets/lintin-proxy.inc
  else
    rm -f /etc/nginx/snippets/lintin-proxy.inc
  fi
  nginx -t && systemctl reload nginx || true
  systemctl daemon-reload
  systemctl start lintin-api lintin-web
}
trap rollback ERR
install -o root -g lintin -m 0640 "$new/deploy/tencent-web/web.env.example" /etc/lintin/web.env
systemctl stop lintin-web lintin-api
ln -s "$new" /srv/lintin/current.next
mv -Tf /srv/lintin/current.next /srv/lintin/current
for unit in lintin-api.service lintin-web.service lintin-backup.service lintin-backup.timer \
            lintin-discovery.service lintin-discovery.timer \
            lintin-upload-retention.service lintin-upload-retention.timer \
            lintin-library-refresh.service lintin-library-refresh.timer \
            lintin-youtube-import.service; do
  [ -f "$new/deploy/tencent-web/$unit" ] || continue
  install -o root -g root -m 0644 "$new/deploy/tencent-web/$unit" "/etc/systemd/system/$unit"
done
# Only the configured publisher may provide discovery metadata to this inbox.
install -d -o "${LINTIN_INBOX_OWNER:-lintin}" -g lintin -m 2770 /srv/lintin/shared/youtube-inbox
systemctl daemon-reload
systemctl start lintin-api lintin-web
if [ -f "$new/deploy/tencent-web/nginx-lintin.conf" ]; then
  install -d -o root -g root -m 0755 /etc/nginx/snippets
  if [ -f "$new/deploy/tencent-web/nginx-lintin-proxy.inc" ]; then
    install -o root -g root -m 0644 "$new/deploy/tencent-web/nginx-lintin-proxy.inc" /etc/nginx/snippets/lintin-proxy.inc
  fi
  install -o root -g root -m 0644 "$new/deploy/tencent-web/nginx-lintin.conf" /etc/nginx/conf.d/lintin.conf
  nginx -t
  systemctl reload nginx
fi
systemctl restart lintin-backup.timer
for timer in lintin-discovery.timer lintin-upload-retention.timer lintin-library-refresh.timer; do
  if [ -f "/etc/systemd/system/$timer" ]; then
    systemctl enable "$timer" >/dev/null 2>&1
    systemctl restart "$timer"
  fi
done
trap - ERR
echo "current -> $(readlink -f /srv/lintin/current)"
systemctl is-active lintin-api lintin-web lintin-backup.timer
