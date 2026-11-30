#!/usr/bin/env bash
##############################################################################
# meetcore — fresh-server deployment script for Ubuntu 22.04 / 24.04
#
# Usage:
#   chmod +x deploy/deploy.sh
#   DOMAIN=meet.example.com EMAIL=admin@example.com ./deploy/deploy.sh
##############################################################################
set -euo pipefail

DOMAIN="${DOMAIN:?Set DOMAIN=meet.example.com}"
EMAIL="${EMAIL:?Set EMAIL=your@email.com}"
APP_DIR="${APP_DIR:-/var/www/meetcore}"
REPO="${REPO:-}"
NODE_VERSION="22"
PM2_APP_NAME="meetcore"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
info()  { echo -e "${GREEN}[INFO]${NC}  $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
fatal() { echo -e "${RED}[FATAL]${NC} $*" >&2; exit 1; }

[[ $(id -u) -eq 0 ]] || fatal "Run as root (sudo ./deploy.sh)"

# ── 1. Firewall ──────────────────────────────────────────────────────────────
info "Configuring UFW..."
ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp
ufw allow 3478/tcp; ufw allow 3478/udp; ufw allow 5349/tcp; ufw allow 5349/udp
ufw allow 40000:40100/udp; ufw allow 40000:40100/tcp
ufw allow 49152:65535/udp
ufw --force enable

# ── 2. Install system packages ───────────────────────────────────────────────
info "Installing system packages..."
apt-get update -qq
apt-get install -y -qq curl gnupg ca-certificates git python3 build-essential ffmpeg

if ! command -v node &>/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d 'v')" -lt "$NODE_VERSION" ]]; then
  curl -fsSL https://deb.nodesource.com/setup_${NODE_VERSION}.x | bash -
  apt-get install -y -qq nodejs
fi
command -v nginx   &>/dev/null || apt-get install -y -qq nginx
command -v certbot &>/dev/null || apt-get install -y -qq certbot python3-certbot-nginx
command -v turnserver &>/dev/null || apt-get install -y -qq coturn
command -v pm2     &>/dev/null || npm install -g pm2

# ── 3. Clone or update repo ───────────────────────────────────────────────────
if [[ -n "$REPO" ]]; then
  [[ -d "$APP_DIR/.git" ]] && git -C "$APP_DIR" pull --rebase \
    || git clone "$REPO" "$APP_DIR"
elif [[ ! -d "$APP_DIR/server" ]]; then
  fatal "No REPO set and $APP_DIR/server not found."
fi
cd "$APP_DIR"

# ── 4. Generate secrets ───────────────────────────────────────────────────────
JWT_SECRET="$(openssl rand -hex 32)"
TURN_PASSWORD="$(openssl rand -hex 16)"
SERVER_IP="$(curl -sf https://api.ipify.org || hostname -I | awk '{print $1}')"
info "Server IP: $SERVER_IP"

# ── 5. Write server .env ──────────────────────────────────────────────────────
mkdir -p "$APP_DIR/server/data"
cat > "$APP_DIR/server/.env" <<ENV
NODE_ENV=production
PORT=4000
DOMAIN=$DOMAIN
CLIENT_ORIGIN=https://$DOMAIN
JWT_SECRET=$JWT_SECRET
JWT_EXPIRES_IN=7d
ANNOUNCED_IP=$SERVER_IP
MEDIASOUP_LISTEN_IP=0.0.0.0
MEDIASOUP_MIN_PORT=40000
MEDIASOUP_MAX_PORT=40100
DEFAULT_MAX_PARTICIPANTS=20
DEFAULT_MAX_DURATION_MINUTES=0
STUN_URLS=stun:stun.l.google.com:19302
TURN_URL=turn:$DOMAIN:3478
TURN_USERNAME=meetcore
TURN_PASSWORD=$TURN_PASSWORD
DB_CLIENT=sqlite
DB_PATH=./data/meetcore.sqlite
DJANGO_JWT_SECRET=
DJANGO_API_URL=
INTERNAL_CALLING_SECRET=
ENV

cat > "$APP_DIR/client/.env.production" <<ENV
VITE_API_URL=
VITE_SOCKET_URL=
ENV

# ── 6. Install deps and build ─────────────────────────────────────────────────
info "Installing server deps..."
npm --prefix "$APP_DIR/server" install --omit=dev
info "Installing client deps..."
npm --prefix "$APP_DIR/client" install

info "Compiling TypeScript server..."
npm --prefix "$APP_DIR/server" run build

info "Building React client..."
npm --prefix "$APP_DIR/client" run build

# ── 7. Start with PM2 ────────────────────────────────────────────────────────
mkdir -p /var/log/meetcore
pm2 delete "$PM2_APP_NAME" 2>/dev/null || true
NODE_ENV=production pm2 start "$APP_DIR/server/dist/index.js" \
  --name "$PM2_APP_NAME" --cwd "$APP_DIR/server"
pm2 startup systemd -u root --hp /root | tail -n1 | bash || true
pm2 save

# ── 8. nginx ──────────────────────────────────────────────────────────────────
sed "s/YOUR_DOMAIN/$DOMAIN/g" "$APP_DIR/deploy/nginx.conf" \
  > /etc/nginx/sites-available/meetcore
ln -sf /etc/nginx/sites-available/meetcore /etc/nginx/sites-enabled/meetcore
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

# ── 9. Let's Encrypt ─────────────────────────────────────────────────────────
certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" || \
  warn "certbot failed — verify DNS A record for $DOMAIN → $SERVER_IP"
systemctl reload nginx

# ── 10. coturn ───────────────────────────────────────────────────────────────
sed -e "s/YOUR_SERVER_IP/$SERVER_IP/g" \
    -e "s/YOUR_DOMAIN/$DOMAIN/g" \
    -e "s/YOUR_TURN_PASSWORD/$TURN_PASSWORD/g" \
    "$APP_DIR/deploy/coturn.conf" > /etc/turnserver.conf
sed -i 's/^#*TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || true
systemctl enable coturn && systemctl restart coturn

# ── Done ──────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}════════ meetcore deployed! ════════${NC}"
echo "  URL       : https://$DOMAIN"
echo "  TURN user : meetcore"
echo "  TURN pass : $TURN_PASSWORD"
echo "  pm2 logs $PM2_APP_NAME"
warn "Save your TURN password — it's in server/.env"
