#!/usr/bin/env bash
##############################################################################
# webrtc-meet — backup script
# Backs up the SQLite database and any recording files to a timestamped tar.gz
##############################################################################
set -euo pipefail

APP_DIR="${APP_DIR:-/var/www/webrtc-meet}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/webrtc-meet}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/backup_$TIMESTAMP.tar.gz"

mkdir -p "$BACKUP_DIR"

echo "[backup] Creating $OUT ..."
tar -czf "$OUT" \
  -C "$APP_DIR/server" data \
  2>/dev/null || true

echo "[backup] Done: $OUT ($(du -sh "$OUT" | cut -f1))"

# Keep only the last 14 backups
ls -1t "$BACKUP_DIR"/backup_*.tar.gz 2>/dev/null | tail -n +15 | xargs -r rm --
echo "[backup] Old backups pruned. Remaining: $(ls "$BACKUP_DIR"/backup_*.tar.gz 2>/dev/null | wc -l)"
