#!/usr/bin/env bash
# Dartsboard in einem neuen Proxmox-Container (LXC) installieren.
# Aufruf als root in der Shell des Proxmox-Servers:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/spinner1975/dartsboard/main/deploy/proxmox.sh)"
# Fragt zuerst alles ab und legt erst nach der Bestätigung etwas an. Bestehende Container bleiben unberührt.
set -euo pipefail
umask 022  # sonst übernimmt der Container strengere Rechte von hier und kann seine eigenen Dateien nicht lesen

SOURCE_URL="https://codeload.github.com/spinner1975/dartsboard/tar.gz/refs/heads/main"
CREATED=""
WORK=""

die() { echo "Fehler: $*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }
finish() {
  local code=$?
  [ -z "$WORK" ] || rm -rf "$WORK"
  if [ "$code" -ne 0 ] && [ -n "$CREATED" ]; then
    printf '\nAbgebrochen. Der angefangene Container %s ist noch da. Entfernen mit:\n  pct stop %s; pct destroy %s\n' "$CREATED" "$CREATED" "$CREATED" >&2
  fi
}
trap finish EXIT

# ---------- Prüfungen ----------

is_id() { [[ $1 =~ ^[1-9][0-9]{2,8}$ ]] || { echo "Eine Zahl ab 100."; return 1; }
  if [ -e "/etc/pve/lxc/$1.conf" ] || [ -e "/etc/pve/qemu-server/$1.conf" ] || ! pvesh get /cluster/nextid --vmid "$1" >/dev/null 2>&1; then
    echo "Die ID $1 ist schon vergeben."; return 1; fi; }
is_host() { [[ $1 =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$ ]] || { echo "Nur Buchstaben, Ziffern und Bindestrich."; return 1; }; }
is_ip() {
  local part parts
  [[ $1 =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "Bitte eine IPv4-Adresse eingeben, z. B. 192.168.1.50."; return 1; }
  IFS=. read -ra parts <<<"$1"
  for part in "${parts[@]}"; do ((10#$part <= 255)) || { echo "$1 ist keine gültige Adresse."; return 1; }; done
}
is_net() {
  [ "$1" = dhcp ] && return 0
  [[ $1 =~ ^([0-9.]+)/([0-9]{1,2})$ ]] && ((10#${BASH_REMATCH[2]} >= 1 && 10#${BASH_REMATCH[2]} <= 32)) \
    || { echo "Bitte dhcp oder Adresse mit Netzgröße eingeben, z. B. 192.168.1.50/24."; return 1; }
  is_ip "${1%/*}" || return 1
  if ping -c1 -W1 "${1%/*}" >/dev/null 2>&1; then echo "${1%/*} antwortet schon im Netz, bitte eine freie Adresse nehmen."; return 1; fi
}
is_ip_or_empty() { [ -z "$1" ] || is_ip "$1"; }
is_vlan() { [ -z "$1" ] || { [[ $1 =~ ^[0-9]{1,4}$ ]] && ((10#$1 >= 1 && 10#$1 <= 4094)); } || { echo "Eine Zahl von 1 bis 4094 oder leer."; return 1; }; }
is_bridge() { [[ $1 =~ ^[a-zA-Z0-9_.-]+$ ]] && [ -e "/sys/class/net/$1" ] || { echo "Die Netzwerkbrücke $1 gibt es hier nicht."; return 1; }; }
is_port() { [[ $1 =~ ^[0-9]{4,5}$ ]] && ((10#$1 >= 1024 && 10#$1 <= 65535)) || { echo "Eine Zahl von 1024 bis 65535."; return 1; }; }
is_url() { [ -z "$1" ] || [[ $1 =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?$ ]] || { echo "Zum Beispiel https://darts.example.org, ohne Pfad, oder leer."; return 1; }; }
is_storage() { grep -qxF -- "$1" <<<"$CHOICES" || { echo "Möglich sind: $(paste -sd' ' <<<"$CHOICES")"; return 1; }; }

# ask VARIABLE PRÜFUNG FRAGE [VORGABE]
ask() {
  local answer
  while :; do
    read -rp "$3${4:+ [$4]}: " answer || die "Keine Eingabe möglich. Bitte wie in der README beschrieben aufrufen."
    answer=${answer:-${4:-}}
    if "$2" "$answer"; then printf -v "$1" '%s' "$answer"; return; fi
  done
}
ask_password() {
  local again
  while :; do
    read -rsp "Root-Passwort für den Container (mindestens 8 Zeichen): " PASSWORD || die "Keine Eingabe möglich."; echo
    [ "${#PASSWORD}" -ge 8 ] || { echo "Zu kurz."; continue; }
    read -rsp "Passwort wiederholen: " again || die "Keine Eingabe möglich."; echo
    [ "$PASSWORD" = "$again" ] && return
    echo "Die Eingaben sind verschieden."
  done
}
storages() { pvesm status --content "$1" 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1 }'; }

[ "$(id -u)" = 0 ] || die "Bitte als root ausführen."
for tool in pct pveam pvesm pvesh pveversion curl; do
  command -v "$tool" >/dev/null || die "$tool fehlt. Das Skript läuft nur in der Shell des Proxmox-Servers."
done

# ---------- Abfragen ----------

echo "Dartsboard als Proxmox-Container installieren"
echo "In eckigen Klammern steht die Vorgabe, Enter übernimmt sie."
echo
ask CTID is_id "Container-ID" "$(pvesh get /cluster/nextid | tr -d '"')"
ask NAME is_host "Name des Containers" dartsboard

CHOICES=$(storages rootdir); [ -n "$CHOICES" ] || die "Kein Speicher für Container gefunden."
ask STORAGE is_storage "Speicher für den Container ($(paste -sd' ' <<<"$CHOICES"))" "$(grep -xm1 local-lvm <<<"$CHOICES" || head -n1 <<<"$CHOICES")"
CHOICES=$(storages vztmpl); [ -n "$CHOICES" ] || die "Kein Speicher für Vorlagen gefunden (Inhalt: Container-Template)."
TEMPLATES=$(grep -xm1 local <<<"$CHOICES" || head -n1 <<<"$CHOICES")

echo
echo "Netzwerk"
ask BRIDGE is_bridge "Netzwerkbrücke" vmbr0
ask VLAN is_vlan "VLAN (leer: keins)"
ask ADDRESS is_net "IP-Adresse mit Netzgröße, z. B. 192.168.1.50/24, oder dhcp" dhcp
GATEWAY="" DNS=""
if [ "$ADDRESS" != dhcp ]; then
  ask GATEWAY is_ip "Gateway" "$(ip -4 route show default | awk 'NR == 1 { print $3 }')"
  ask DNS is_ip_or_empty "DNS-Server (leer: wie der Proxmox-Server)"
fi
ask PORT is_port "Port der Webseite" 3008

echo
echo "Zugriff aus dem Internet (nur mit Reverse Proxy, sonst leer lassen)"
ask PUBLIC_URL is_url "Öffentliche Adresse, z. B. https://darts.example.org"
PROXY=""
[ -z "$PUBLIC_URL" ] || ask PROXY is_ip_or_empty "IP-Adresse des Reverse Proxys"

echo
ask_password

echo
echo "Container $CTID ($NAME) auf $STORAGE, 1 Kern, 512 MB RAM, 4 GB Platte"
echo "Netz: $BRIDGE${VLAN:+, VLAN $VLAN}, $ADDRESS${GATEWAY:+, Gateway $GATEWAY}${DNS:+, DNS $DNS}, Port $PORT"
read -rp "Jetzt anlegen? [j/N]: " answer || answer=""
[[ $answer =~ ^[jJyY] ]] || { echo "Nichts geändert."; exit 0; }

# ---------- Anlegen ----------

WORK=$(mktemp -d)
step "Dartsboard herunterladen"
if [ -n "${DARTSBOARD_TAR:-}" ]; then cp -- "$DARTSBOARD_TAR" "$WORK/dartsboard.tar.gz"  # eigener Stand statt GitHub
else curl -fsSL "$SOURCE_URL" -o "$WORK/dartsboard.tar.gz"; fi

step "Debian-Vorlage bereitstellen"
# Debian 13 kennt Proxmox erst ab Version 9 sicher
[[ $(pveversion) =~ pve-manager/([0-9]+) ]] || die "Proxmox-Version nicht erkannt."
if ((BASH_REMATCH[1] >= 9)); then DEBIAN=13; else DEBIAN=12; fi
pveam update >/dev/null || echo "Liste der Vorlagen nicht aktualisiert, es geht mit der vorhandenen weiter."
TEMPLATE=$(pveam available --section system | awk '{ print $2 }' | grep "^debian-$DEBIAN-standard_.*_amd64" | sort -V | tail -n1) || true
[ -n "$TEMPLATE" ] || die "Keine Vorlage für Debian $DEBIAN gefunden."
pveam list "$TEMPLATES" | grep -F "$TEMPLATE" >/dev/null || pveam download "$TEMPLATES" "$TEMPLATE"

step "Container $CTID anlegen"
NET="name=eth0,bridge=$BRIDGE,ip=$ADDRESS${GATEWAY:+,gw=$GATEWAY}${VLAN:+,tag=$VLAN}"
# nesting: Das systemd im Container braucht es für die Absicherung des Dienstes
pct create "$CTID" "$TEMPLATES:vztmpl/$TEMPLATE" --hostname "$NAME" --unprivileged 1 --features nesting=1 \
  --cores 1 --memory 512 --swap 256 --rootfs "$STORAGE:4" --net0 "$NET" ${DNS:+--nameserver "$DNS"} --onboot 1
CREATED=$CTID
pct start "$CTID"

inside() { pct exec "$CTID" -- "$@"; }
step "Auf das Netzwerk warten"
for i in $(seq 30); do
  inside getent hosts deb.debian.org </dev/null >/dev/null 2>&1 && break
  [ "$i" -lt 30 ] || die "Der Container erreicht das Internet nicht. Bitte IP-Adresse, Gateway und DNS prüfen."
  sleep 2
done
# Über die Standardeingabe, damit das Passwort nicht in der Prozessliste steht
printf 'root:%s\n' "$PASSWORD" | inside chpasswd
unset PASSWORD

step "Dartsboard installieren"
inside sh -c 'export DEBIAN_FRONTEND=noninteractive LC_ALL=C; apt-get -qq update && apt-get -qq -y install python3 curl ca-certificates sqlite3 >/dev/null' </dev/null
pct push "$CTID" "$WORK/dartsboard.tar.gz" /root/dartsboard.tar.gz
inside sh -euc '
  rm -rf /root/dartsboard && mkdir /root/dartsboard
  tar xzf /root/dartsboard.tar.gz -C /root/dartsboard --strip-components=1 --no-same-owner
  rm /root/dartsboard.tar.gz
  cd /root/dartsboard
  sed -e "s|^BIND=.*|BIND=\"0.0.0.0\"|" -e "s|^PORT=.*|PORT=\"$1\"|" -e "s|^PUBLIC_URL=.*|PUBLIC_URL=\"$2\"|" \
    -e "s|^TRUSTED_PROXIES=.*|TRUSTED_PROXIES=\"127.0.0.1 ::1${3:+ $3}\"|" \
    -e "s|^RESTORE_WEB=.*|RESTORE_WEB=\"$([ -n "$2" ] && echo nein || echo ja)\"|" deploy/dartsboard.env > /etc/dartsboard.env
  chmod 644 /etc/dartsboard.env
  sh deploy/install.sh' sh "$PORT" "$PUBLIC_URL" "$PROXY" </dev/null

if [ "$ADDRESS" = dhcp ]; then IP=$(inside hostname -I </dev/null | awk '{ print $1 }'); else IP=${ADDRESS%/*}; fi
LINK=$(inside /usr/local/sbin/dartsboard-admin admin-link </dev/null)
CREATED=""

step "Fertig"
echo "Dartsboard im Heimnetz: http://$IP:$PORT"
echo
echo "Diesen Link im Browser öffnen und den ersten Admin anlegen (7 Tage gültig, nur einmal):"
echo "  ${LINK//<server>/$IP}"
[ -z "$PUBLIC_URL" ] || echo "Der Link geht erst, wenn der Reverse Proxy $PUBLIC_URL an http://$IP:$PORT weiterleitet."
