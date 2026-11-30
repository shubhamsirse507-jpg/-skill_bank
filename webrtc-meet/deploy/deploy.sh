#!/usr/bin/env bash
##############################################################################
# webrtc-meet — fresh-server deployment script for Ubuntu 22.04 / 24.04
#
# Usage:
#   chmod +x deploy/deploy.sh
#   DOMAIN=meet.example.com EMAIL=admin@example.com ./deploy/deploy.sh
#
# Required env vars:
#   DOMAIN      — your fully-qualified domain name (A record → server IP)
#   EMAIL       — Let's Encrypt renewal email
# Optional:
#   REPO        — git clone URL (default: skip clone if already present)
#   APP_DIR     — where to install (default: /var/www/webrtc-meet)
##############################################################################
set -euo pipefail

DOMAIN="${DOMAIN:?Set DOMAIN=meet.example.com}"
EMAIL="${EMAIL:?Set EMAIL=your@email.com}"
APP_DIR="${APP_DIR:-/var/www/webrtc-meet}"
REPO="${REPO:-}"
NODE_VERSION="22"
PM2_APP_NAME="webrtc-meet"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
info()    { echo -e "${GREEN}[INFO]${NC}  $*"; }
warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
fatal()   { echo -e "${RED}[FATAL]${NC} $*" >&2; exit 1; }

[[ $(id -u) -eq 0 ]] || fatal "Run as root (sudo ./deploy.sh)"

# ── 1. Firewall ──────────────────────────────────────────────────────────────
info "Configuring UFW firewall..."
ufw allow 22/tcp    comment 'SSH'
ufw allow 80/tcp    comment 'HTTP'
ufw allow 443/tcp   comment 'HTTPS'
ufw allow 3478/tcp  comment 'STUN/TURN TCP'
ufw allow 3478/udp  comment 'STUN/TURN UDP'
ufw allow 5349/tcp  comment 'TURNS TCP'
ufw allow 5349/udp  comment 'TURNS UDP'
ufw allow 40000:40100/udp comment 'mediasoup RTC UDP'
ufw allow 40000:40100/tcp comment 'mediasoup RTC TCP'
ufw allow 49152:65535/udp comment 'coturn relay UDP'
ufw --force enable
info "Firewall configured."

# ── 2. Install prerequisites ─────────────────────────────────────────────────
info "Installing system packages..."
apt-get update -qq
apt-get install -y -qq curl gnupg ca-certificates git python3 build-essential ffmpeg

# Node.js via NodeSource
if ! command -v node &>/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d 'v')" -lt "$NODE_VERSION" ]]; then
  info "Installing Node.js $NODE_VERSION..."
  curl -fsSL https://deb.nodesource.com/setup_${NODE_VERSION}.x | bash -
  apt-get install -y -qq nodejs
fi

# nginx
if ! command -v nginx &>/dev/null; then
  apt-get install -y -qq nginx
fi

# certbot
if ! command -v certbot &>/dev/null; then
  apt-get install -y -qq certbot python3-certbot-nginx
fi

# coturn
if ! command -v turnserver &>/dev/null; then
  apt-get install -y -qq coturn
fi

# pm2
if ! command -v pm2 &>/dev/null; then
  npm install -g pm2
fi

info "Prerequisites installed."

# ── 3. Clone or update repo ───────────────────────────────────────────────────
if [[ -n "$REPO" ]]; then
  if [[ -d "$APP_DIR/.git" ]]; then
    info "Updating existing repo in $APP_DIR..."
    git -C "$APP_DIR" pull --rebase
  else
    info "Cloning $REPO → $APP_DIR..."
    git clone "$REPO" "$APP_DIR"
  fi
elif [[ ! -d "$APP_DIR/server" ]]; then
  fatal "No REPO set and $APP_DIR/server not found. Set REPO=https://github.com/you/webrtc-meet.git"
fi

cd "$APP_DIR"

# ── 4. Generate secrets ───────────────────────────────────────────────────────
JWT_SECRET="$(openssl rand -hex 32)"
TURN_PASSWORD="$(openssl rand -hex 16)"
SERVER_IP="$(curl -sf https://api.ipify.org || hostname -I | awk '{print $1}')"

info "Server public IP: $SERVER_IP"

