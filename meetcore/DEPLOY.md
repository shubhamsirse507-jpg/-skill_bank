

---

## Deploy on Your Own Server (Ubuntu 22.04 / 24.04)

### Prerequisites
- Ubuntu 22.04 or 24.04 VPS with a **public IP**
- Domain A record pointing to your server IP (`meet.example.com`)
- Cloud firewall open: **22, 80, 443, 3478 tcp/udp, 40000–40100 udp**

### One-command deploy
```bash
git clone https://github.com/YOUR_USER/meetcore /var/www/meetcore
DOMAIN=meet.example.com EMAIL=you@example.com REPO='' \
  bash /var/www/meetcore/deploy/deploy.sh
```

### Update
```bash
cd /var/www/meetcore && bash deploy/update.sh
```

### Common commands
| Task | Command |
|------|---------|
| View logs | `pm2 logs meetcore` |
| Restart server | `pm2 restart meetcore` |
| Check status | `pm2 status` |
| Pre-deploy checks | `npm --prefix server run check:prod` |
| Backup database | `bash deploy/backup.sh` |

### Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Black video | Wrong `ANNOUNCED_IP` | Set `ANNOUNCED_IP` to VPS public IP in `server/.env` |
| No camera prompt | Site not on HTTPS | Verify certbot ran; force HTTPS in nginx |
| Fails on college Wi-Fi | No TURN server | Check coturn: `systemctl status coturn`, ports 3478 open |
| 502 Bad Gateway | Node not running | `pm2 restart meetcore`; check `pm2 logs meetcore` |
| CORS error | `CLIENT_ORIGIN` wrong | Set `CLIENT_ORIGIN=https://your-domain.com` |

### Post-deploy checklist
- [ ] `https://meet.example.com` loads (no SSL warning)
- [ ] `/health` returns `{"ok":true}`
- [ ] Sign up, create room, join from two different networks
- [ ] Video/audio both directions (not black)
- [ ] Chat and hand-raise work
- [ ] `npm --prefix server run test:phase1` passes against live server
