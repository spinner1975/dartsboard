# Dartsboard

Darts-Punkte zählen und auswerten, für Handy, Tablet am Board und Computer.
Ein Python-Programm ohne weitere Pakete, die Daten liegen in einer SQLite-Datei.

![501 am Tablet mit Eingabe über die Dartscheibe](docs/bilder/spiel-scheibe.png)

- Spiele: 301, 501, 701, 1001, Cricket (15 bis 20 und Bull) und Cricket mit ausgelosten Zahlen.
- Turniere: K.-o. (2 bis 32 Spieler, Freilose, Spiel um Platz 3) und jeder gegen jeden (bis 16), je 1 bis 5 Gewinnlegs, als Einzel oder Doppel (Zweierteams mit gemeinsamem Punktestand). Auf bis zu 8 Scheiben gleichzeitig, der Plan verteilt die Spiele.
- Bei 301 bis 1001 und Cricket können die Übrigen nach dem Sieg um die Plätze weiterspielen.
- Training: Shanghai, Around the Clock, Fuchsjagd.
- Eingabe über Dartscheibe, Zahlenfeld, (bei 301 bis 1001) die Summe der Aufnahme mit Schnelltasten oder dem Rest (ist er mit drei Darts auszumachen, beendet langes Drücken auf eine grüne 1, 2 oder 3 das Leg mit so vielen Darts; geht es unter 180 nicht, steht der Rest in Rot), zu zweit mit beiden Spielern groß nebeneinander, oder (bei Cricket) die Tafel mit einer Zeile je Spieler, jederzeit umschaltbar.
- Spieler mit Vorname, Nachname, Spitzname und Verein; Pflicht ist nur der Vorname. Im Spiel steht der Spitzname, wenn es einen gibt.
- Spieler vor und während des Spiels hinzufügen, rausnehmen und verschieben. Sie bleiben gespeichert, bis man sie löscht.
- Bilder: ein Vereinslogo für die ganze Seite (Admin), dazu je Spieler ein Profilbild und ein eigenes Vereinslogo. Mit dem Haken „Eigener Verein“ nimmt ein Spieler automatisch das Logo der Seite.
- Auswertung je Spiel und langfristig, auch für einen frei gewählten Zeitraum, Export aller Würfe als CSV.
- Drucken oder als PDF speichern: Spielbericht, Turnierbericht mit Bestwerten und Urkunden für die ersten drei Plätze.
- Zugang nur über Einladungslinks, die ein Admin erstellt oder wem er das Einladen erlaubt. Wahlweise per QR-Code zum Aushängen: Damit fragt man
  einen Zugang an, den ein Admin freigibt. Ein vorhandener Spieler kann seinen Zugang samt alter Würfe übernehmen.
- Passwörter ab 12 Zeichen; leicht zu erratende (Reihen, übliche Wörter, eigener Name oder Verein) lehnt der Server ab.
- Mit dem Haken „Angemeldet bleiben“ endet eine Anmeldung erst nach 30 Tagen ohne Nutzung, sonst nach 4 Stunden. Jeder kann seine anderen Geräte abmelden, ein Admin jeden Benutzer.
- Feuerwerk bei 180 und Frühstück bei 5, 20 und 1 und ein Trost-Lolli bei dreimal der 1 und das Madhouse bei 2 Rest, auch auf dem Bildschirm im Vereinsheim, einzeln abschaltbar unter Verwaltung, Aussehen.
- Angelegte Spieler per QR-Code einladen: Knopf „Einladen“ unter Spieler. Sie bekommen einen eigenen Zugang und behalten ihre bisherigen Würfe.
- Andere Vereine einladen: Link oder PDF mit Termin, Adresse und Route für die Navi-App (Google Maps, Apple Karten oder andere), ohne Zugang zum Dartsboard.
- Zuschauer-Link (für einen Tag oder eine Woche, vom Admin auch 30 Tage oder unbegrenzt, jederzeit abschaltbar): laufende Spiele und Turniere ohne Anmeldung ansehen. Zeigt nur Spitznamen oder Vornamen.
- Eigener, dauerhafter Link für einen Bildschirm im Vereinsheim (Admin): in den Pausen mit Vereinslogo, Uhrzeit und letzten Ergebnissen, beim Turnier mit Plan, laufenden Spielen und den nächsten Paarungen je Scheibe, lädt sich nach einem Update selbst neu.
- Statistik mit Verlaufskurve: der Gesamtschnitt als Linie, bis zu vier Spieler im Vergleich. Spieler ohne Zugang erscheinen erst mit einem Haken.
- Mehrere Spiele gleichzeitig: Läuft eins an einem Wandtablet, steht dessen Name dabei. Wirft jemand noch woanders, fragt die App vor dem Start nach.
- Wandtablet neben der Scheibe (Admin): einmal per QR-Code verbinden, kein Passwort. Spiel und Spieler antippen und loslegen, nach 5 Minuten Pause erscheinen Uhrzeit und letzte Ergebnisse. Im Turnier lässt sich jede Scheibe mit einem Wandtablet verknüpfen, es springt dann von selbst zur Paarung an seiner Scheibe. Vom Handy lässt sich ein Spiel beim Anlegen oder mittendrin an ein freies Tablet schicken. Aktualisieren und zwischen Hell und Dunkel wechseln geht dort oben rechts. Löschen und Verwalten geht dort nicht.
- Verwaltung zeigt Temperatur, Speicher und Adresse des Geräts und lädt eine Sicherung herunter. Gibt es ein Update, steht bei Admins oben neben dem Namen ein Schild.
- Ohne Verbindung geht ein offenes Spiel weiter und wird später nachgetragen.

