

---

## Deploy on Your Own Server (Ubuntu 22.04 / 24.04)

### Prerequisites
- Ubuntu 22.04 or 24.04 VPS with a **public IP**
- A domain with an **A record** pointing to that IP (e.g. `meet.example.com`)
- Ports open in cloud firewall: **22, 80, 443, 3478 tcp/udp, 40000–40100 udp**

### One-command deploy
```bash
git clone https://github.com/YOUR_USER/webrtc-meet /var/www/webrtc-meet
DOMAIN=meet.example.com EMAIL=you@example.com REPO='' \
  bash /var/www/webrtc-meet/deploy/deploy.sh
```
The script: sets the UFW firewall, installs Node 22, nginx, certbot, coturn, ffmpeg, pm2, builds the app, starts it, writes the nginx config, gets a Let's Encrypt certificate, and configures coturn.

### Update (after `git push`)
```bash
cd /var/www/webrtc-meet
bash deploy/update.sh
```

### Common commands
| Task | Command |
|------|---------|
| View logs | `pm2 logs webrtc-meet` |
| Restart server | `pm2 restart webrtc-meet` |
| Check status | `pm2 status` |
| Run pre-deploy checks | `npm --prefix server run check:prod` |
| Backup database | `bash deploy/backup.sh` |

### Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Black video / no video | Wrong `ANNOUNCED_IP` or UDP 40000–40100 blocked | Set `ANNOUNCED_IP` to VPS public IP; open UDP ports |
| No camera/mic prompt | Site not on HTTPS | Must be served via HTTPS; check certbot ran successfully |
| Fails on college Wi-Fi | TURN server not reachable | Check coturn is running (`systemctl status coturn`) and port 3478 is open |
| 502 Bad Gateway | Node server not running | `pm2 status` → `pm2 restart webrtc-meet` |
| Socket.IO connection fails | Wrong `CLIENT_ORIGIN` in `.env` | Set `CLIENT_ORIGIN=https://your-domain.com` |

### Post-deploy test checklist
- [ ] `https://meet.example.com` loads without SSL warning
- [ ] `https://meet.example.com/health` returns `{"ok":true}`
- [ ] Sign up and log in; create a room and copy the link
- [ ] Open the link on two **different networks** (phone + laptop)
- [ ] Video and audio stream in both directions (not black)
- [ ] Chat messages, raise hand, and reactions work
- [ ] Screen share (Phase 6) works
- [ ] Run load test: `npm --prefix server run test:limit`

### Docker (alternative)
```bash
cd /var/www/webrtc-meet/deploy
docker compose up -d
```
See `deploy/docker-compose.yml`. Note: `ANNOUNCED_IP` must still be set to your public IP in `server/.env`.
