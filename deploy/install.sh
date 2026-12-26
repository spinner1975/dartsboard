#!/bin/sh
# Dartsboard installieren oder aktualisieren (Debian, Ubuntu und andere Linux-Systeme mit systemd).
# Aufruf als root im Projektordner:  sh deploy/install.sh
# Erneuter Aufruf aktualisiert das Programm; Einstellungen und Daten bleiben erhalten.
set -eu

APP=/opt/dartsboard
ENV_FILE=/etc/dartsboard.env
UNIT=/etc/systemd/system/dartsboard.service
SRC=$(cd "$(dirname "$0")/.." && pwd)

[ "$(id -u)" = 0 ] || { echo "Bitte als root ausführen (z. B. mit sudo)." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd wird benötigt." >&2; exit 1; }
python3 -c 'import sys, sqlite3; sys.exit(sys.version_info < (3, 9))' 2>/dev/null \
  || { echo "Python 3.9 oder neuer wird benötigt (Debian/Ubuntu: apt install python3)." >&2; exit 1; }
[ -f "$SRC/server.py" ] && [ -d "$SRC/static" ] || { echo "server.py und static/ nicht gefunden in $SRC" >&2; exit 1; }

id dartsboard >/dev/null 2>&1 \
  || useradd --system --home-dir /var/lib/dartsboard --shell /usr/sbin/nologin dartsboard

# Programm: gehört root, der Dienst darf es nur lesen
install -d -m 755 "$APP" "$APP/static"
install -m 644 "$SRC/server.py" "$APP/server.py"
install -m 644 "$SRC"/static/* "$APP/static/"

WLAN=0
if [ ! -f "$ENV_FILE" ]; then
  install -m 644 "$SRC/deploy/dartsboard.env" "$ENV_FILE"
  NEU=1
  if [ -t 0 ]; then
    echo "Soll das Dartsboard von anderen Geräten im Heimnetz erreichbar sein?"
    echo "Nein nur, wenn ein Reverse Proxy auf diesem Rechner läuft."
    printf "[J/n] "
    read -r ANTWORT || ANTWORT=n
    case "$ANTWORT" in
      [nN]*) ;;
      *) sed -i 's/^BIND=.*/BIND="0.0.0.0"/' "$ENV_FILE" ;;
    esac
    echo "Dürfen Admins eine Sicherung auch über die Webseite zurückspielen?"
    echo "Praktisch im Heimnetz, nicht empfohlen, wenn die Seite aus dem Internet erreichbar ist."
    printf "[j/N] "
    read -r ANTWORT || ANTWORT=n
    case "$ANTWORT" in
      [jJyY]*) sed -i 's/^RESTORE_WEB=.*/RESTORE_WEB="ja"/' "$ENV_FILE" ;;
    esac
    echo "Dürfen Admins dieses Gerät über die Webseite neu starten und herunterfahren?"
    echo "Nur sinnvoll, wenn hier sonst nichts läuft, z. B. auf einem Raspberry Pi."
    printf "[j/N] "
    read -r ANTWORT || ANTWORT=n
    case "$ANTWORT" in
      [jJyY]*) sed -i 's/^POWER_WEB=.*/POWER_WEB="ja"/' "$ENV_FILE" ;;
    esac
    if command -v nmcli >/dev/null && LC_ALL=C nmcli -t -f TYPE device 2>/dev/null | grep -qx wifi; then
      echo "Soll dieses Gerät ein eigenes WLAN fürs Dartsboard aufmachen, wenn es kein bekanntes findet?"
      echo "Praktisch ohne WLAN vor Ort. Das eigene WLAN hat kein Internet."
      printf "[j/N] "
      read -r ANTWORT || ANTWORT=n
      case "$ANTWORT" in
        [jJyY]*) WLAN=1 ;;
      esac
    fi
  fi
else
  NEU=0
fi
install -m 644 "$SRC/deploy/dartsboard.service" "$UNIT"
install -m 755 "$SRC/deploy/dartsboard-admin" /usr/local/sbin/dartsboard-admin
install -m 755 "$SRC/deploy/dartsboard-power" /usr/local/sbin/dartsboard-power
install -m 644 "$SRC/deploy/dartsboard-power.path" "$SRC/deploy/dartsboard-power.service" /etc/systemd/system/
install -m 755 "$SRC/deploy/dartsboard-wlan" /usr/local/sbin/dartsboard-wlan
install -m 644 "$SRC/deploy/dartsboard-wlan.service" /etc/systemd/system/

systemctl daemon-reload
if grep -q '^POWER_WEB="*ja"*$' "$ENV_FILE"; then
  systemctl enable --now dartsboard-power.path >/dev/null 2>&1
else
  systemctl disable --now dartsboard-power.path >/dev/null 2>&1 || true
fi
[ "$NEU" = 1 ] || systemctl try-restart dartsboard-wlan.service >/dev/null 2>&1 || true
systemctl enable dartsboard >/dev/null 2>&1
systemctl restart dartsboard

. "$ENV_FILE"
i=0
until python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${PORT}/api/state', timeout=2)" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 15 ]; then
    echo "Der Dienst antwortet nicht. Protokoll: journalctl -u dartsboard -n 50" >&2
    exit 1
  fi
  sleep 1
done
echo "Dartsboard läuft auf ${BIND}:${PORT}."

if [ "$WLAN" = 1 ]; then
  echo
  dartsboard-admin wlan ja || echo "Das eigene WLAN ist noch nicht eingerichtet. Später nachholen mit: dartsboard-admin wlan ja" >&2
fi

if [ "$NEU" = 1 ]; then
  echo
  echo "Einstellungen anpassen: $ENV_FILE (danach: systemctl restart dartsboard)"
  if [ "$BIND" = 127.0.0.1 ]; then
    echo "Die Seite ist nur auf diesem Rechner erreichbar. Fürs Heimnetz dort BIND=\"0.0.0.0\" eintragen."
  elif command -v ufw >/dev/null && LC_ALL=C ufw status 2>/dev/null | grep -q "^Status: active"; then
    echo "Die Firewall ufw ist aktiv. Port freigeben:  ufw allow ${PORT}/tcp"
  fi
  echo "Ersten Admin einrichten: Diesen Link im Browser öffnen (7 Tage gültig, nur einmal):"
  dartsboard-admin admin-link
fi