# ── 5. Write server .env ──────────────────────────────────────────────────────
info "Writing server/.env..."
mkdir -p "$APP_DIR/server/data"
cat > "$APP_DIR/server/.env" <<ENV
NODE_ENV=production
PORT=4000
DOMAIN=$DOMAIN
CLIENT_ORIGIN=https://$DOMAIN
JWT_SECRET=$JWT_SECRET
JWT_EXPIRES_IN=7d
ANNOUNCED_IP=$SERVER_IP
MEDIASOUP_NUM_WORKERS=1
MEDIASOUP_MIN_PORT=40000
MEDIASOUP_MAX_PORT=40100
MAX_PARTICIPANTS=10
STUN_URLS=stun:stun.l.google.com:19302
TURN_URL=turn:$DOMAIN:3478
TURN_USERNAME=meetcore
TURN_PASSWORD=$TURN_PASSWORD
DB_CLIENT=sqlite
DB_PATH=./data/meet.sqlite
LOG_FILE=./logs/server.log
# Django bridge (optional — leave empty if not using Django)
DJANGO_JWT_SECRET=
DJANGO_API_URL=
INTERNAL_CALLING_SECRET=
ENV

# Write client .env.production (empty → relative URLs via nginx proxy)
cat > "$APP_DIR/client/.env.production" <<ENV
VITE_API_URL=
VITE_SOCKET_URL=
ENV

# ── 6. Install deps and build ─────────────────────────────────────────────────
info "Installing dependencies..."
npm --prefix "$APP_DIR/server" install --omit=dev
npm --prefix "$APP_DIR/client" install

info "Building server (src → dist)..."
npm --prefix "$APP_DIR/server" run build

info "Building client (Vite production build)..."
npm --prefix "$APP_DIR/client" run build

# ── 7. Start server with PM2 ──────────────────────────────────────────────────
info "Starting server with PM2..."
mkdir -p /var/log/webrtc-meet
pm2 delete "$PM2_APP_NAME" 2>/dev/null || true
NODE_ENV=production pm2 start "$APP_DIR/server/dist/index.js" \
  --name "$PM2_APP_NAME" \
  --cwd "$APP_DIR/server" \
  --interpreter node \
  --env "$APP_DIR/server/.env"
pm2 startup systemd -u root --hp /root | tail -n1 | bash || true
pm2 save

# ── 8. Configure nginx ────────────────────────────────────────────────────────
info "Writing nginx config..."
sed "s/YOUR_DOMAIN/$DOMAIN/g" "$APP_DIR/deploy/nginx.conf" \
  > /etc/nginx/sites-available/webrtc-meet
ln -sf /etc/nginx/sites-available/webrtc-meet /etc/nginx/sites-enabled/webrtc-meet
rm -f /etc/nginx/sites-enabled/default

# Temporarily serve HTTP only for certbot challenge
nginx -t && systemctl reload nginx

# ── 9. Let's Encrypt SSL ──────────────────────────────────────────────────────
info "Obtaining Let's Encrypt certificate for $DOMAIN..."
certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" || \
  warn "certbot failed — verify DNS A record for $DOMAIN points to $SERVER_IP"

systemctl reload nginx

# ── 10. Configure coturn ──────────────────────────────────────────────────────
info "Configuring coturn..."
sed \
  -e "s/YOUR_SERVER_IP/$SERVER_IP/g" \
  -e "s/YOUR_DOMAIN/$DOMAIN/g" \
  -e "s/YOUR_TURN_PASSWORD/$TURN_PASSWORD/g" \
  "$APP_DIR/deploy/coturn.conf" \
  > /etc/turnserver.conf

# Enable coturn service
sed -i 's/^#*TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || true
systemctl enable coturn
systemctl restart coturn

# ── Done ──────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}════════════════════════════════════════════════════${NC}"
echo -e "${GREEN}  webrtc-meet deployed successfully!${NC}"
echo -e "${GREEN}════════════════════════════════════════════════════${NC}"
echo ""
echo "  URL       : https://$DOMAIN"
echo "  TURN user : meetcore"
echo "  TURN pass : $TURN_PASSWORD"
echo ""
echo "  Commands:"
echo "    pm2 logs $PM2_APP_NAME     # view logs"
echo "    pm2 status                 # check process"
echo "    ./deploy/update.sh         # pull & rebuild"
echo "    ./deploy/backup.sh         # back up database"
echo ""
warn "Save your TURN password — it is in server/.env"
