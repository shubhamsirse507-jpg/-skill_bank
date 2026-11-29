#!/usr/bin/env bash
##############################################################################
# webrtc-meet — zero-downtime update script
# Run from the repo root on the server.
##############################################################################
set -euo pipefail

APP_DIR="${APP_DIR:-/var/www/webrtc-meet}"
PM2_APP_NAME="webrtc-meet"

RED='\033[0;31m'; GREEN='\033[0;32m'; NC='\033[0m'
info() { echo -e "${GREEN}[INFO]${NC}  $*"; }
fatal() { echo -e "${RED}[FATAL]${NC} $*" >&2; exit 1; }

cd "$APP_DIR"

PREV_COMMIT="$(git rev-parse HEAD)"

info "Pulling latest changes..."
git pull --rebase

NEW_COMMIT="$(git rev-parse HEAD)"

if [[ "$PREV_COMMIT" == "$NEW_COMMIT" ]]; then
  info "Already up to date ($NEW_COMMIT). Nothing to do."
  exit 0
fi

info "Changes detected ($PREV_COMMIT → $NEW_COMMIT). Rebuilding..."

npm --prefix server install --omit=dev
npm --prefix client install

npm --prefix server run build
npm --prefix client run build

info "Restarting server..."
pm2 restart "$PM2_APP_NAME" --update-env

info "Reloading nginx..."
nginx -t && systemctl reload nginx

info "Update complete. Running on $NEW_COMMIT."
info "To roll back: git checkout $PREV_COMMIT && npm --prefix server run build && pm2 restart $PM2_APP_NAME"