## Bilder

Alle Namen, Vereine und Ergebnisse sind erfunden.

<img src="docs/bilder/start-handy.png" width="24%" alt="Startseite am Handy">
<img src="docs/bilder/spiel-handy.png" width="24%" alt="501 mit Zahlenfeld">
<img src="docs/bilder/auswertung-handy.png" width="24%" alt="Auswertung eines Spiels">
<img src="docs/bilder/statistik-handy.png" width="24%" alt="Statistik aller Spieler">

Cricket mit der Tafel:

![Cricket mit einer Zeile je Spieler](docs/bilder/cricket-tafel.png)

Turnier auf zwei Scheiben:

![Turnierbaum und Scheiben](docs/bilder/turnier.png)

## Rollen

| Rolle | darf |
|---|---|
| Zuschauer | laufende Spiele, Turniere, Verlauf und Statistik ansehen, sonst nichts |
| Benutzer | mitspielen, Statistik ansehen und, was per Haken erlaubt ist |
| Admin | alles, auch Zugänge, Rollen und QR-Code verwalten |

Haken beim Benutzer: Spiele anlegen, Turniere anlegen, Spieler anlegen und Spiele an Wandtablets schicken sind üblich. Dazu kommen auf Wunsch Personen einladen
(immer als Benutzer oder Zuschauer), andere Vereine einladen, den Zuschauer-Link verwalten (höchstens eine Woche) und eingetragene Würfe korrigieren. Haken vergibt nur ein Admin.

Zum Korrigieren tippt man in der Auswertung auf eine Aufnahme. Das Spiel wird neu durchgerechnet, vorher steht da, was sich ändert.

In ein laufendes Spiel oder Turnier trägt nur ein, wer es angelegt hat, jeder Admin und das Wandtablet, an dem es läuft. Alle anderen sehen zu.
Unter „Wer darf eintragen?“ gibt der Ersteller einzelne Personen oder alle Mitspieler frei, auch noch während des Spiels. Sie dürfen Würfe eintragen und bis 10 Minuten nach dem Ende korrigieren.
Spieler ändern, abbrechen und löschen sowie in einem Turnier kampflos werten darf
nur, wer das Spiel oder Turnier angelegt hat, und jeder Admin. Offene Einladungen erneuert oder zieht zurück, wer sie erstellt hat, oder ein Admin.
Wird jemand gesperrt, gelöscht oder herabgestuft, verfallen die Einladungslinks, die er erzeugt hat. Einladungen an andere Vereine bleiben, sie geben keinen Zugang.

Die Rolle legt ein Admin beim Einladen oder Freigeben fest und kann sie jederzeit ändern.

## Aufbau

| Datei | Inhalt |
|---|---|
| `server.py` | Anmeldung, Einladungen, Spieler, Speichern der Spiele |
| `static/engine.js` | alle Spielregeln; rechnet den Stand aus der Liste der Würfe |
| `static/stats.js` | Kennzahlen, nutzt dieselben Regeln |
| `static/tournament.js` | Turnierplan, rechnet Paarungen und Tabelle aus den gespielten Legs |
| `static/theme.js` | Hell, dunkel oder automatisch, und die vom Admin eingestellten Farben |
| `static/sw.js` | Hält die Programmdateien bereit, damit die installierte App auch ohne Netz startet. Neue Dateien dort eintragen |
| `static/board.js` | Dartscheibe (Eingabe und Trefferbild) |
| `static/app.js` | Oberfläche |

Gespeichert werden nur Einstellungen und Würfe. Neue Auswertungen gelten damit auch für alte Spiele.

## Installieren auf Proxmox (LXC)

