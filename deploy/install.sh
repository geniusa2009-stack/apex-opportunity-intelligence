#!/usr/bin/env bash
# Run once on an Ubuntu server, from a copy of this repository, as a normal sudo user.
# Usage: deploy/install.sh [encrypted data file from export-for-cloud.sh]
set -euo pipefail
APP=/opt/apex
DATA=/var/lib/apex
command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || {
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
}
sudo apt-get update -qq
sudo apt-get install -y fonts-noto-core sqlite3 openssl
id apex >/dev/null 2>&1 || sudo useradd --system --home "$DATA" --shell /usr/sbin/nologin apex
sudo mkdir -p "$APP" "$DATA" /etc/apex
sudo cp -R package.json package-lock.json tsconfig.json src test public "$APP/"
(cd "$APP" && sudo npm ci --silent && sudo npm run -s build && sudo npm prune --omit=dev --silent)
[ -f /etc/apex/env ] || printf '# HTTPS name shown by: tailscale serve status\nAPEX_PUBLIC_HOST=\n' | sudo tee /etc/apex/env >/dev/null
if [ -n "${1:-}" ]; then
  if sudo test -e "$DATA/data/platform.db"; then echo "data already exists; not overwriting"; else
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in "$1" | sudo tar -C "$DATA" -xzf -
  fi
fi
sudo chown -R apex:apex "$DATA"
sudo chmod 700 "$DATA"
sudo cp deploy/apex.service /etc/systemd/system/apex.service
sudo systemctl daemon-reload
sudo systemctl enable --now apex
sleep 5
curl -fsS -o /dev/null -w "local page: %{http_code}\n" http://127.0.0.1:4817/
echo "Next: install Tailscale, run 'sudo tailscale up' and 'sudo tailscale serve --bg 4817', put the name in /etc/apex/env, then 'sudo systemctl restart apex'."
