#!/usr/bin/env bash
# Garage System: makes this Ubuntu computer the shop's local server.
#
# First copy the whole Garage System folder onto this computer, with its data and photos
# folders, into your Home folder. Then open a terminal in that folder and run:
#
#     bash setup-ubuntu.sh
#
# It asks for this computer's password once. It is safe to run again, for example after
# new program files have been copied in: it then just restarts the system.
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
set -euo pipefail

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n\033[1;31mStopped: %s\033[0m\n\n' "$*" >&2; exit 1; }

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT=8787
SERVICE=garage
UNIT="/etc/systemd/system/$SERVICE.service"
BUN="$HOME/.bun/bin/bun"
ME="$(id -un)"

# ---- Checks before anything is changed ----
[ "$(id -u)" -ne 0 ] || stop "run it without sudo, like this: bash setup-ubuntu.sh (it asks for the password itself)."
[ -f "$APP_DIR/server.js" ] && [ -d "$APP_DIR/src" ] || stop "keep this file in the Garage System folder, beside server.js, and run it from there."
case "$APP_DIR" in
  /media/*|/mnt/*|/run/media/*) stop "the folder is still on the flash drive. Copy it into your Home folder first, then run this again from there." ;;
esac
case "$(uname -m)" in
  x86_64|aarch64|arm64) ;;
  *) stop "this computer's processor ($(uname -m)) cannot run the garage program. It needs a 64-bit computer." ;;
esac
command -v systemctl >/dev/null || stop "this computer has no systemctl, so the system cannot be set to start by itself."

if [ ! -f "$APP_DIR/data/garage.db" ]; then
  echo "There are no records in this folder: data/garage.db is missing."
  echo "To bring the shop's records, copy the whole Garage System folder again, including the data folder."
  read -r -p "Start with an EMPTY system instead? Type yes to go on, or press Enter to stop: " answer
  [ "$answer" = "yes" ] || stop "nothing was changed."
fi

say "1/6  This computer's password"
echo "Type the password you use to sign in to this computer, then press Enter (nothing shows while you type)."
sudo -v || stop "this account cannot install programs. Sign in with the computer's administrator account and run this again."

say "2/6  Tools that Bun needs (curl and unzip)"
missing=()
command -v curl >/dev/null || missing+=(curl)
command -v unzip >/dev/null || missing+=(unzip)
if [ ${#missing[@]} -gt 0 ]; then
  sudo apt-get update || echo "Some package lists could not be refreshed. Trying anyway."
  sudo apt-get install -y "${missing[@]}" || stop "could not install ${missing[*]}. Check the internet connection and run this again."
else
  echo "Already installed."
fi

say "3/6  Bun, which runs the garage program"
if [ -x "$BUN" ]; then
  echo "Already installed (version $("$BUN" --version))."
else
  curl -fsSL https://bun.sh/install | bash || true
  [ -x "$BUN" ] || stop "Bun did not install. Check the internet connection and run this again."
fi
"$BUN" --version >/dev/null 2>&1 || stop "Bun is installed but does not start on this computer."

# Files copied as another user (for example with sudo) would stop the program from saving records.
if [ -n "$(find "$APP_DIR" -not -user "$ME" -print -quit 2>/dev/null)" ]; then
  sudo chown -R "$ME:$(id -gn)" "$APP_DIR"
fi

say "4/6  Starting the system, and making it start by itself"
sudo tee "$UNIT" >/dev/null <<EOF
[Unit]
Description=Garage System (shop server)
After=network-online.target
Wants=network-online.target

[Service]
User=$ME
WorkingDirectory=$APP_DIR
Environment=HOST=0.0.0.0
Environment=PORT=$PORT
Environment=TZ=Africa/Nairobi
EnvironmentFile=-/etc/garage.env
ExecStart=$BUN run server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload || true
sudo systemctl enable "$SERVICE" >/dev/null 2>&1 || stop "could not set the system to start by itself."
sudo systemctl restart "$SERVICE" || true
echo "It now starts whenever this computer is switched on. Nobody has to sign in."

say "5/6  Keeping the computer awake and letting the shop's devices in"
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true
echo "This computer no longer goes to sleep. The screen can still switch off."
if command -v ufw >/dev/null 2>&1 && sudo ufw status 2>/dev/null | grep -q "Status: active"; then
  for net in 192.168.0.0/16 10.0.0.0/8 172.16.0.0/12; do
    sudo ufw allow from "$net" to any port "$PORT" proto tcp >/dev/null
  done
  echo "The firewall now lets devices on the shop network in, on port $PORT."
else
  echo "No firewall is switched on, so the shop's devices can reach it."
fi

say "6/6  Checking that it answers"
ok=""
for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
if [ -z "$ok" ]; then
  sudo journalctl -u "$SERVICE" -n 30 --no-pager || true
  stop "the system did not start. Take a photo of the lines above and send it."
fi
if command -v timedatectl >/dev/null 2>&1 && [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo yes)" = "no" ]; then
  echo "Note: this computer's clock is not set automatically. Turn on Automatic Date & Time in Settings,"
  echo "so the Saturday and monthly reports are made at the right time."
fi

say "Done. The garage system is running on this computer."
echo "On this computer, open:            http://127.0.0.1:$PORT"
for ip in $(hostname -I 2>/dev/null); do
  case "$ip" in *:*) continue ;; esac
  echo "On the other PCs and phones, open:  http://$ip:$PORT"
done
echo
echo "Ask whoever looks after the router to give this computer a fixed address, so that link stays the same."
echo "On the old Windows computer, stop the system for good: press Windows+R, type shell:startup,"
echo "and delete the Garage System shortcut there."
echo "After new program files are copied into this folder, run this file again to restart the system."