In der Shell des Proxmox-Servers als root:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/spinner1975/dartsboard/main/deploy/proxmox.sh)"
```

Das Skript legt einen neuen, unprivilegierten Debian-Container an und installiert Dartsboard darin. Vorher fragt es ab:

- Container-ID, Name und Speicher
- Netzwerkbrücke, VLAN, IP-Adresse (fest oder DHCP), Gateway und DNS-Server
- Port der Webseite, auf Wunsch die öffentliche Adresse und den Reverse Proxy
- Root-Passwort des Containers

Angelegt wird erst nach einer Bestätigung. Am Ende erscheint der Link, mit dem du den ersten Admin einrichtest.
Im Heimnetz läuft die Seite über HTTP. Aus dem Internet nur über einen Reverse Proxy mit HTTPS erreichbar machen.

Aktualisieren, im Container als root:

```bash
dartsboard-admin update
```

## Installieren und aktualisieren ohne Proxmox

Debian oder Ubuntu mit systemd, auch in einem schon vorhandenen Container. Alles als root ausführen.
Zuerst die nötigen Pakete, sie fehlen auf schlanken Systemen oft (`sqlite3` nur für die Sicherung):

```bash
apt update && apt install -y curl ca-certificates python3 sqlite3
```

Dann herunterladen und installieren:

```bash
curl -fsSL https://codeload.github.com/spinner1975/dartsboard/tar.gz/refs/heads/main | tar xz -C /tmp && sh /tmp/dartsboard-main/deploy/install.sh
```

Beim ersten Mal fragt das Skript, ob die Seite im Heimnetz erreichbar sein soll. Später änderst du das mit `BIND` in `/etc/dartsboard.env`.
Öffnet sich die Seite nicht, blockiert meist eine Firewall den Port 3008.

Programm in `/opt/dartsboard`, Einstellungen in `/etc/dartsboard.env`, Daten in `/var/lib/dartsboard/dartsboard.db`.
Der erste Aufruf zeigt den Link für den ersten Admin.

    sudo dartsboard-admin update                   # neue Fassung holen, Einstellungen und Daten bleiben
    sudo dartsboard-admin admin-link               # Einladung für einen neuen Admin
    sudo dartsboard-admin reset-link BENUTZERNAME  # Link für ein neues Passwort

Vor jedem Update wird die Datenbank gesichert, die letzten fünf Kopien liegen in `/var/lib/dartsboard`.
Gibt es eine neuere Fassung, zeigt die Verwaltung das Admins an. Dafür fragt der Server bei GitHub nach, höchstens alle sechs Stunden.
Ausschalten mit `UPDATE_CHECK="nein"` in `/etc/dartsboard.env`.

Sicherung: als Admin auf der Seite unter Verwaltung, Gerät und Sicherung, oder in der Konsole mit `sudo sqlite3 /var/lib/dartsboard/dartsboard.db ".backup /root/darts.db"`.
Zurückspielen, auch auf einem anderen Gerät:

    sudo dartsboard-admin restore DATEI

Der bisherige Stand bleibt dabei neben der Datenbank liegen, und alle melden sich neu an.
Mit `RESTORE_WEB="ja"` in `/etc/dartsboard.env` geht es auch auf der Seite unter Verwaltung, Gerät. Das ist nur im Heimnetz empfohlen;
das Proxmox-Skript schaltet es ein, wenn keine öffentliche Adresse angegeben ist.

Auf einem eigenen Gerät wie einem Raspberry Pi können Admins es auf der Seite auch neu starten und herunterfahren. Einschalten:

    sudo dartsboard-admin power ja

Der Dienst selbst bekommt dafür keine Systemrechte. Ein getrennter Helfer nimmt nur diese beiden Wünsche an.

### Eigenes WLAN auf dem Raspberry Pi

**Noch nicht auf einem echten Raspberry Pi erprobt**, bisher nur mit nachgestelltem WLAN-Adapter. Beim ersten Mal am besten mit Tastatur und Bildschirm am Gerät einrichten.

Ohne WLAN vor Ort kann ein Raspberry Pi (Raspberry Pi OS ab Version 12) ein eigenes aufmachen:

    sudo dartsboard-admin wlan ja [NAME [PASSWORT]]

Es öffnet sich nur, wenn der Pi etwa eine Minute lang kein bekanntes WLAN findet, und bleibt dann bis zum nächsten Neustart.
Die Seite steht dort unter `http://10.42.0.1:3008`, einen Aushang mit QR-Codes druckt die Verwaltung unter Gerät.
Das WLAN hat kein Internet, und Gäste erreichen darüber kein Netz am Netzwerkkabel. Abschalten mit `wlan nein`.
Ohne Internet und ohne Batterie für die Uhr geht die Uhrzeit nach dem Ausschalten falsch.

## Tests

    python3 test_api.py          # Server
    node --test test_engine.js test_tournament.js   # Spielregeln und Turnierplan

## Lizenz

MIT, siehe [LICENSE](LICENSE).
