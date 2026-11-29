#!/usr/bin/env bash
##############################################################################
# meetcore — zero-downtime update
##############################################################################
set -euo pipefail

APP_DIR="${APP_DIR:-/var/www/meetcore}"
PM2_APP_NAME="meetcore"

cd "$APP_DIR"
PREV="$(git rev-parse HEAD)"
git pull --rebase
NEW="$(git rev-parse HEAD)"

[[ "$PREV" == "$NEW" ]] && { echo "Already up to date."; exit 0; }

npm --prefix server install --omit=dev
npm --prefix client install
npm --prefix server run build
npm --prefix client run build

pm2 restart "$PM2_APP_NAME" --update-env
nginx -t && systemctl reload nginx

echo "Updated $PREV → $NEW"
echo "Rollback: git -C $APP_DIR checkout $PREV && npm --prefix server run build && pm2 restart $PM2_APP_NAME"
