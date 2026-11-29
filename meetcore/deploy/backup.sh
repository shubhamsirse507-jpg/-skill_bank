#!/usr/bin/env bash
##############################################################################
# meetcore — backup SQLite database
##############################################################################
set -euo pipefail

APP_DIR="${APP_DIR:-/var/www/meetcore}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/meetcore}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/backup_$TIMESTAMP.tar.gz"

mkdir -p "$BACKUP_DIR"
tar -czf "$OUT" -C "$APP_DIR/server" data 2>/dev/null || true
echo "[backup] $OUT ($(du -sh "$OUT" | cut -f1))"

# Keep last 14
ls -1t "$BACKUP_DIR"/backup_*.tar.gz 2>/dev/null | tail -n +15 | xargs -r rm --
