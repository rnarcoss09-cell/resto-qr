#!/usr/bin/env bash
# Installation sur un serveur Ubuntu 22.04/24.04 (VPS). Usage :
#   sudo bash deploy/vps-setup.sh votre-domaine.com 'MotDePasseAdmin' 'CleDeCreation'
# Prérequis : le domaine pointe (enregistrement A) vers l'adresse IP du serveur.
set -euo pipefail
DOMAIN="${1:?domaine}"; ADMIN="${2:?mot de passe admin}"; KEY="${3:?clé de création}"; CONTACT="${4:-}"
# pare-feu du serveur (Oracle Cloud bloque 80/443 par défaut) : sans effet ailleurs
if command -v iptables >/dev/null 2>&1; then
  for P in 80 443; do iptables -C INPUT -p tcp --dport $P -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport $P -j ACCEPT; done
  command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save || true
fi
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs debian-keyring debian-archive-keyring apt-transport-https curl gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy.list
sed -i 's#^deb #deb [signed-by=/usr/share/keyrings/caddy.gpg] #' /etc/apt/sources.list.d/caddy.list
apt-get update && apt-get install -y caddy
id resto >/dev/null 2>&1 || useradd --system --home /opt/resto-qr resto
mkdir -p /opt/resto-qr /var/lib/resto-qr /var/backups/resto-qr
cp -r package.json server.js public /opt/resto-qr/
chown -R resto /opt/resto-qr /var/lib/resto-qr /var/backups/resto-qr
cat > /etc/resto-qr.env <<ENV
PORT=3000
DB_FILE=/var/lib/resto-qr/data.db
TZ_OFFSET_MIN=60
ADMIN_PASSWORD=$ADMIN
CREATE_KEY=$KEY
CONTACT=$CONTACT
ENV
chmod 600 /etc/resto-qr.env
cat > /etc/systemd/system/resto-qr.service <<UNIT
[Unit]
Description=Commande QR
After=network.target
[Service]
User=resto
WorkingDirectory=/opt/resto-qr
EnvironmentFile=/etc/resto-qr.env
ExecStart=/usr/bin/node --no-warnings server.js
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
printf '%s {\n  reverse_proxy localhost:3000\n}\n' "$DOMAIN" > /etc/caddy/Caddyfile
# sauvegarde quotidienne (14 jours conservés)
cat > /etc/cron.daily/resto-qr-backup <<'CRON'
#!/bin/sh
D=/var/backups/resto-qr/$(date +%F).db
sudo -u resto /usr/bin/node --no-warnings -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/var/lib/resto-qr/data.db').exec(\"VACUUM INTO '$D'\")"
find /var/backups/resto-qr -name '*.db' -mtime +14 -delete
CRON
chmod +x /etc/cron.daily/resto-qr-backup
systemctl daemon-reload && systemctl enable --now resto-qr && systemctl restart caddy
echo "Terminé : https://$DOMAIN"
