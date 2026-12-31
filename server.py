#!/usr/bin/env python3
"""Dartsboard: Darts-Punkte zählen und auswerten (nur Python-Standardbibliothek).

Start:              server.py
Admin-Link:         server.py admin-link               (Einladung für einen neuen Admin)
Passwort vergessen: server.py reset-link BENUTZERNAME

Konten (users) melden sich an, Spieler (players) werfen. Ein Konto hat genau einen eigenen Spieler,
weitere Spieler brauchen kein Konto. Ein Spiel speichert nur Einstellungen und die Liste der Ereignisse
(Würfe, Spielerwechsel). Punkte, Sieger und Statistik berechnet static/engine.js daraus immer neu.
"""
import base64
import contextlib
import functools
import gzip
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.request
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

BIND = os.environ.get("BIND", "127.0.0.1")
PORT = int(os.environ.get("PORT", "3008"))
# systemd setzt STATE_DIRECTORY, wenn die Unit StateDirectory= nutzt
DATA_DIR = os.environ.get("DATA_DIR") or os.environ.get("STATE_DIRECTORY") or "/var/lib/dartsboard"
DB = os.path.join(DATA_DIR, "dartsboard.db")
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
# Adresse für Einladungslinks, z. B. https://darts.example.org. Leer: Adresse, die der Admin gerade nutzt.
PUBLIC_URL = os.environ.get("PUBLIC_URL", "").rstrip("/")
TRUSTED_PROXIES = set(os.environ.get("TRUSTED_PROXIES", "").split())
# Dürfen Admins eine Sicherung über die Webseite zurückspielen? In der Konsole geht es immer.
RESTORE_WEB = os.environ.get("RESTORE_WEB", "").lower() == "ja"
# Dürfen Admins das Gerät neu starten und herunterfahren? Ausführen kann das nur der getrennte Helfer deploy/dartsboard-power.
POWER_WEB = os.environ.get("POWER_WEB", "").lower() == "ja"
# Darf der Server bei GitHub nachsehen, ob es eine neuere Fassung gibt? Übertragen wird nichts über Spieler oder Zugänge.
UPDATE_CHECK = os.environ.get("UPDATE_CHECK", "").lower() != "nein"
UPDATE_API = os.environ.get("UPDATE_API", "https://api.github.com/repos/spinner1975/dartsboard")
# Eigenes WLAN eines Raspberry Pi, eingerichtet mit: dartsboard-admin wlan ja
WLAN = {"name": os.environ.get("WLAN_NAME", ""), "password": os.environ.get("WLAN_PASSWORD", ""), "address": f"http://10.42.0.1:{PORT}"}
RUN_DIR = os.environ.get("RUNTIME_DIRECTORY", "")  # setzt systemd, liegt im Arbeitsspeicher und ist nach dem Start leer

# So lange gilt eine Anmeldung ohne Nutzung: mit und ohne den Haken „Angemeldet bleiben“
STAY = 30 * 86400
SHORT = 4 * 3600
TABLET_STAY = 3650 * 86400  # ein Wandtablet bleibt verbunden, bis es ein Admin abmeldet
STILL_PLAYING = 1800  # so lange nach dem letzten Eintrag gilt ein offenes Spiel noch als laufend
TABLET_FIX = 600  # so lange lässt sich dort ein beendetes Spiel korrigieren
INVITE_DAYS = 7
RESET_DAYS = 2
REQUEST_DAYS = 30  # so lange bleibt eine unbearbeitete Anfrage gespeichert
MAX_REQUESTS = 50
COOKIE = "dartsboard"
MAX_BODY = 262144
MAX_RESTORE = 64 * 1024 * 1024  # größte Sicherung, die sich über die Webseite zurückspielen lässt
MAX_EVENTS = 6000
MAX_BOARDS = 8  # Scheiben je Turnier
MODES = ("x01", "cricket", "shanghai", "clock", "fox")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  password TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  created INTEGER NOT NULL, inviter INTEGER NOT NULL DEFAULT 0, last_login INTEGER);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL, idle INTEGER NOT NULL DEFAULT 2592000);
-- AUTOINCREMENT: Die Nummer eines gelöschten Spielers darf nie neu vergeben werden, sonst erbt der neue dessen Würfe.
CREATE TABLE IF NOT EXISTS players(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invites(
  id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  player_id INTEGER REFERENCES players(id) ON DELETE CASCADE, expires INTEGER NOT NULL,
  inviter INTEGER NOT NULL DEFAULT 0, created_by INTEGER);
CREATE TABLE IF NOT EXISTS tournaments(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL, mode TEXT NOT NULL, config TEXT NOT NULL,
  legs INTEGER NOT NULL, third INTEGER NOT NULL, doubles INTEGER NOT NULL DEFAULT 0, boards INTEGER NOT NULL DEFAULT 1, players TEXT NOT NULL, walkovers TEXT NOT NULL DEFAULT '{}',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS games(
  id INTEGER PRIMARY KEY AUTOINCREMENT, mode TEXT NOT NULL, config TEXT NOT NULL, events TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'open', result TEXT NOT NULL DEFAULT '{}', rev INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL,
  tournament INTEGER REFERENCES tournaments(id) ON DELETE SET NULL, match TEXT, board INTEGER);
CREATE TABLE IF NOT EXISTS requests(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  password TEXT NOT NULL, created INTEGER NOT NULL);
-- Je Spieler höchstens ein Profilbild (photo) und ein Vereinslogo (logo)
CREATE TABLE IF NOT EXISTS pictures(
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  version TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(player_id, kind));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Einladungen an andere Vereine. Der Schlüssel zeigt nur Termin und Adresse, er gibt keinen Zugang und steht deshalb im Klartext.
CREATE TABLE IF NOT EXISTS visits(
  id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, club TEXT NOT NULL, occasion TEXT NOT NULL, day TEXT NOT NULL, clock TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '', created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS games_status ON games(status, started);
"""


class ApiError(Exception):
    def __init__(self, status, message, **extra):
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra


@contextlib.contextmanager
def database(write=False):
    con = sqlite3.connect(DB, timeout=10, isolation_level=None)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA foreign_keys=ON")
        # Schreibsperre vor dem Lesen: Sonst könnten zwei Geräte gleichzeitig denselben Spielstand überschreiben.
        con.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield con
        con.execute("COMMIT")
    except BaseException:
        if con.in_transaction:
            con.execute("ROLLBACK")
        raise
    finally:
        con.close()


def init_db(path=DB):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    con = sqlite3.connect(path)
    con.execute("PRAGMA trusted_schema=OFF")
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript(SCHEMA)
    for table in ("users", "invites"):  # Datenbanken aus der Zeit vor den Rollen
        if "inviter" not in [c[1] for c in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN inviter INTEGER NOT NULL DEFAULT 0")
    if "created_by" not in [c[1] for c in con.execute("PRAGMA table_info(invites)")]:
        con.execute("ALTER TABLE invites ADD COLUMN created_by INTEGER")
    if "match" not in [c[1] for c in con.execute("PRAGMA table_info(games)")]:  # aus der Zeit vor den Turnieren
        con.execute("ALTER TABLE games ADD COLUMN tournament INTEGER REFERENCES tournaments(id) ON DELETE SET NULL")
        con.execute("ALTER TABLE games ADD COLUMN match TEXT")
    if "doubles" not in [c[1] for c in con.execute("PRAGMA table_info(tournaments)")]:  # aus der Zeit vor dem Doppel
        con.execute("ALTER TABLE tournaments ADD COLUMN doubles INTEGER NOT NULL DEFAULT 0")
    if "boards" not in [c[1] for c in con.execute("PRAGMA table_info(tournaments)")]:  # aus der Zeit mit nur einer Scheibe
        con.execute("ALTER TABLE tournaments ADD COLUMN boards INTEGER NOT NULL DEFAULT 1")
    if "board" not in [c[1] for c in con.execute("PRAGMA table_info(games)")]:
        con.execute("ALTER TABLE games ADD COLUMN board INTEGER")
    for table in ("players", "invites", "requests"):  # aus der Zeit mit nur einem Namensfeld
        if "last" not in [c[1] for c in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN last TEXT NOT NULL DEFAULT ''")
            con.execute(f"ALTER TABLE {table} ADD COLUMN club TEXT NOT NULL DEFAULT ''")
            if table == "players":  # "Anna Beispiel" aufteilen; angezeigt wird weiter derselbe Name
                for player, name in con.execute("SELECT id, name FROM players").fetchall():
                    if len(name.split(" ")) == 2:
                        con.execute("UPDATE players SET last = ? WHERE id = ?", (name.split(" ")[1], player))
    for table in ("players", "invites", "requests"):
        if "nick" not in [c[1] for c in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN nick TEXT NOT NULL DEFAULT ''")
    for table in ("players", "requests"):  # eigener Verein: zeigt das Vereinslogo der Seite
        if "home" not in [c[1] for c in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN home INTEGER NOT NULL DEFAULT 0")
    if "last_login" not in [c[1] for c in con.execute("PRAGMA table_info(users)")]:  # aus den noch gültigen Anmeldungen ableiten
        con.execute("ALTER TABLE users ADD COLUMN last_login INTEGER")
        con.execute("UPDATE users SET last_login = (SELECT max(expires) - ? FROM sessions WHERE user_id = users.id)", (90 * 86400,))
    if "tablets" not in [c[1] for c in con.execute("PRAGMA table_info(tournaments)")]:  # Wandtablet je Scheibe, Liste aus Zugangsnummern und null
        con.execute("ALTER TABLE tournaments ADD COLUMN tablets TEXT NOT NULL DEFAULT '[]'")
    if "board" not in [c[1] for c in con.execute("PRAGMA table_info(users)")]:  # Scheibe, an der ein Wandtablet hängt
        con.execute("ALTER TABLE users ADD COLUMN board INTEGER")
    for table in ("users", "invites"):  # Funktionen per Haken, NULL = wie in der Rolle vorgesehen
        if "rights" not in [c[1] for c in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN rights TEXT")
    for table in ("games", "tournaments"):  # wer außer dem Ersteller eintragen darf: Liste aus Zugangsnummern oder "players"
        if "writers" not in [c[1] for c in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN writers TEXT NOT NULL DEFAULT '[]'")
    if "tablet" not in [c[1] for c in con.execute("PRAGMA table_info(games)")]:  # Wandtablet, an das ein Spiel geschickt wurde
        con.execute("ALTER TABLE games ADD COLUMN tablet INTEGER")
    if "idle" not in [c[1] for c in con.execute("PRAGMA table_info(sessions)")]:  # vorher galt jede Anmeldung fest 90 Tage
        con.execute(f"ALTER TABLE sessions ADD COLUMN idle INTEGER NOT NULL DEFAULT {STAY}")
        con.execute("UPDATE sessions SET expires = min(expires, ?)", (int(time.time()) + STAY,))
    con.execute("CREATE INDEX IF NOT EXISTS games_tournament ON games(tournament)")
    con.commit()
    con.close()


# ---------- Passwörter, Tokens, Anmeldeversuche ----------

_scrypt_slots = threading.BoundedSemaphore(2)


def _scrypt(password, salt):
    with _scrypt_slots:
        return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=5, dklen=32)


def hash_password(password):
    salt = secrets.token_bytes(16)
    return salt.hex() + "$" + _scrypt(password, salt).hex()


def check_password(password, stored):
    salt, digest = stored.split("$")
    return hmac.compare_digest(_scrypt(password, bytes.fromhex(salt)), bytes.fromhex(digest))


DUMMY_HASH = "00" * 16 + "$" + "00" * 32


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


class Attempts:
    """Zählt Fehlversuche je Schlüssel in einem Zeitfenster."""
    WINDOW = 15 * 60

    def __init__(self):
        self.lock, self.data = threading.Lock(), {}

    def hit(self, key, limit):
        """Versuch vormerken; False, wenn das Limit erreicht ist."""
        now = time.time()
        with self.lock:
            if len(self.data) > 5000:
                self.data = {k: v for k, v in self.data.items() if v[-1] > now - self.WINDOW}
            recent = [t for t in self.data.get(key, []) if t > now - self.WINDOW]
            if len(recent) >= limit:
                return False
            self.data[key] = recent + [now]
            return True

    def clear_user(self, username):
        """Alle Zähler eines Benutzernamens, egal von welcher Adresse."""
        with self.lock:
            for key in [k for k in self.data if k[:2] == ("user", username)]:
                del self.data[key]


attempts = Attempts()


def audit(r, action, **details):
    """Sicherheitsrelevantes Ereignis protokollieren (sichtbar mit journalctl -u dartsboard)."""
    # Steuerzeichen und Zeilenumbrüche raus, sonst lassen sich Protokollzeilen fälschen
    clean = lambda value: "".join(c if c.isprintable() else " " for c in str(value))
    who = clean(r.user["username"]) if r.user else "-"
    extra = "".join(f" {key}={clean(value)}" for key, value in details.items())
    print(f"AUDIT ip={r.client_ip()} user={who} {action}{extra}", file=sys.stderr, flush=True)


# ---------- Eingaben prüfen ----------

def text(data, key, label, limit, required=True):
    value = data.get(key, "")
    if not isinstance(value, str):
        raise ApiError(400, f"{label} ist ungültig.")
    value = value.strip()
    if required and not value:
        raise ApiError(400, f"Bitte {label} angeben.")
    if len(value) > limit:
        raise ApiError(400, f"{label} darf höchstens {limit} Zeichen lang sein.")
    return value


MIN_PASSWORD = 12
# Wörter, die in schlechten Passwörtern den Hauptteil bilden. In langen Passwörtern mit mehr Inhalt sind sie erlaubt.
WEAK_WORDS = """passwort password kennwort geheim secret hallo hello willkommen welcome admin administrator login anmelden test
    dartsboard dartboard dartscheibe darts dart bullseye triple oneeighty schatz liebe ichliebedich iloveyou letmein
    sommer winter frühling fruehling herbst weihnachten montag dienstag mittwoch donnerstag freitag samstag sonntag
    januar februar märz maerz april juni juli august september oktober november dezember
    fussball fußball football master monkey dragon sunshine princess superman batman computer internet deutschland""".split()
KEY_ROWS = ("01234567890", "abcdefghijklmnopqrstuvwxyz", "qwertzuiopü", "asdfghjklöä", "yxcvbnm", "qwertyuiop", "zxcvbnm")
NEIGHBOURS = {pair for row in KEY_ROWS for a, b in zip(row, row[1:]) for pair in (a + b, b + a)}
LOOKALIKES = str.maketrans("013457@$!", "oieastasi")


def easy_to_guess(password, personal=()):
    """Reihen, Wiederholungen und bekannte Wörter oder eigene Angaben, denen kaum etwas hinzugefügt wurde."""
    plain = "".join(c.lower()[0] for c in password)  # Länge bleibt gleich, damit die Stellen zueinander passen
    steps = sum(a + b in NEIGHBOURS or a == b for a, b in zip(plain, plain[1:]))
    if len(set(plain)) < 5 or steps >= 0.7 * (len(plain) - 1):
        return True
    if any(plain == (plain[:n] * len(plain))[:len(plain)] for n in range(1, 7)):
        return True
    own = [part for value in personal if isinstance(value, str) for part in re.split(r"[\W_\d]+", value.lower()) if len(part) >= 3]
    covered = set()
    for variant in (plain, plain.translate(LOOKALIKES)):
        for word in WEAK_WORDS + own:
            for hit in re.finditer(re.escape(word), variant):
                covered.update(range(*hit.span()))
    rest = [c for i, c in enumerate(plain) if i not in covered]
    return bool(covered) and sum(c.isalpha() for c in rest) < 4 and len(rest) < 8


def new_password(data, *personal):
    """Neues Passwort prüfen; personal: Name, Benutzername und Verein, die nicht den Hauptteil bilden dürfen."""
    value = data.get("password")
    if not isinstance(value, str) or len(value) < MIN_PASSWORD:
        raise ApiError(400, f"Das Passwort braucht mindestens {MIN_PASSWORD} Zeichen.")
    if len(value) > 200:
        raise ApiError(400, "Das Passwort darf höchstens 200 Zeichen lang sein.")
    if easy_to_guess(value, personal):
        raise ApiError(400, "Dieses Passwort ist leicht zu erraten. Gut sind mehrere zufällige Wörter hintereinander.")
    return value


def outdated(password, personal):
    """Stammt aus der Zeit vor den heutigen Regeln. Geht nur beim Anmelden, gespeichert ist das Passwort nicht."""
    return len(password) < MIN_PASSWORD or easy_to_guess(password, personal)


def own_words(data):
    return [data.get(key) for key in ("name", "last", "nick", "club", "username")]


def new_username(data):
    username = text(data, "username", "Benutzername", 40)
    if not re.fullmatch(r"[A-Za-z0-9ÄÖÜäöüß._-]{3,40}", username):
        raise ApiError(400, "Benutzername: mindestens 3 Zeichen, nur Buchstaben, Ziffern, Punkt, _ und -.")
    return username.lower()  # SQLite vergleicht Umlaute sonst nach Groß-/Kleinschreibung


def not_the_password(username, password):
    # Passwortmanager füllen gelegentlich das falsche Feld
    if username == password.lower():
        raise ApiError(400, "Im Feld Benutzername steht das Passwort. Bitte einen anderen Benutzernamen eintragen.")


def ensure_username_free(con, username, own_id=0):
    if con.execute("SELECT 1 FROM users WHERE username = ? AND id <> ?", (username, own_id)).fetchone():
        raise ApiError(409, "Dieser Benutzername ist schon vergeben. Bitte einen anderen wählen.")


def person(data):
    """Angaben zum Spieler aus der Anfrage: (ganzer Name, Nachname, Verein, Spitzname, eigener Verein). Pflicht ist nur der Vorname.
    "name" in der Datenbank ist immer der ganze Name, wie er überall angezeigt wird."""
    first, last, club, nick = (re.sub(r"\s+", " ", text(data, *field)) for field in (
        ("name", "Vorname", 30), ("last", "Nachname", 30, False), ("club", "Verein", 40, False), ("nick", "Spitzname", 20, False)))
    return f"{first} {last}".strip(), last, club, nick, int(data.get("home") in (True, "on"))  # "on" schickt der Haken im Formular


def first_name(row):
    return row["name"][:-len(row["last"]) - 1] if row["last"] else row["name"]


def ensure_player_name_free(con, name, own_id=0, nick=""):
    """Name und Spitzname dürfen niemand anderem gehören, sonst sind zwei Spieler im Spiel nicht zu unterscheiden."""
    # In Python vergleichen: SQLite unterscheidet bei Umlauten zwischen Groß und Klein.
    wanted = [value for value in (name, nick) if value]
    for row in con.execute("SELECT id, name, nick FROM players"):
        taken = {row["name"].casefold(), row["nick"].casefold()}
        for value in wanted:
            if row["id"] != own_id and value.casefold() in taken:
                raise ApiError(409, f"Einen Spieler namens {value} gibt es schon. Bitte einen anderen Namen wählen.")


# ---------- Einladungen und Konten ----------

def create_invite(con, name, role="user", user_id=None, player_id=None, creator=None, last="", club="", nick="", rights=None):
    token = secrets.token_urlsafe(32)
    days = RESET_DAYS if user_id else INVITE_DAYS
    con.execute("DELETE FROM invites WHERE expires < ?", (time.time(),))
    if user_id:
        con.execute("DELETE FROM invites WHERE user_id = ?", (user_id,))
    con.execute("INSERT INTO invites(token, name, admin, inviter, user_id, player_id, expires, created_by, last, club, nick, rights) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (token_hash(token), name, *ROLES[role], user_id, player_id, int(time.time()) + days * 86400, creator, last, club, nick, rights))
    # Im #-Teil der Adresse landet das Token nicht in Server- oder Proxy-Protokollen.
    return {"path": f"/#einladung={token}", "base": PUBLIC_URL, "days": days, "name": name}


def find_invite(con, data, tablet=False):
    token = data.get("token")
    row = isinstance(token, str) and con.execute(
        "SELECT i.*, u.username, u.inviter AS kind FROM invites i LEFT JOIN users u ON u.id = i.user_id "
        "WHERE i.token = ? AND i.expires > ?", (token_hash(token), time.time())).fetchone()
    if not row or (row["kind"] == TABLET[1]) != tablet:  # mit dem Link fürs Tablet setzt niemand ein Passwort
        raise ApiError(404, "Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte beim Admin einen neuen anfordern.")
    return row


# Rolle -> (admin, inviter), aufsteigend nach Rechten. Zuschauer sehen nur zu, Benutzer spielen und werten aus,
# "inviter" laden zusätzlich ein, "host" verwalten auch den Zuschauer-Link, Admins dürfen alles.
ROLES = {"viewer": (0, -1), "user": (0, 0), "inviter": (0, 1), "host": (0, 2), "admin": (1, 0)}
# Funktionen, die ein Admin einzeln per Haken vergibt, und was jemand ohne den Haken liest
RIGHTS = {
    "games": "Spiele anlegen darfst du nicht.",
    "tournaments": "Turniere anlegen darfst du nicht.",
    "players": "Spieler anlegen darfst du nicht.",
    "tablet": "Spiele an ein Wandtablet schicken darfst du nicht.",
    "invite": "Du darfst noch niemanden einladen.",
    "visits": "Andere Vereine einladen darfst du nicht.",
    "watch": "Den Zuschauer-Link darfst du nicht verwalten.",
    "correct": "Eingetragene Würfe korrigieren darfst du nicht.",
}
MANAGE = ("invite", "visits", "watch")  # öffnen die Verwaltung
# Vorlage je Rolle. Sie gilt, solange für einen Zugang keine eigenen Haken gespeichert sind.
ROLE_RIGHTS = {"viewer": (), "user": ("games", "tournaments", "players", "tablet"), "tablet": ("games", "players"), "admin": tuple(RIGHTS)}
ROLE_RIGHTS["inviter"] = (*ROLE_RIGHTS["user"], "invite", "visits")
ROLE_RIGHTS["host"] = (*ROLE_RIGHTS["inviter"], "watch")
# Das Wandtablet steht nicht in der Liste: Niemand bekommt diese Rolle und kein Tablet eine andere.
TABLET = (0, -2)


def role_of(row):
    return "admin" if row["admin"] else {-2: "tablet", -1: "viewer", 0: "user", 1: "inviter", 2: "host"}[row["inviter"]]


def may_edit(user, owner):
    """Eigenes ändern und löschen, der Admin alles, Zuschauer und Wandtablet nichts."""
    return bool(user["admin"]) or role_of(user) not in ("viewer", "tablet") and owner == user["id"]


def rights_of(row):
    role = role_of(row)
    if role in ("viewer", "tablet", "admin") or row["rights"] is None:
        return list(ROLE_RIGHTS[role])
    stored = json.loads(row["rights"])
    return [x for x in RIGHTS if x in stored]


def wanted_rights(r, role):
    """Haken aus der Anfrage als gespeicherter Text, None = wie in der Rolle vorgesehen."""
    wanted = r.data.get("rights")
    if wanted is None:
        return None
    if not r.user["admin"]:
        raise ApiError(403, "Funktionen vergibt nur ein Admin.")
    if not isinstance(wanted, list) or any(not isinstance(x, str) or x not in RIGHTS for x in wanted):
        raise ApiError(400, "Diese Funktion gibt es nicht.")
    if role in ("viewer", "admin"):
        return None  # Zuschauer dürfen nie etwas davon, Admins immer alles
    return json.dumps([x for x in RIGHTS if x in wanted])


def wanted_role(r):
    """Rolle aus der Anfrage. Rollen mit mehr Rechten als Benutzer vergibt nur ein Admin."""
    role = r.data.get("role", "user")
    if not isinstance(role, str) or role not in ROLES:
        raise ApiError(400, "Diese Rolle gibt es nicht.")
    if role not in ("viewer", "user") and not r.user["admin"]:
        raise ApiError(403, "Diese Rolle kann nur ein Admin vergeben.")
    return role


def may_invite(user):
    return "invite" in rights_of(user)


def may_watch_link(user):
    return "watch" in rights_of(user)


# ---------- Farben und App-Symbol ----------

# Farben der Seite. Zwischentöne und die Schriftfarbe auf farbigen Flächen berechnet static/theme.js.
COLORS = {
    "farbe": ("Hauptfarbe", "#0b5d45"),
    "farbe_rot": ("Dartscheibe Rot", "#f23c14"),
    "farbe_gruen": ("Dartscheibe Grün", "#17d32b"),
    "hell_hintergrund": ("Hintergrund hell", "#eef2f4"),
    "hell_text": ("Schrift hell", "#14222b"),
    "dunkel_hintergrund": ("Hintergrund dunkel", "#13212a"),
    "dunkel_text": ("Schrift dunkel", "#edf3f5"),
}
MAX_ICON = 190_000  # Bytes
MAX_SIDE = 512  # Pixel; winzige Dateien können sonst riesige Bilder enthalten und fremde Geräte lahmlegen


def load_setting(con, key, default):
    row = con.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return json.loads(row["value"]) if row else default


def save_setting(con, key, value):
    con.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", (key, json.dumps(value)))


def load_colors(con):
    return {**{key: color for key, (_, color) in COLORS.items()}, **load_setting(con, "farben", {})}


EFFECTS = ("feuerwerk", "fruehstueck", "lolli", "madhouse")  # Animationen im Spiel, ab Werk an


def load_effects(con):
    return {**dict.fromkeys(EFFECTS, True), **load_setting(con, "animationen", {})}


def valid_effects(value, older=False):
    """older: Ältere Sicherungen kennen noch nicht alle Animationen."""
    return isinstance(value, dict) and (set(value) <= set(EFFECTS) if older else set(value) == set(EFFECTS)) and all(isinstance(on, bool) for on in value.values())


def api_effects_save(r):
    if not valid_effects(r.data):
        raise ApiError(400, "Diese Einstellung ist ungültig.")
    with database(write=True) as con:
        save_setting(con, "animationen", r.data)
    audit(r, "animationen_geaendert")
    return {"effects": r.data}


def luminance(color):
    """Relative Helligkeit einer Farbe "#rrggbb" (WCAG)."""
    channels = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    r, g, b = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    dark, light = sorted((luminance(a), luminance(b)))
    return (light + 0.05) / (dark + 0.05)


def api_colors_save(r):
    colors = {}
    for key, (label, _) in COLORS.items():
        value = r.data.get(key)
        if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise ApiError(400, f"{label}: bitte eine Farbe wie #0b5d45 angeben.")
        colors[key] = value.lower()
    for mode in ("hell", "dunkel"):
        if contrast(colors[mode + "_text"], colors[mode + "_hintergrund"]) < 4.5:
            raise ApiError(400, f"Schrift und Hintergrund sind sich in der Darstellung {mode.capitalize()} zu ähnlich, der Text wäre schlecht lesbar.")
    with database(write=True) as con:
        save_setting(con, "farben", colors)
        result = {"colors": colors, "icon": missing_icon(con)}
    audit(r, "farben_geaendert")
    return result


def icon_version(colors):
    return hashlib.sha256("|".join(colors[key] for key in ("farbe", "farbe_rot", "farbe_gruen")).encode()).hexdigest()[:16]


def missing_icon(con):
    """Das App-Symbol muss ein PNG sein. Der Browser eines Admins zeichnet es, wenn hier eine Kennung kommt."""
    version = icon_version(load_colors(con))
    standard = icon_version({key: color for key, (_, color) in COLORS.items()})
    return None if version in (standard, load_setting(con, "app_symbol", {}).get("version")) else version


def png_from(r, label):
    """Bild aus der Anfrage. Nur PNG: Der Browser rechnet jedes Bild vorher um, damit fallen auch Aufnahmeort und Kameradaten weg."""
    try:
        data = base64.b64decode(r.data.get("data") or "", validate=True)
    except (TypeError, ValueError):
        raise ApiError(400, f"{label} ist ungültig.") from None
    sides = [int.from_bytes(data[i:i + 4], "big") for i in (16, 20)]
    if (len(data) > MAX_ICON or len(data) < 45 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR"
            or not all(0 < side <= MAX_SIDE for side in sides)):
        raise ApiError(400, f"{label} ist ungültig.")
    return data


def api_icon_save(r):
    data = png_from(r, "Das App-Symbol")
    with database(write=True) as con:
        version = r.data.get("version")
        if version != icon_version(load_colors(con)):
            raise ApiError(409, "Die Farben wurden inzwischen geändert.")
        save_setting(con, "app_symbol", {"version": version, "data": base64.b64encode(data).decode()})
    return {}


# ---------- Vereinslogo der Seite ----------

class Download:
    """Antwort, die statt JSON eine Datei liefert."""
    def __init__(self, data):
        self.data = data


class Picture:
    """Antwort, die statt JSON ein Bild liefert. Die Adresse enthält die Version, der Browser darf es also behalten."""
    def __init__(self, data):
        self.data = data


def picture_version(data):
    return hashlib.sha256(data).hexdigest()[:16]


def club_version(con):
    return load_setting(con, "vereinslogo", {}).get("version")


def api_club_logo(r):
    """Auch ohne Anmeldung, denn das Logo steht auf der Anmeldeseite."""
    with database() as con:
        stored = load_setting(con, "vereinslogo", None)
    if not stored:
        raise ApiError(404, "Es gibt kein Vereinslogo.")
    return Picture(base64.b64decode(stored["data"]))


def api_club_logo_save(r):
    data = png_from(r, "Das Vereinslogo")
    with database(write=True) as con:
        save_setting(con, "vereinslogo", {"version": picture_version(data), "data": base64.b64encode(data).decode()})
    audit(r, "vereinslogo_gespeichert")
    return {"club": picture_version(data)}


def api_club_logo_delete(r):
    with database(write=True) as con:
        con.execute("DELETE FROM settings WHERE key = 'vereinslogo'")
    audit(r, "vereinslogo_geloescht")
    return {"club": None}


def in_colors(path, body):
    """Startseite, Symbole und App-Beschreibung in den eingestellten Farben ausliefern."""
    with database() as con:
        colors, stored = load_colors(con), load_setting(con, "app_symbol", {})
    if path == "/":  # Android färbt seine Leisten damit, noch bevor theme.js läuft
        return body.replace(f'name="theme-color" content="{COLORS["farbe"][1]}"'.encode(), f'name="theme-color" content="{colors["farbe"]}"'.encode())
    version = icon_version(colors)
    own = stored.get("version") == version
    if path == "/icon.svg":
        swap = {COLORS[key][1]: colors[key] for key in ("farbe", "farbe_rot", "farbe_gruen")}
        return re.sub("|".join(swap), lambda m: swap[m[0]], body.decode()).encode()
    if path == "/app-icon.png":
        return base64.b64decode(stored["data"]) if own else body
    manifest = json.loads(body)
    manifest.update(theme_color=colors["farbe"], background_color=colors["hell_hintergrund"])
    for icon in manifest["icons"]:  # neue Adresse, damit das Handy das neue Symbol holt
        icon["src"] += f"?v={version if own or icon['src'].endswith('.svg') else 'standard'}"
    return json.dumps(manifest, ensure_ascii=False).encode()


def api_state(r):
    with database() as con:
        colors, club = load_colors(con), club_version(con)
        icon = missing_icon(con) if r.user and r.user["admin"] else None
    if not r.user:
        return {"user": None, "colors": colors, "club": club}
    u = r.user
    with database() as con:
        own = con.execute("SELECT id FROM players WHERE user_id = ?", (u["id"],)).fetchone()
        extra = {"app": f"{program_version()}-{club}"} if role_of(u) == "tablet" else {}
        return {**extra, "user": {"id": u["id"], "name": u["name"], "username": u["username"], "admin": bool(u["admin"]),
                         "inviter": may_invite(u), "host": may_watch_link(u), "rights": rights_of(u), "viewer": role_of(u) == "viewer", "tablet": role_of(u) == "tablet", "player": own["id"] if own else None}, "players": list_players(con, u),
                "requests": len(open_requests(con)) if may_invite(u) else 0, "colors": colors, "icon": icon, "club": club}


def api_login(r):
    username = text(r.data, "username", "Benutzername", 40)
    password = r.data.get("password")
    if not isinstance(password, str) or not password or len(password) > 200:
        raise ApiError(400, "Bitte Passwort angeben.")
    # Eng je Konto und Adresse, damit ein Fremder niemanden aussperrt; weit je Konto gegen verteiltes Raten.
    ip, name = r.client_ip(), username.lower()
    if not (attempts.hit(("ip", ip), 30) and attempts.hit(("user", name, ip), 10) and attempts.hit(("user", name), 100)):
        audit(r, "login_gesperrt", ziel=username)
        raise ApiError(429, "Zu viele Anmeldeversuche. Bitte in 15 Minuten noch einmal probieren.")
    with database() as con:
        user = con.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        waiting = None if user else con.execute("SELECT * FROM requests WHERE username = ?", (username,)).fetchone()
    ok = check_password(password, (user or waiting)["password"] if user or waiting else DUMMY_HASH)
    if ok and waiting:  # nur mit richtigem Passwort, sonst wäre die Anfrage für andere erkennbar
        raise ApiError(403, "Deine Anfrage ist noch nicht freigegeben. Bitte später noch einmal probieren.")
    if not (ok and user and user["active"]):
        audit(r, "login_fehlgeschlagen", ziel=username)
        raise ApiError(401, "Benutzername oder Passwort stimmt nicht.")
    attempts.clear_user(name)
    with database(write=True) as con:
        r.start_session(con, user["id"])
        own = con.execute("SELECT name, club, nick FROM players WHERE user_id = ?", (user["id"],)).fetchone()
    audit(r, "login_erfolgreich", ziel=username)
    return {"renew": outdated(password, [user["username"], user["name"], *(own or ())])}


def api_logout(r):
    with database(write=True) as con:
        con.execute("DELETE FROM sessions WHERE token = ?", (r.session,))
    r.set_cookie("", 0)
    return {}


def api_logout_others(r):
    """Alle eigenen Anmeldungen außer dieser beenden."""
    with database(write=True) as con:
        count = con.execute("DELETE FROM sessions WHERE user_id = ? AND token <> ? AND expires > ?", (r.user["id"], r.session, time.time())).rowcount
    audit(r, "andere_geraete_abgemeldet", anzahl=count)
    return {"count": count}


def confirm_password(r, wrong):
    """Eigenes Passwort noch einmal verlangen, damit ein offen liegendes Gerät dafür nicht genügt."""
    current = r.data.get("current")
    if not attempts.hit(("pw", r.user["id"]), 10):
        audit(r, "konto_gesperrt")
        raise ApiError(429, "Zu viele Versuche. Bitte in 15 Minuten noch einmal probieren.")
    if not isinstance(current, str) or len(current) > 200 or not check_password(current, r.user["password"]):
        audit(r, "konto_falsches_passwort")
        raise ApiError(400, wrong)
    return current


def api_account(r):
    """Eigenen Namen, Benutzernamen und (wenn ausgefüllt) das Passwort ändern."""
    name, last, club, nick, home = person(r.data)
    username = new_username(r.data)
    current = confirm_password(r, "Das bisherige Passwort stimmt nicht.")
    password = new_password(r.data, *own_words(r.data)) if r.data.get("password") else None
    not_the_password(username, password or current)
    hashed = hash_password(password) if password else None
    with database(write=True) as con:
        ensure_username_free(con, username, r.user["id"])
        con.execute("UPDATE users SET name = ?, username = ? WHERE id = ?", (name, username, r.user["id"]))
        own = con.execute("SELECT id FROM players WHERE user_id = ?", (r.user["id"],)).fetchone()
        if own:
            ensure_player_name_free(con, name, own["id"], nick)
            con.execute("UPDATE players SET name = ?, last = ?, club = ?, nick = ?, home = ? WHERE id = ?", (name, last, club, nick, home, own["id"]))
        if hashed:
            con.execute("UPDATE users SET password = ? WHERE id = ?", (hashed, r.user["id"]))
            con.execute("DELETE FROM sessions WHERE user_id = ? AND token <> ?", (r.user["id"], r.session))
    audit(r, "konto_geaendert", neuer_benutzername=username, passwort_geaendert=bool(hashed))
    return {}


def api_invite_check(r):
    with database() as con:
        row = find_invite(con, r.data)
        own = con.execute("SELECT home FROM players WHERE id = ?", (row["player_id"],)).fetchone()
        return {"name": first_name(row), "last": row["last"], "club": row["club"], "nick": row["nick"], "home": bool(own and own["home"]), "username": row["username"], "reset": bool(row["user_id"]),
                "viewer": role_of(row) == "viewer" and not row["player_id"]}


def api_invite_accept(r):
    with database() as con:
        row = find_invite(con, r.data)  # erst prüfen, dann das teure Hashen
        personal = own_words(r.data)
        if row["user_id"]:
            own = con.execute("SELECT name, club, nick FROM players WHERE user_id = ?", (row["user_id"],)).fetchone()
            personal = [row["username"], *(own or ())]
    hashed = hash_password(new_password(r.data, *personal))
    with database(write=True) as con:
        row = find_invite(con, r.data)
        if row["user_id"]:
            user_id = row["user_id"]
            con.execute("UPDATE users SET password = ? WHERE id = ?", (hashed, user_id))
            con.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            attempts.clear_user(row["username"].lower())
            audit(r, "passwort_per_link_gesetzt", ziel=row["username"])
        else:
            name, last, club, nick, home = person(r.data)
            username = new_username(r.data)
            not_the_password(username, r.data["password"])
            ensure_username_free(con, username)
            linked = row["player_id"] and con.execute(
                "SELECT id FROM players WHERE id = ? AND user_id IS NULL", (row["player_id"],)).fetchone()
            watcher = role_of(row) == "viewer" and not linked  # schaut nur zu und ist deshalb kein Spieler
            if not watcher:
                ensure_player_name_free(con, name, linked["id"] if linked else 0, nick)
            user_id = con.execute("INSERT INTO users(username, name, password, admin, inviter, rights, created) VALUES(?,?,?,?,?,?,?)",
                                  (username, name, hashed, *ROLES[role_of(row)], row["rights"], int(time.time()))).lastrowid
            if linked:  # bisherige Würfe gehören jetzt zu diesem Konto
                con.execute("UPDATE players SET user_id = ?, name = ?, last = ?, club = ?, nick = ?, home = ? WHERE id = ?", (user_id, name, last, club, nick, home, linked["id"]))
            elif not watcher:
                con.execute("INSERT INTO players(name, last, club, nick, home, user_id, created_by, created) VALUES(?,?,?,?,?,?,?,?)",
                            (name, last, club, nick, home, user_id, user_id, int(time.time())))
            audit(r, "konto_per_einladung_erstellt", ziel=username, rolle=role_of(row))
        con.execute("DELETE FROM invites WHERE id = ?", (row["id"],))
        active = con.execute("SELECT active FROM users WHERE id = ?", (user_id,)).fetchone()["active"]
        if active:
            r.start_session(con, user_id)
    return {}


# ---------- Zugang per QR-Code anfragen, der Admin gibt frei ----------

def request_key(con):
    """Schlüssel im QR-Code oder None, wenn Anfragen abgeschaltet sind. Liegt im Klartext vor,
    damit der Admin den Code erneut drucken kann. Er erlaubt nur eine Anfrage, keinen Zugang."""
    row = con.execute("SELECT value FROM settings WHERE key = 'anfrage_schluessel'").fetchone()
    return row and row["value"]


def check_request_key(con, data):
    key, given = request_key(con), data.get("token")
    if not key or not isinstance(given, str) or not hmac.compare_digest(key.encode(), given.encode()):
        raise ApiError(404, "Dieser QR-Code gilt nicht mehr. Bitte beim Admin nachfragen.")


def open_requests(con):
    return con.execute("SELECT id, name, created FROM requests WHERE created > ? ORDER BY created",
                       (time.time() - REQUEST_DAYS * 86400,)).fetchall()


def api_request_check(r):
    with database() as con:
        check_request_key(con, r.data)
    return {}


def api_request(r):
    with database() as con:
        check_request_key(con, r.data)  # erst prüfen, dann das teure Hashen
    (name, last, club, nick, home), username, password = person(r.data), new_username(r.data), new_password(r.data, *own_words(r.data))
    not_the_password(username, password)
    if not attempts.hit(("anfrage", r.client_ip()), 10):
        raise ApiError(429, "Zu viele Anfragen. Bitte in 15 Minuten noch einmal probieren.")
    hashed = hash_password(password)
    with database(write=True) as con:
        check_request_key(con, r.data)
        con.execute("DELETE FROM requests WHERE created <= ?", (time.time() - REQUEST_DAYS * 86400,))
        if len(open_requests(con)) >= MAX_REQUESTS:
            raise ApiError(429, "Zurzeit sind zu viele Anfragen offen. Bitte beim Admin melden.")
        ensure_username_free(con, username)
        if con.execute("SELECT 1 FROM requests WHERE username = ?", (username,)).fetchone():
            raise ApiError(409, "Dieser Benutzername ist schon vergeben. Bitte einen anderen wählen.")
        con.execute("INSERT INTO requests(username, name, last, club, nick, home, password, created) VALUES(?,?,?,?,?,?,?,?)",
                    (username, name, last, club, nick, home, hashed, int(time.time())))
    audit(r, "zugang_angefragt", ziel=username)
    return {}


def find_request(con, r):
    row = con.execute("SELECT * FROM requests WHERE id = ?", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Diese Anfrage gibt es nicht mehr.")
    return row


def api_request_approve(r):
    """Freigeben; mit "player" übernimmt der Zugang einen vorhandenen Spieler samt seinen Würfen."""
    player, role = r.data.get("player"), wanted_role(r)
    rights = wanted_rights(r, role)
    with database(write=True) as con:
        row = find_request(con, r)
        if con.execute("SELECT 1 FROM users WHERE username = ?", (row["username"],)).fetchone():
            raise ApiError(409, "Der gewünschte Benutzername ist inzwischen vergeben. Bitte ablehnen und neu anfragen lassen.")
        name = row["name"]
        if player is not None:
            name = free_player(con, r, player)["name"]
        elif role != "viewer":
            ensure_player_name_free(con, name, nick=row["nick"])
        user_id = con.execute("INSERT INTO users(username, name, password, admin, inviter, rights, created) VALUES(?,?,?,?,?,?,?)",
                              (row["username"], name, row["password"], *ROLES[role], rights, int(time.time()))).lastrowid
        if player is not None:
            con.execute("UPDATE players SET user_id = ? WHERE id = ?", (user_id, player))
        elif role != "viewer":
            con.execute("INSERT INTO players(name, last, club, nick, home, user_id, created_by, created) VALUES(?,?,?,?,?,?,?,?)",
                        (name, row["last"], row["club"], row["nick"], row["home"], user_id, user_id, int(time.time())))
        con.execute("DELETE FROM requests WHERE id = ?", (row["id"],))
    audit(r, "anfrage_freigegeben", ziel=row["username"], rolle=role)
    return {"name": name}


def api_request_reject(r):
    with database(write=True) as con:
        row = find_request(con, r)
        con.execute("DELETE FROM requests WHERE id = ?", (row["id"],))
    audit(r, "anfrage_abgelehnt", ziel=row["username"])
    return {}


def api_request_key_new(r):
    """Einschalten oder neuen QR-Code erzeugen; der bisherige gilt dann nicht mehr."""
    with database(write=True) as con:
        con.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('anfrage_schluessel', ?)", (secrets.token_urlsafe(16),))
    audit(r, "anfrage_code_erzeugt")
    return {}


def api_request_key_off(r):
    with database(write=True) as con:
        con.execute("DELETE FROM settings WHERE key = 'anfrage_schluessel'")
    audit(r, "anfrage_code_abgeschaltet")
    return {}


# ---------- Zuschauen ohne Anmeldung, per Link vom Admin ----------

WATCH_HOURS = 12  # was länger ruht, läuft nicht mehr
WATCH_DAYS = (1, 7, 30, 0)  # wählbare Gültigkeit des Links, 0 = unbegrenzt
WATCH_DAYS_HOST = (1, 7)  # wer kein Admin ist, gibt ihn höchstens eine Woche frei
SCREEN_RESULTS = 6  # letzte Ergebnisse auf dem Bildschirm im Vereinsheim, wenn nichts läuft
SCREEN_WINNER = 1800  # so viele Sekunden steht am Bildschirm der Sieger eines beendeten Turniers
WATCH_DONE = 300  # so viele Sekunden bleibt ein beendetes Spiel mit seinem Sieger stehen


def watch_key(con):
    """Schlüssel im Zuschauer-Link oder None, wenn abgeschaltet oder abgelaufen. Im Klartext, damit man ihn wieder anzeigen kann."""
    row = con.execute("SELECT value FROM settings WHERE key = 'zuschauer_schluessel'").fetchone()
    until = watch_until(con)
    return row["value"] if row and (not until or time.time() < until) else None


def screen_key(con):
    """Schlüssel im Link für den Bildschirm im Vereinsheim. Gilt, bis ein Admin ihn abschaltet oder erneuert."""
    row = con.execute("SELECT value FROM settings WHERE key = 'bildschirm_schluessel'").fetchone()
    return row and row["value"]


def program_version():
    """Ändert sich mit jedem Update, damit der Bildschirm sich dann selbst neu lädt."""
    digest = hashlib.sha256()
    for name, _ in FILES.values():
        with open(os.path.join(STATIC, name), "rb") as file:
            digest.update(file.read())
    return digest.hexdigest()[:16]


def watch_until(con):
    """Ende der Gültigkeit in Sekunden seit 1970, 0 = unbegrenzt."""
    row = con.execute("SELECT value FROM settings WHERE key = 'zuschauer_bis'").fetchone()
    return int(row["value"]) if row else 0


def save_watch_until(con, days):
    con.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('zuschauer_bis', ?)", (str(int(time.time()) + days * 86400 if days else 0),))


def wanted_days(r):
    days = r.data.get("days", 1)
    if type(days) is not int or days not in WATCH_DAYS:
        raise ApiError(400, "Bitte auswählen, wie lange der Link gilt.")
    if days not in WATCH_DAYS_HOST and not r.user["admin"]:
        raise ApiError(403, "Länger als eine Woche darf nur ein Admin den Zuschauer-Link freigeben.")
    return days


def watch_names(con, ids):
    """Nur Spitzname oder Vorname, bei Gleichheit mit dem ersten Buchstaben des Nachnamens. Der ganze Name bleibt intern."""
    rows = [p for p in con.execute("SELECT id, name, last, nick FROM players ORDER BY id") if p["id"] in ids]
    short = {p["id"]: p["nick"] or first_name(p) for p in rows}
    count = {}
    for name in short.values():
        count[name.casefold()] = count.get(name.casefold(), 0) + 1
    return {p["id"]: short[p["id"]] + (f" {p['last'][0]}." if count[short[p["id"]].casefold()] > 1 and p["last"] else "") for p in rows}


def api_watch(r):
    """Laufende Spiele und Turniere von heute. Nichts anderes: kein Verlauf, keine Statistik, keine Bilder, keine Zugänge.
    Der Bildschirm im Vereinsheim bekommt dazu die letzten Ergebnisse."""
    given, now, screen = r.data.get("token"), time.time(), r.data.get("screen") is True
    with database() as con:
        key = screen_key(con) if screen else watch_key(con)
        if r.user and given is None and not screen:
            pass  # wer angemeldet ist, braucht keinen Link
        elif not key or not isinstance(given, str) or not hmac.compare_digest(key.encode(), given.encode()):
            raise ApiError(404, "Dieser Bildschirm-Link gilt nicht mehr. Den neuen zeigt ein Admin unter Verwaltung an." if screen
                           else "Dieser Zuschauer-Link gilt nicht mehr. Bitte beim Verein nach dem neuen fragen.")
        rows = con.execute(GAMES + "WHERE (g.status = 'open' AND g.updated > ?) OR (g.status = 'done' AND g.updated > ?) "
                           "ORDER BY g.status = 'open' DESC, g.updated DESC LIMIT 40", (now - WATCH_HOURS * 3600, now - WATCH_DONE)).fetchall()
        games, busy = [], set()
        for g in rows:
            game = {key: g[key] for key in ("id", "mode", "status", "tournament_name", "board", "board_name")}
            game.update(config=json.loads(g["config"]), events=json.loads(g["events"]))
            ids = set(game_players(game["config"], game["events"]))
            if g["status"] == "done" and ids & busy:
                continue  # die Spieler sind schon im nächsten Spiel
            busy |= ids
            games.append(game)
        games = sorted(games[:8], key=lambda g: (g["board"] or 99, g["id"]))
        cups = []
        for t in con.execute("SELECT * FROM tournaments t WHERE created > ? OR EXISTS (SELECT 1 FROM games g WHERE g.tournament = t.id "
                             "AND g.updated > ?) ORDER BY id DESC LIMIT 2", (now - WATCH_HOURS * 3600,) * 2).fetchall():
            cups.append(tournament_out(con, t, {"admin": 0, "inviter": -1, "id": None}))
            for key in ("mine", "writes", "writers", "owner"):  # wer eintragen darf, geht Zuschauer nichts an
                del cups[-1][key]
            cups[-1]["tablets"] = [x and {"name": x["name"]} for x in cups[-1]["tablets"]]
            if screen:  # der Sieger bleibt eine halbe Stunde stehen, danach kommt wieder das Pausenbild
                last = con.execute("SELECT max(updated) FROM games WHERE tournament = ?", (t["id"],)).fetchone()[0] or t["created"]
                cups[-1]["old"] = last < now - SCREEN_WINNER
        shown = {p for g in games for p in game_players(g["config"], g["events"])} | {p for t in cups for p in t["players"]}
        extra = {"effects": load_effects(con)}
        if screen:
            recent = [{"id": g["id"], "mode": g["mode"], "updated": g["updated"], "tournament_name": g["tournament_name"],
                       "config": json.loads(g["config"]), "result": json.loads(g["result"])}
                      for g in con.execute(GAMES + "WHERE g.status = 'done' ORDER BY g.updated DESC LIMIT ?", (SCREEN_RESULTS,))]
            shown |= {p for g in recent for p in g["config"]["players"]} | {row["p"] for g in recent for row in g["result"].get("rows", [])}
            extra |= {"recent": recent, "app": f"{program_version()}-{club_version(con)}"}
        out = {"games": games, "tournaments": cups, "names": watch_names(con, shown), **extra}
    version = hashlib.sha256(json.dumps(out).encode()).hexdigest()[:16]
    return {"same": True} if r.data.get("version") == version else {**out, "version": version}


def api_watch_key_new(r):
    """Einschalten oder neuen Link erzeugen; der bisherige gilt dann nicht mehr."""
    days = wanted_days(r)
    with database(write=True) as con:
        save_watch_until(con, days)
        con.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('zuschauer_schluessel', ?)", (secrets.token_urlsafe(16),))
    audit(r, "zuschauer_link_erzeugt", tage=days)
    return {}


def api_watch_key_days(r):
    """Gültigkeit ab jetzt neu setzen, der Link bleibt derselbe."""
    days = wanted_days(r)
    with database(write=True) as con:
        if not watch_key(con):
            raise ApiError(409, "Der Zuschauer-Link ist abgelaufen oder abgeschaltet. Bitte neu einschalten.")
        save_watch_until(con, days)
    audit(r, "zuschauer_link_dauer", tage=days)
    return {}


def api_watch_key_off(r):
    with database(write=True) as con:
        con.execute("DELETE FROM settings WHERE key IN ('zuschauer_schluessel', 'zuschauer_bis')")
    audit(r, "zuschauer_link_abgeschaltet")
    return {}


def api_screen_key_new(r):
    """Einschalten oder neuen Link für den Bildschirm erzeugen; der bisherige gilt dann nicht mehr."""
    with database(write=True) as con:
        con.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('bildschirm_schluessel', ?)", (secrets.token_urlsafe(16),))
    audit(r, "bildschirm_link_erzeugt")
    return {}


def api_screen_key_off(r):
    with database(write=True) as con:
        con.execute("DELETE FROM settings WHERE key = 'bildschirm_schluessel'")
    audit(r, "bildschirm_link_abgeschaltet")
    return {}


# ---------- Einladungen an andere Vereine ----------

MAX_VISITS = 50
VENUE = (("host", "den Namen eures Vereins", 60), ("street", "Straße und Hausnummer", 80), ("city", "PLZ und Ort", 60), ("hint", "Hinweis zur Anfahrt", 200))
DAY, CLOCK = r"[0-9]{4}-[0-9]{2}-[0-9]{2}", r"([01][0-9]|2[0-3]):[0-5][0-9]"


def api_venue_save(r):
    """Adresse des Vereinsheims. Sie steht nur in den Einladungen, nicht auf der Anmeldeseite."""
    venue = {key: re.sub(r"\s+", " ", text(r.data, key, label, limit, key != "hint")) for key, label, limit in VENUE}
    if len(quote(f"{venue['street']}, {venue['city']}")) > 340:  # sonst passt der Link zur Route nicht in den QR-Code
        raise ApiError(400, "Die Adresse ist zu lang.")
    with database(write=True) as con:
        save_setting(con, "vereinsheim", venue)
    audit(r, "vereinsheim_geaendert")
    return {"venue": venue}


def visit_from(r):
    """Angaben einer Einladung prüfen: Verein, Anlass, Tag, Uhrzeit, Nachricht."""
    club, occasion, note = (re.sub(r"\s+", " ", text(r.data, *field)) for field in (
        ("club", "den Verein", 60), ("occasion", "den Anlass", 60), ("note", "Nachricht", 300, False)))
    day, clock = text(r.data, "day", "das Datum", 10), text(r.data, "clock", "die Uhrzeit", 5)
    try:
        when = date.fromisoformat(day) if re.fullmatch(DAY, day) else None
    except ValueError:
        when = None
    if not when or not re.fullmatch(CLOCK, clock):
        raise ApiError(400, "Datum oder Uhrzeit ist ungültig.")
    if when < date.today():
        raise ApiError(400, "Das Datum liegt in der Vergangenheit.")
    return club, occasion, day, clock, note


def open_visits(con):
    """Bis einschließlich des Tages; danach gilt der Link nicht mehr."""
    return con.execute("SELECT * FROM visits WHERE day >= ? ORDER BY day, clock, id", (date.today().isoformat(),)).fetchall()


def api_visit_create(r):
    values = visit_from(r)
    with database(write=True) as con:
        if not load_setting(con, "vereinsheim", None):
            raise ApiError(409, "Zuerst muss ein Admin die Adresse des Vereinsheims eintragen.")
        con.execute("DELETE FROM visits WHERE day < ?", (date.today().isoformat(),))
        if len(open_visits(con)) >= MAX_VISITS:
            raise ApiError(409, f"Mehr als {MAX_VISITS} offene Vereinseinladungen gehen nicht. Bitte erst alte löschen.")
        new = con.execute("INSERT INTO visits(token, club, occasion, day, clock, note, created_by, created) VALUES(?,?,?,?,?,?,?,?)",
                          (secrets.token_urlsafe(16), *values, r.user["id"], int(time.time()))).lastrowid
    audit(r, "vereinseinladung_erstellt", verein=values[0])
    return {"id": new}


def own_visit(con, r):
    row = con.execute("SELECT * FROM visits WHERE id = ?", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Diese Einladung gibt es nicht mehr.")
    if not r.user["admin"] and row["created_by"] != r.user["id"]:
        raise ApiError(403, "Das darf nur, wer die Einladung erstellt hat, oder ein Admin.")
    return row


def api_visit_update(r):
    """Der Link bleibt derselbe, der andere Verein sieht sofort den neuen Stand."""
    values = visit_from(r)
    with database(write=True) as con:
        own_visit(con, r)
        con.execute("UPDATE visits SET club = ?, occasion = ?, day = ?, clock = ?, note = ? WHERE id = ?", (*values, r.arg))
    audit(r, "vereinseinladung_geaendert", verein=values[0])
    return {"id": r.arg}


def api_visit_delete(r):
    with database(write=True) as con:
        row = own_visit(con, r)
        con.execute("DELETE FROM visits WHERE id = ?", (r.arg,))
    audit(r, "vereinseinladung_geloescht", verein=row["club"])
    return {}


def api_visit(r):
    """Die Seite für den eingeladenen Verein: nur Termin und Adresse."""
    given = r.data.get("token")
    with database() as con:
        venue = load_setting(con, "vereinsheim", None)
        row = next((v for v in open_visits(con) if isinstance(given, str) and hmac.compare_digest(v["token"].encode(), given.encode())), None)
    if not row or not venue:
        raise ApiError(404, "Diese Einladung gibt es nicht mehr oder der Termin ist vorbei. Bitte beim einladenden Verein nachfragen.")
    return {"visit": {key: row[key] for key in ("club", "occasion", "day", "clock", "note")}, "venue": venue}


# ---------- Spieler ----------

def list_players(con, user):
    pictures = {(p["player_id"], p["kind"]): p["version"] for p in con.execute("SELECT player_id, kind, version FROM pictures")}
    return [{"id": p["id"], "name": p["name"], "first": first_name(p), "last": p["last"], "club": p["club"], "nick": p["nick"], "home": bool(p["home"]), "account": p["user_id"] is not None,
             "photo": pictures.get((p["id"], "photo")), "logo": pictures.get((p["id"], "logo")),
             "mine": may_edit(user, p["created_by"] if p["user_id"] is None else p["user_id"])}
            for p in con.execute("SELECT * FROM players ORDER BY name COLLATE NOCASE")]


def own_player(con, r):
    """Ändern und löschen darf, wer den Spieler angelegt hat, wem er gehört, und jeder Admin."""
    row = con.execute("SELECT * FROM players WHERE id = ?", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Diesen Spieler gibt es nicht mehr.")
    if not next(p for p in list_players(con, r.user) if p["id"] == r.arg)["mine"]:
        raise ApiError(403, "Das darf nur, wer den Spieler angelegt hat, oder ein Admin.")
    return row


def api_player_create(r):
    name, last, club, nick, home = person(r.data)
    with database(write=True) as con:
        ensure_player_name_free(con, name, nick=nick)
        if con.execute("SELECT count(*) FROM players").fetchone()[0] >= 500:
            raise ApiError(400, "Mehr als 500 Spieler sind nicht möglich.")
        new = con.execute("INSERT INTO players(name, last, club, nick, home, created_by, created) VALUES(?,?,?,?,?,?,?)",
                          (name, last, club, nick, home, r.user["id"], int(time.time()))).lastrowid
        return {"id": new, "players": list_players(con, r.user)}


def api_player_update(r):
    name, last, club, nick, home = person(r.data)
    with database(write=True) as con:
        row = own_player(con, r)
        ensure_player_name_free(con, name, row["id"], nick)
        con.execute("UPDATE players SET name = ?, last = ?, club = ?, nick = ?, home = ? WHERE id = ?", (name, last, club, nick, home, row["id"]))
        if row["user_id"]:
            con.execute("UPDATE users SET name = ? WHERE id = ?", (name, row["user_id"]))
        return {"players": list_players(con, r.user)}


def api_player_delete(r):
    with database(write=True) as con:
        row = own_player(con, r)
        if row["user_id"]:
            raise ApiError(400, "Dieser Spieler hat einen eigenen Zugang. Ein Admin muss zuerst den Zugang löschen.")
        for g in con.execute("SELECT config, events FROM games WHERE status = 'open'"):
            if row["id"] in game_players(json.loads(g["config"]), json.loads(g["events"])):
                raise ApiError(409, "Dieser Spieler steht in einem laufenden Spiel. Bitte das Spiel zuerst beenden.")
        con.execute("DELETE FROM players WHERE id = ?", (row["id"],))
        audit(r, "spieler_geloescht", id=row["id"])
        return {"players": list_players(con, r.user)}


def api_picture(kind, r):
    with database() as con:
        row = con.execute("SELECT data FROM pictures WHERE player_id = ? AND kind = ?", (r.arg, kind)).fetchone()
    if not row:
        raise ApiError(404, "Dieses Bild gibt es nicht mehr.")
    return Picture(row["data"])


def api_picture_save(kind, r):
    """Ein neues Bild ersetzt das alte."""
    data = png_from(r, "Das Bild")
    with database(write=True) as con:
        row = own_player(con, r)
        con.execute("INSERT OR REPLACE INTO pictures(player_id, kind, version, data) VALUES(?,?,?,?)",
                    (row["id"], kind, picture_version(data), data))
        players = list_players(con, r.user)
    audit(r, "bild_gespeichert", spieler=r.arg, art=kind)
    return {"players": players}


def api_picture_delete(kind, r):
    with database(write=True) as con:
        row = own_player(con, r)
        con.execute("DELETE FROM pictures WHERE player_id = ? AND kind = ?", (row["id"], kind))
        players = list_players(con, r.user)
    audit(r, "bild_geloescht", spieler=r.arg, art=kind)
    return {"players": players}


# ---------- Spiele ----------

DART = re.compile(r"M|[SDT](?:[1-9]|1[0-9]|20)|[SD]25")
TOTAL = re.compile(r"=(\d{1,3})(?:/[123])?")  # Summe einer Aufnahme, bei Checkout mit Zahl der Darts


def is_id(value):
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value < 2**53


def is_ids(value, most=16):
    return isinstance(value, list) and len(value) <= most and all(map(is_id, value)) and len(set(value)) == len(value)


PLAY_ON = {"t": "on"}


def check_event(e):
    if isinstance(e, str):
        total = TOTAL.fullmatch(e)
        return bool(DART.fullmatch(e)) or bool(total) and int(total[1]) <= 180
    if not isinstance(e, dict):
        return False
    if e.get("t") == "add":
        return set(e) == {"t", "p"} and is_id(e["p"])
    if e.get("t") == "rm":
        return set(e) == {"t", "p"} and is_id(e["p"])
    if e.get("t") in ("on", "end", "swap"):
        return set(e) == {"t"}
    return e.get("t") == "order" and set(e) == {"t", "o"} and is_ids(e["o"])


def check_config(mode, c):
    """Nur bekannte Einstellungen übernehmen."""
    if mode not in MODES or not isinstance(c, dict) or not is_ids(c.get("players")) or not c["players"]:
        raise ApiError(400, "Bitte Spielart und mindestens einen Spieler auswählen.")

    def pick(key, allowed):
        value = c.get(key)
        # Typ mitprüfen: In Python ist True == 1
        if not any(type(value) is type(a) and value == a for a in allowed):
            raise ApiError(400, "Eine Einstellung des Spiels ist ungültig.")
        return value

    out = {"players": c["players"]}
    if mode == "x01":
        out.update(start=pick("start", (301, 501, 701, 1001)), out=pick("out", ("single", "double", "master")),
                   **{"in": pick("in", ("single", "double"))})
    elif mode == "cricket":
        numbers = c.get("numbers")
        if (not is_ids(numbers, 7) or len(numbers) != 7 or 25 not in numbers
                or not all(n == 25 or n <= 20 for n in numbers)):
            raise ApiError(400, "Cricket braucht sechs verschiedene Zahlen von 1 bis 20 und das Bull.")
        out.update(numbers=numbers, random=pick("random", (True, False)))
    elif mode == "shanghai":
        out.update(rounds=pick("rounds", (7, 10, 20)))
    elif mode == "clock":
        out.update(rule=pick("rule", ("any", "jump", "double", "triple")), bull=pick("bull", (True, False)))
    else:
        out.update(fox=pick("fox", c["players"]), hits=pick("hits", (1, 2)), lead=pick("lead", (2, 3, 4)))
        if len(c["players"]) < 2:
            raise ApiError(400, "Für die Fuchsjagd braucht es einen Fuchs und mindestens einen Jäger.")
    return out


def game_players(config, events):
    ids = list(config["players"])
    for e in events:
        if isinstance(e, dict) and e["t"] == "add" and e["p"] not in ids:
            ids.append(e["p"])
    return ids


def ensure_players(con, ids):
    known = {row[0] for row in con.execute("SELECT id FROM players")}
    if not set(ids) <= known:
        raise ApiError(409, "Einer der Spieler wurde inzwischen gelöscht. Bitte die Seite neu laden.")


# board_name: im Turnier das mit der Scheibe verknüpfte Wandtablet, sonst das, an dem das Spiel gestartet oder an das es geschickt wurde
GAMES = ("SELECT g.*, t.name AS tournament_name, CASE WHEN t.id IS NULL THEN (SELECT name FROM users WHERE admin = 0 AND inviter = -2 AND id = coalesce(g.tablet, g.created_by)) "
         "ELSE (SELECT u.name FROM json_each(t.tablets) j JOIN users u ON u.id = j.value WHERE j.key = coalesce(g.board, 1) - 1) END AS board_name, "
         "t.id AS cup, t.created_by AS cup_by, t.writers AS cup_writers, t.tablets AS cup_tablets, (SELECT name FROM users WHERE id = CASE WHEN t.id IS NULL THEN g.created_by ELSE t.created_by END) AS owner "
         "FROM games g LEFT JOIN tournaments t ON t.id = g.tournament ")


def owner_of(g):
    """Ein Turnierspiel gehört zum Turnier, egal wer es gestartet hat."""
    return g["cup_by"] if g["cup"] else g["created_by"]


def is_fresh(g):
    return g["updated"] > time.time() - TABLET_FIX


def owns_game(g, user):
    """Abbrechen, Spieler ändern und später noch korrigieren darf, wer das Spiel (oder sein Turnier) angelegt hat, und jeder Admin.
    Am Wandtablet steht jeder: Dort geht das nur bei Spielen, die dort angelegt wurden, und nur bis kurz nach dem Ende."""
    if role_of(user) == "tablet":
        return g["created_by"] == user["id"] and (g["status"] == "open" or is_fresh(g))
    return may_edit(user, owner_of(g))


def may_enter(user, owner, writers, players, linked=()):
    """Würfe eintragen dürfen der Ersteller, jeder Admin, die bestimmten Schreiber und das Wandtablet, zu dem das Spiel gehört."""
    role = role_of(user)
    if role == "tablet":
        return user["id"] in linked
    if role in ("viewer", "admin"):
        return role == "admin"
    if owner == user["id"]:
        return True
    writers = json.loads(writers)
    return user["player"] in players if writers == "players" else isinstance(writers, list) and user["id"] in writers


def may_write(g, user):
    linked = [g["created_by"], g["tablet"], *(json.loads(g["cup_tablets"]) if g["cup"] else [])]
    return may_enter(user, owner_of(g), g["cup_writers"] if g["cup"] else g["writers"], game_players(json.loads(g["config"]), json.loads(g["events"])), linked)


def may_change(g, user):
    """Darf jetzt gerade eintragen: im laufenden Spiel, kurz nach dem Ende auch noch korrigieren."""
    return may_write(g, user) and (g["status"] == "open" or g["status"] == "done" and is_fresh(g) or owns_game(g, user))


def writer_people(con):
    """Wer sich als Schreiber eignet. Admins fehlen, sie dürfen ohnehin immer."""
    return con.execute("SELECT id, name FROM users WHERE admin = 0 AND inviter >= 0 AND active = 1 ORDER BY name COLLATE NOCASE").fetchall()


def wanted_writers(con, r):
    wanted = r.data.get("writers", [])
    if wanted == "players":
        return json.dumps(wanted)
    if not isinstance(wanted, list) or not all(map(is_id, wanted)) or len(set(wanted)) < len(wanted):
        raise ApiError(400, "Bitte auswählen, wer eintragen darf.")
    if set(wanted) - {p["id"] for p in writer_people(con)} - {r.user["id"]}:
        raise ApiError(400, "Eine der ausgewählten Personen kann nicht eintragen. Bitte neu auswählen.")
    return json.dumps(wanted)


def forget_user(con, user_id):
    """Nummern gelöschter Zugänge können neu vergeben werden: Der Nächste soll nichts davon erben."""
    for table, column in (("games", "writers"), ("tournaments", "writers"), ("tournaments", "tablets")):
        for row in con.execute(f"SELECT id, {column} FROM {table} WHERE {column} <> '[]'").fetchall():
            stored = json.loads(row[1])
            if user_id in stored:
                kept = [None if x == user_id else x for x in stored] if column == "tablets" else [x for x in stored if x != user_id]
                con.execute(f"UPDATE {table} SET {column} = ? WHERE id = ?", (json.dumps(kept), row[0]))
    con.execute("UPDATE games SET tablet = NULL WHERE tablet = ?", (user_id,))


def api_writers(r):
    with database() as con:
        return {"people": [dict(p) for p in writer_people(con) if p["id"] != r.user["id"]]}


def api_game_writers(r):
    with database(write=True) as con:
        g = find_game(con, r)
        if role_of(r.user) == "tablet" or not owns_game(g, r.user):
            raise ApiError(403, "Das bestimmt nur, wer das Spiel angelegt hat, oder ein Admin.")
        if g["cup"]:
            raise ApiError(409, "Bei einem Turnierspiel gilt, was im Turnier eingestellt ist.")
        con.execute("UPDATE games SET writers = ? WHERE id = ?", (wanted_writers(con, r), g["id"]))
        return game_out(find_game(con, r), r.user)


def api_tournament_writers(r):
    with database(write=True) as con:
        t = find_tournament(con, r)
        if not may_edit(r.user, t["created_by"]):
            raise ApiError(403, "Das bestimmt nur, wer das Turnier angelegt hat, oder ein Admin.")
        con.execute("UPDATE tournaments SET writers = ? WHERE id = ?", (wanted_writers(con, r), t["id"]))
        return tournament_out(con, find_tournament(con, r), r.user)


def game_out(g, user, events=True):
    out = {key: g[key] for key in ("id", "mode", "status", "rev", "started", "updated", "tournament", "tournament_name", "match", "board", "board_name", "owner")}
    out["config"], out["result"] = json.loads(g["config"]), json.loads(g["result"])
    out["mine"], out["deletable"] = owns_game(g, user), may_edit(user, owner_of(g))
    out["writes"] = may_change(g, user)
    if out["deletable"]:
        out["writers"] = json.loads(g["writers"])
    if events:
        out["events"] = json.loads(g["events"])
    return out


def find_game(con, r):
    row = con.execute(GAMES + "WHERE g.id = ?", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Dieses Spiel gibt es nicht mehr.")
    return row


def api_games(r):
    """Laufende Spiele, dann eine Seite beendeter Spiele (before = Nummer des letzten schon gezeigten)."""
    before = r.query.get("before", "")
    before = int(before) if re.fullmatch(r"[0-9]{1,15}", before) else 2**53
    with database() as con:
        running = con.execute(GAMES + "WHERE g.status = 'open' ORDER BY g.updated DESC LIMIT 50").fetchall()
        done = con.execute(GAMES + "WHERE g.status <> 'open' AND g.id < ? ORDER BY g.id DESC LIMIT 31",
                           (before,)).fetchall()
    return {"open": [game_out(g, r.user) for g in running], "done": [game_out(g, r.user, False) for g in done[:30]],
            "more": len(done) > 30}


def ask_if_busy(con, ids):
    """Rückfrage, wenn jemand gerade in einem anderen Spiel wirft. Keine Sperre: Ein vergessenes Spiel soll niemanden aufhalten."""
    names, found, seen = {p["id"]: p["name"] for p in con.execute("SELECT id, name FROM players")}, [], set()
    for g in con.execute(GAMES + "WHERE g.status = 'open' AND g.updated > ? ORDER BY g.updated DESC", (time.time() - STILL_PLAYING,)):
        here = [p for p in ids if p not in seen and p in game_players(json.loads(g["config"]), json.loads(g["events"]))]
        seen.update(here)
        if here:
            who = [names[p] for p in here]
            place = f"an „{g['board_name']}“" if g["board_name"] else f"an Scheibe {g['board']}" if g["board"] else "in einem anderen Spiel"
            found.append(f"{' und '.join([', '.join(who[:-1]), who[-1]] if who[1:] else who)} {'werfen' if who[1:] else 'wirft'} gerade {place}.")
    if found:
        raise ApiError(409, " ".join(found), busy=True)


def api_game_create(r):
    mode = r.data.get("mode")
    config = check_config(mode, r.data.get("config"))
    now = int(time.time())
    tournament, match, board = r.data.get("tournament"), r.data.get("match"), None
    with database(write=True) as con:
        ensure_players(con, config["players"])
        if tournament is not None:
            t = is_id(tournament) and con.execute("SELECT * FROM tournaments WHERE id = ?", (tournament,)).fetchone()
            if not t:
                raise ApiError(404, "Dieses Turnier gibt es nicht mehr.")
            teams = [team for team in tournament_teams(t) if set(team) & set(config["players"])]
            if (not isinstance(match, str) or not MATCH.fullmatch(match) or mode != t["mode"] or len(teams) != 2
                    or sorted(config["players"]) != sorted(teams[0] + teams[1])):
                raise ApiError(400, "Diese Paarung gehört nicht zum Turnier.")
            if not may_enter(r.user, t["created_by"], t["writers"], config["players"], json.loads(t["tablets"])):
                raise ApiError(403, "Dieses Wandtablet ist mit dem Turnier nicht verknüpft." if role_of(r.user) == "tablet"
                               else "In diesem Turnier starten nur der Ersteller, ein Admin und wer dafür bestimmt ist die Spiele.")
            # Tippen zwei Geräte gleichzeitig auf "Spiel starten", landen beide im selben Spiel.
            for g in con.execute("SELECT id, config FROM games WHERE tournament = ? AND match = ? AND status = 'open'", (tournament, match)):
                if set(json.loads(g["config"])["players"]) == set(config["players"]):
                    return {"id": g["id"]}
            if t["boards"] > 1:
                board = r.data.get("board")
                if not is_id(board) or board > t["boards"]:
                    raise ApiError(400, "Bitte eine Scheibe für das Spiel wählen. Fehlt die Auswahl, die Seite neu laden.")
                for g in con.execute("SELECT config, board FROM games WHERE tournament = ? AND status = 'open'", (tournament,)):
                    if g["board"] == board:
                        raise ApiError(409, f"Auf Scheibe {board} läuft schon ein Spiel.")
                    if set(json.loads(g["config"])["players"]) & set(config["players"]):
                        raise ApiError(409, "Einer der Spieler wirft gerade an einer anderen Scheibe.")
            if t["doubles"]:
                config["teams"] = teams
        else:
            match = None
            if "games" not in rights_of(r.user):
                raise ApiError(403, RIGHTS["games"])
        if r.data.get("ask") is True:
            ask_if_busy(con, config["players"])
        writers = wanted_writers(con, r) if tournament is None and role_of(r.user) != "tablet" else "[]"
        new = con.execute("INSERT INTO games(mode, config, created_by, started, updated, tournament, match, board, writers) VALUES(?,?,?,?,?,?,?,?,?)",
                          (mode, json.dumps(config), r.user["id"], now, now, tournament, match, board, writers)).lastrowid
    return {"id": new}


def api_game_get(r):
    with database() as con:
        g, effects = find_game(con, r), load_effects(con)
    if r.query.get("rev") == str(g["rev"]):
        return {"rev": g["rev"], "same": True, "writes": may_change(g, r.user), "board_name": g["board_name"], "effects": effects}
    return {**game_out(g, r.user), "effects": effects}


def check_result(value):
    """Kurzfassung für den Verlauf: Sieger und je Spieler ein Ergebnis."""
    if not isinstance(value, dict) or not is_ids(value.get("winners", [])):
        raise ApiError(400, "Ungültiges Ergebnis.")
    rows = value.get("rows", [])
    if (not isinstance(rows, list) or len(rows) > 32 or not all(
            isinstance(x, dict) and is_id(x.get("p")) and isinstance(x.get("v"), str) and len(x["v"]) <= 40 for x in rows)):
        raise ApiError(400, "Ungültiges Ergebnis.")
    return {"winners": value.get("winners", []), "rows": [{"p": x["p"], "v": x["v"]} for x in rows]}


def api_game_save(r):
    """Ganzen Verlauf speichern. "rev" verhindert, dass zwei Geräte sich gegenseitig Würfe überschreiben."""
    events, status = r.data.get("events"), r.data.get("status")
    if not isinstance(events, list) or len(events) > MAX_EVENTS or not all(map(check_event, events)):
        raise ApiError(400, "Ungültiger Wurf.")
    if status not in ("open", "done", "aborted"):
        raise ApiError(400, "Ungültiger Spielstand.")
    result = check_result(r.data.get("result", {}))
    with database(write=True) as con:
        g = find_game(con, r)
        if not may_write(g, r.user):
            raise ApiError(403, "Dieses Spiel gehört nicht zu diesem Wandtablet. Hier kannst du nur zusehen." if role_of(r.user) == "tablet"
                           else "Du siehst hier nur zu. Eintragen darf, wer das Spiel angelegt hat, ein Admin und wer dafür bestimmt ist.")
        if r.data.get("rev") != g["rev"]:
            raise ApiError(409, "Das Spiel lief auf einem anderen Gerät weiter. Bitte den letzten Wurf prüfen.", game=game_out(g, r.user))
        # Gilt in beide Richtungen: Sonst könnte jeder ein abgebrochenes Spiel wieder öffnen.
        if (status == "aborted") != (g["status"] == "aborted") and not owns_game(g, r.user):
            raise ApiError(403, "Abbrechen oder wieder öffnen darf nur, wer das Spiel angelegt hat, oder ein Admin.")
        # Nach dem Sieg um die Plätze weiterspielen darf jeder, der mitschreibt: einmal, und nur angehängt.
        old = json.loads(g["events"])
        plays_on = (g["status"] == "done" and status != "aborted" and g["mode"] in ("x01", "cricket") and PLAY_ON not in old
                    and events[:len(old) + 1] == old + [PLAY_ON])
        if g["status"] != "open" and not plays_on and not may_change(g, r.user):
            raise ApiError(403, "Am Tablet lässt sich ein Spiel nur in den ersten 10 Minuten nach dem Ende korrigieren." if role_of(r.user) == "tablet"
                           else "Nach 10 Minuten ändert ein beendetes Spiel nur noch, wer es angelegt hat, oder ein Admin.")
        if g["tournament"] and any(isinstance(e, dict) for e in events):
            raise ApiError(400, "In einem Turnierspiel bleiben die Spieler fest.")
        crew = lambda changes: [e for e in changes if isinstance(e, dict) and e["t"] in ("add", "rm", "order", "swap")]
        if crew(events) != crew(old) and not owns_game(g, r.user):
            raise ApiError(403, "Spieler ändern darf nur, wer das Spiel angelegt hat, oder ein Admin.")
        config = json.loads(g["config"])
        before = game_players(config, old)
        ensure_players(con, set(game_players(config, events)) - set(before))
        con.execute("UPDATE games SET events = ?, status = ?, result = ?, rev = rev + 1, updated = ? WHERE id = ?",
                    (json.dumps(events, separators=(",", ":")), status, json.dumps(result), int(time.time()), g["id"]))
        saved = find_game(con, r)
        mine, writes = owns_game(saved, r.user), may_change(saved, r.user)
    if g["status"] != "open" and not plays_on:
        audit(r, "beendetes_spiel_geaendert", id=g["id"], stand=status)
    return {"rev": g["rev"] + 1, "mine": mine, "writes": writes}


def api_game_correct(r):
    """Eine Aufnahme nachträglich ändern, auch in fremden und in beendeten Spielen. Gerechnet wird wie beim Eintragen im Browser."""
    events, status = r.data.get("events"), r.data.get("status")
    if not isinstance(events, list) or len(events) > MAX_EVENTS or not all(map(check_event, events)):
        raise ApiError(400, "Ungültiger Wurf.")
    result = check_result(r.data.get("result", {}))
    with database(write=True) as con:
        g = find_game(con, r)
        if r.data.get("rev") != g["rev"]:
            raise ApiError(409, "Das Spiel hat sich inzwischen geändert. Bitte die Aufnahme noch einmal öffnen.")
        if status not in (("aborted",) if g["status"] == "aborted" else ("open", "done")):
            raise ApiError(400, "Ungültiger Spielstand.")
        # Die Spieler bleiben, wie sie sind. Wegfallen kann eine Änderung nur, wenn das Spiel jetzt früher endet.
        changes = iter([e for e in json.loads(g["events"]) if isinstance(e, dict)])
        if not all(e in changes for e in events if isinstance(e, dict)):
            raise ApiError(400, "Beim Korrigieren bleiben die Spieler, wie sie sind.")
        if g["tournament"] and g["status"] == "done" and (status != "done" or set(result["winners"]) != set(json.loads(g["result"]).get("winners", []))):
            raise ApiError(409, "In einem beendeten Turnierspiel darf sich der Sieger durch die Korrektur nicht ändern.")
        # Ein altes Spiel bleibt alt: sonst stünde es wieder als frisch beendet auf dem Bildschirm
        updated = g["updated"] if status == g["status"] != "open" else int(time.time())
        con.execute("UPDATE games SET events = ?, status = ?, result = ?, rev = rev + 1, updated = ? WHERE id = ?",
                    (json.dumps(events, separators=(",", ":")), status, json.dumps(result), updated, g["id"]))
    audit(r, "aufnahme_korrigiert", id=g["id"], stand=status)
    return {"rev": g["rev"] + 1}


def api_game_delete(r):
    with database(write=True) as con:
        g = find_game(con, r)
        if not may_edit(r.user, owner_of(g)):
            raise ApiError(403, "Löschen darf nur, wer das Spiel angelegt hat, oder ein Admin.")
        con.execute("DELETE FROM games WHERE id = ?", (g["id"],))
    audit(r, "spiel_geloescht", id=r.arg)
    return {}


def api_stats(r):
    """Alle Spiele mit allen Würfen, auch laufende; ausgewertet wird im Browser mit denselben Regeln wie im Spiel."""
    with database() as con:
        rows = con.execute(GAMES + "ORDER BY g.id").fetchall()
    return {"games": [game_out(g, r.user) for g in rows]}


# ---------- Turniere ----------
# Den Turnierplan rechnet static/tournament.js aus Teilnehmern und gespielten Legs. Der Server speichert nur beides.

MATCH = re.compile(r"k[0-4]-[0-9]{1,2}|p3|l[0-9]{1,15}-[0-9]{1,15}")


def tournament_teams(t):
    """Im Doppel bilden je zwei Spieler hintereinander ein Team, im Einzel steht jeder für sich."""
    ids, size = json.loads(t["players"]), 2 if t["doubles"] else 1
    return [ids[i:i + size] for i in range(0, len(ids), size)]


def find_tournament(con, r):
    row = con.execute("SELECT * FROM tournaments WHERE id = ?", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Dieses Turnier gibt es nicht mehr.")
    return row


def tournament_out(con, t, user):
    out = {key: t[key] for key in ("id", "name", "kind", "mode", "legs", "boards", "created")}
    out.update(third=bool(t["third"]), doubles=bool(t["doubles"]), config=json.loads(t["config"]), players=json.loads(t["players"]),
               walkovers=json.loads(t["walkovers"]), mine=may_edit(user, t["created_by"]))
    # writes: darf jede Paarung eintragen. Bei "players" gilt es nur für die eigenen Spiele, das prüft die Seite je Paarung.
    writers = json.loads(t["writers"])
    out["writes"] = may_enter(user, t["created_by"], t["writers"], (), json.loads(t["tablets"]))
    out["writers"] = writers if out["mine"] or writers == "players" else []
    owner = con.execute("SELECT name FROM users WHERE id = ?", (t["created_by"],)).fetchone()
    out["owner"] = owner and owner["name"]
    names = {x["id"]: x["name"] for x in tablets(con)}
    linked = (json.loads(t["tablets"]) + [None] * t["boards"])[:t["boards"]]
    out["tablets"] = [{"id": x, "name": names[x]} if x in names else None for x in linked]  # entfernte Tablets fallen weg
    out["games"] = [{"id": g["id"], "match": g["match"], "board": g["board"], "status": g["status"], "players": json.loads(g["config"])["players"],
                     "winners": json.loads(g["result"]).get("winners", [])}
                    for g in con.execute("SELECT * FROM games WHERE tournament = ? ORDER BY id", (t["id"],))]
    return out


def api_tournaments(r):
    with database() as con:
        return {"tournaments": [tournament_out(con, t, r.user) for t in
                                con.execute("SELECT * FROM tournaments ORDER BY id DESC LIMIT 100").fetchall()]}


def api_tournament_get(r):
    with database() as con:
        return tournament_out(con, find_tournament(con, r), r.user)


def wanted_boards(value):
    if not is_id(value) or value > MAX_BOARDS:
        raise ApiError(400, f"Bitte 1 bis {MAX_BOARDS} Scheiben wählen.")
    return value


def wanted_tablets(con, r, boards):
    """Je Scheibe das Wandtablet daneben oder null."""
    wanted = r.data.get("tablets", [])
    if not isinstance(wanted, list) or len(wanted) > boards or any(x is not None and not is_id(x) for x in wanted):
        raise ApiError(400, "Bitte für jede Scheibe ein Wandtablet oder „Kein Tablet“ wählen.")
    chosen = [x for x in wanted if x is not None]
    if len(set(chosen)) < len(chosen):
        raise ApiError(400, "Jedes Wandtablet kann nur an einer Scheibe hängen.")
    if set(chosen) - {t["id"] for t in tablets(con)}:
        raise ApiError(400, "Eines der Wandtablets gibt es nicht mehr. Bitte neu auswählen.")
    return json.dumps(wanted)


def api_tournament_boards(r):
    """Zahl der Scheiben und ihre Wandtablets ändern, auch während des Turniers."""
    boards = wanted_boards(r.data.get("boards"))
    with database(write=True) as con:
        t = find_tournament(con, r)
        if not may_edit(r.user, t["created_by"]):
            raise ApiError(403, "Die Scheiben ändern darf nur, wer das Turnier angelegt hat, oder ein Admin.")
        busy = con.execute("SELECT max(board) FROM games WHERE tournament = ? AND status = 'open'", (t["id"],)).fetchone()[0] or 0
        if busy > boards:
            raise ApiError(409, f"Auf Scheibe {busy} läuft noch ein Spiel. Bitte erst zu Ende spielen oder abbrechen.")
        linked = wanted_tablets(con, r, boards) if "tablets" in r.data else t["tablets"]
        con.execute("UPDATE tournaments SET boards = ?, tablets = ? WHERE id = ?", (boards, linked, t["id"]))
        return tournament_out(con, find_tournament(con, r), r.user)


def api_tournament_create(r):
    name, kind, mode, players = text(r.data, "name", "Name", 60), r.data.get("kind"), r.data.get("mode"), r.data.get("players")
    if kind not in ("ko", "league") or mode not in ("x01", "cricket"):
        raise ApiError(400, "Bitte Turnierart und Spiel auswählen.")
    most, doubles = 32 if kind == "ko" else 16, r.data.get("doubles") is True
    if doubles and (not is_ids(players, 2 * most) or len(players) < 4 or len(players) % 2):
        raise ApiError(400, f"Ein Doppel braucht 2 bis {most} Teams mit je zwei Spielern.")
    if not doubles and (not is_ids(players, most) or len(players) < 2):
        raise ApiError(400, f"Ein Turnier braucht 2 bis {most} Spieler.")
    legs = r.data.get("legs")
    if not is_id(legs) or legs > 5:
        raise ApiError(400, "Bitte 1 bis 5 Gewinnlegs wählen.")
    boards = wanted_boards(r.data.get("boards", 1))
    config = r.data.get("config")
    config = check_config(mode, {**config, "players": players[:2]} if isinstance(config, dict) else None)
    del config["players"]
    with database(write=True) as con:
        ensure_players(con, players)
        new = con.execute("INSERT INTO tournaments(name, kind, mode, config, legs, third, doubles, boards, tablets, writers, players, created_by, created) "
                          "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                          (name, kind, mode, json.dumps(config), legs, int(kind == "ko" and r.data.get("third") is True), int(doubles), boards, wanted_tablets(con, r, boards), wanted_writers(con, r),
                           json.dumps(players), r.user["id"], int(time.time()))).lastrowid
    return {"id": new}


def api_walkover(r):
    """Kampflosen Sieg eintragen oder mit winner = null zurücknehmen."""
    match, winner = r.data.get("match"), r.data.get("winner")
    if not isinstance(match, str) or not MATCH.fullmatch(match):
        raise ApiError(400, "Diese Paarung gibt es nicht.")
    with database(write=True) as con:
        t = find_tournament(con, r)
        if not may_edit(r.user, t["created_by"]):
            raise ApiError(403, "Kampflos werten darf nur, wer das Turnier angelegt hat, oder ein Admin.")
        walkovers = json.loads(t["walkovers"])
        walkovers.pop(match, None)
        if winner is not None:
            if winner not in json.loads(t["players"]):
                raise ApiError(400, "Dieser Spieler ist nicht im Turnier.")
            walkovers[match] = winner
        con.execute("UPDATE tournaments SET walkovers = ? WHERE id = ?", (json.dumps(walkovers), t["id"]))
        return tournament_out(con, find_tournament(con, r), r.user)


def api_tournament_delete(r):
    """Turnier löschen; seine Spiele bleiben für die Statistik erhalten."""
    with database(write=True) as con:
        t = find_tournament(con, r)
        if not may_edit(r.user, t["created_by"]):
            raise ApiError(403, "Löschen darf nur, wer das Turnier angelegt hat, oder ein Admin.")
        con.execute("DELETE FROM tournaments WHERE id = ?", (t["id"],))
    audit(r, "turnier_geloescht", id=r.arg)
    return {}


# ---------- Verwaltung ----------

def api_admin(r):
    """Zugänge sieht nur der Admin, alles andere, wer den Haken dafür hat."""
    rights = rights_of(r.user)
    with database() as con:
        logins = dict(con.execute("SELECT user_id, count(*) FROM sessions WHERE expires > ? GROUP BY user_id", (time.time(),)).fetchall())
        users = [{"id": u["id"], "name": u["name"], "username": u["username"], "role": role_of(u), "rights": rights_of(u), "board": u["board"], "active": bool(u["active"]), "last_login": u["last_login"], "logins": logins.get(u["id"], 0), "own": u["id"] == r.user["id"]}
                 for u in con.execute("SELECT * FROM users ORDER BY name COLLATE NOCASE")] if r.user["admin"] else []
        invites = [{"id": i["id"], "name": i["name"], "role": role_of(i), "rights": rights_of(i), "expires": i["expires"],
                    "mine": bool(r.user["admin"]) or i["created_by"] == r.user["id"]} for i in
                   con.execute("SELECT * FROM invites WHERE user_id IS NULL AND expires > ? AND (? OR admin = 0 AND inviter <= 0) ORDER BY id",
                               (time.time(), r.user["admin"]))] if "invite" in rights else []
        requests, key = ([dict(q) for q in open_requests(con)], request_key(con)) if "invite" in rights else ([], None)
        watch, until = watch_key(con) if may_watch_link(r.user) else None, watch_until(con)
        screen = screen_key(con) if r.user["admin"] else None
        venue = load_setting(con, "vereinsheim", None)
        effects = load_effects(con) if r.user["admin"] else None
        visits = [{**{key: v[key] for key in ("id", "club", "occasion", "day", "clock", "note")}, "path": f"/#verein={v['token']}", "base": PUBLIC_URL,
                   "mine": bool(r.user["admin"]) or v["created_by"] == r.user["id"]} for v in open_visits(con)] if "visits" in rights else []
    link = {"path": f"/#anfrage={key}", "base": PUBLIC_URL} if key else None
    return {"effects": effects, "users": users, "invites": invites, "requests": requests, "request_link": link, "venue": venue, "visits": visits,
            "screen_link": {"path": f"/#bildschirm={screen}", "base": PUBLIC_URL} if screen else None,
            "watch_link": {"path": f"/#zuschauen={watch}", "base": PUBLIC_URL, "until": until} if watch else None}


def free_player(con, r, player):
    """Spieler ohne Zugang, den dieser Benutzer einem Zugang zuordnen darf."""
    row = is_id(player) and con.execute("SELECT * FROM players WHERE id = ? AND user_id IS NULL", (player,)).fetchone()
    if not row:
        raise ApiError(400, "Dieser Spieler hat schon einen Zugang oder wurde gelöscht.")
    if not r.user["admin"] and row["created_by"] != r.user["id"]:
        raise ApiError(403, "Diesen Spieler kann nur zuordnen, wer ihn angelegt hat, oder ein Admin.")
    return row


def open_invite(con, r):
    row = con.execute("SELECT * FROM invites WHERE id = ? AND user_id IS NULL", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Diese Einladung gibt es nicht mehr.")
    if role_of(row) not in ("viewer", "user") and not r.user["admin"]:
        raise ApiError(403, "Das darf nur der Admin.")
    if not r.user["admin"] and row["created_by"] != r.user["id"]:
        raise ApiError(403, "Das darf nur, wer die Einladung erstellt hat, oder ein Admin.")
    return row


def api_invite_create(r):
    role, player = wanted_role(r), r.data.get("player")
    rights = wanted_rights(r, role)
    with database(write=True) as con:
        if player is not None:
            row = free_player(con, r, player)
            name, last, club, nick = row["name"], row["last"], row["club"], row["nick"]
            con.execute("DELETE FROM invites WHERE player_id = ? AND user_id IS NULL", (player,))  # je Spieler gilt nur der neueste Link
        else:
            name, last, club, nick, _ = person(r.data)
            ensure_player_name_free(con, name, nick=nick)
        link = create_invite(con, name, role, player_id=player, creator=r.user["id"], last=last, club=club, nick=nick, rights=rights)
    audit(r, "einladung_erstellt", name=name, rolle=role)
    return link


def api_invite_renew(r):
    """Offene Einladung durch einen neuen Link ersetzen; der alte gilt dann nicht mehr."""
    with database(write=True) as con:
        row = open_invite(con, r)
        con.execute("DELETE FROM invites WHERE id = ?", (row["id"],))
        link = create_invite(con, row["name"], role_of(row), player_id=row["player_id"], creator=r.user["id"], last=row["last"], club=row["club"], nick=row["nick"], rights=row["rights"])
    audit(r, "einladung_erneuert", name=row["name"])
    return link


def api_invite_delete(r):
    with database(write=True) as con:
        con.execute("DELETE FROM invites WHERE id = ?", (open_invite(con, r)["id"],))
    audit(r, "einladung_zurueckgezogen", id=r.arg)
    return {}


def other_user(con, r):
    # Das eigene Konto ist hier tabu, damit immer mindestens ein Admin übrig bleibt.
    if r.arg == r.user["id"]:
        raise ApiError(400, "Das eigene Konto kann hier nicht geändert werden.")
    row = con.execute("SELECT * FROM users WHERE id = ?", (r.arg,)).fetchone()
    if not row:
        raise ApiError(404, "Diesen Zugang gibt es nicht mehr.")
    return row


def drop_links_by(con, user_id):
    """Wer Rechte verliert, darf sich nicht über früher erzeugte Links wieder Zugang verschaffen."""
    con.execute("DELETE FROM invites WHERE created_by = ?", (user_id,))


def ensure_own_player(con, user):
    """Wer bisher nur zugeschaut hat, bekommt mit der neuen Rolle seinen Spieler."""
    if role_of(user) != "viewer" or con.execute("SELECT 1 FROM players WHERE user_id = ?", (user["id"],)).fetchone():
        return
    name = user["name"]
    try:
        ensure_player_name_free(con, name)
    except ApiError:
        raise ApiError(409, f"Einen Spieler namens {name} gibt es schon. Bitte erst diesen Spieler oder den Zugang umbenennen.") from None
    con.execute("INSERT INTO players(name, last, user_id, created_by, created) VALUES(?,?,?,?,?)",
                (name, name.partition(" ")[2] if name.count(" ") == 1 else "", user["id"], user["id"], int(time.time())))


def api_user_update(r):
    with database(write=True) as con:
        user = other_user(con, r)
        if "name" in r.data:
            if role_of(user) != "tablet":
                raise ApiError(400, "Umbenennen geht hier nur bei Wandtablets.")
            name = text(r.data, "name", "Name", 30)
            con.execute("UPDATE users SET name = ? WHERE id = ?", (name, user["id"]))
            audit(r, "tablet_umbenannt", ziel=user["username"], name=name)
        if "board" in r.data:
            if role_of(user) != "tablet":
                raise ApiError(400, "Eine feste Scheibe haben nur Wandtablets.")
            save_tablet_board(con, r, user["id"])
            audit(r, "tablet_scheibe", ziel=user["username"], scheibe=r.data["board"])
        if "role" in r.data:
            role = wanted_role(r)
            if role_of(user) == "tablet":
                raise ApiError(400, "Ein Wandtablet behält seine Rolle.")
            rights = wanted_rights(r, role)
            if role != "viewer":
                ensure_own_player(con, user)
            con.execute("UPDATE users SET admin = ?, inviter = ?, rights = ? WHERE id = ?", (*ROLES[role], rights, user["id"]))
            now = other_user(con, r)
            if set(MANAGE) & (set(rights_of(user)) - set(rights_of(now))) or user["admin"] and not now["admin"]:
                drop_links_by(con, user["id"])
            audit(r, "rolle_gesetzt", ziel=user["username"], rolle=role, funktionen=",".join(rights_of(now)))
        if isinstance(r.data.get("active"), bool):
            con.execute("UPDATE users SET active = ? WHERE id = ?", (int(r.data["active"]), user["id"]))
            audit(r, "active_gesetzt", ziel=user["username"], wert=r.data["active"])
        if r.data.get("active") is False:
            con.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
            con.execute("DELETE FROM invites WHERE user_id = ?", (user["id"],))
            drop_links_by(con, user["id"])
    return {}


def api_user_logout(r):
    """Einen Benutzer auf allen Geräten abmelden, sein Zugang bleibt."""
    with database(write=True) as con:
        user = other_user(con, r)
        count = con.execute("DELETE FROM sessions WHERE user_id = ? AND expires > ?", (user["id"], time.time())).rowcount
    audit(r, "ueberall_abgemeldet", ziel=user["username"], anzahl=count)
    return {"count": count}


def api_user_delete(r):
    """Zugang löschen; der Spieler und seine Würfe bleiben, bis man auch ihn löscht."""
    with database(write=True) as con:
        user = other_user(con, r)
        drop_links_by(con, user["id"])
        con.execute("DELETE FROM users WHERE id = ?", (user["id"],))
        forget_user(con, user["id"])
    audit(r, "zugang_geloescht", ziel=user["username"])
    return {}


def api_user_reset(r):
    with database(write=True) as con:
        user = other_user(con, r)
        link = (tablet_link if role_of(user) == "tablet" else create_invite)(con, user["name"], user_id=user["id"], creator=r.user["id"])
    audit(r, "anmeldelink_erstellt", ziel=user["username"])
    return link


# ---------- Wandtablet: ein Gerät ohne Passwort, an dem alle spielen ----------

def tablet_link(con, name, user_id, creator):
    link = create_invite(con, name, user_id=user_id, creator=creator)
    return {**link, "path": link["path"].replace("#einladung=", "#tablet=")}


def save_tablet_board(con, r, user_id):
    """Nummer der Scheibe neben dem Tablet, None = keine feste. Vorschlag beim Anlegen eines Turniers."""
    board = r.data.get("board")
    if board is not None:
        wanted_boards(board)
        other = con.execute("SELECT name FROM users WHERE board = ? AND id <> ?", (board, user_id)).fetchone()
        if other:
            raise ApiError(409, f"Scheibe {board} gehört schon zu „{other['name']}“. Bitte eine andere wählen oder dort zuerst ändern.")
    con.execute("UPDATE users SET board = ? WHERE id = ?", (board, user_id))


# Was die Wandtablets gerade zeigen und was ihnen geschickt wurde. Nur im Speicher: Nach einem Neustart melden sie sich von selbst wieder.
TABLET_SEEN, TABLET_SENT = 25, 120  # Sekunden: so lange gilt ein Tablet ohne neue Meldung als erreichbar, so lange wartet ein geschicktes Spiel
tablet_lock, tablet_seen, tablet_sent = threading.Lock(), {}, {}


def is_open(con, game):
    return bool(game) and con.execute("SELECT 1 FROM games WHERE id = ? AND status = 'open'", (game,)).fetchone() is not None


def tablet_state(con, tablet):
    """free, busy oder off, dazu das Spiel, das dort läuft oder gleich aufgeht."""
    now = time.time()
    with tablet_lock:
        (game, seen), (sent, at) = tablet_seen.get(tablet, (0, 0)), tablet_sent.get(tablet, (0, 0))
    if seen < now - TABLET_SEEN:
        return "off", None
    for x in (game, sent if at > now - TABLET_SENT else 0):
        if is_open(con, x):
            return "busy", x
    return "free", None


def tablets(con):
    return con.execute("SELECT id, name, board FROM users WHERE admin = ? AND inviter = ? AND active = 1 ORDER BY board IS NULL, board, name COLLATE NOCASE", TABLET).fetchall()


def api_tablets(r):
    """Wandtablets, an die man ein Spiel schicken kann."""
    with database() as con:
        out = []
        for t in tablets(con):
            state, game = tablet_state(con, t["id"])
            out.append({"id": t["id"], "name": t["name"], "board": t["board"], "state": state, "game": game})
        return {"tablets": out}


def api_game_send(r):
    """Ein laufendes Spiel an ein freies Wandtablet schicken. Es öffnet sich dort beim nächsten Nachfragen."""
    with database(write=True) as con:  # Schreibsperre: sonst könnten zwei Spiele zugleich an dasselbe Tablet gehen
        g = find_game(con, r)
        if not may_write(g, r.user):
            raise ApiError(403, "Schicken darf nur, wer in diesem Spiel auch eintragen darf.")
        tablet = next((t for t in tablets(con) if t["id"] == r.data.get("tablet")), None)
        if not tablet:
            raise ApiError(404, "Dieses Wandtablet gibt es nicht mehr.")
        if g["status"] != "open":
            raise ApiError(409, "Dieses Spiel ist schon beendet.")
        state, game = tablet_state(con, tablet["id"])
        if state == "off":
            raise ApiError(409, f"„{tablet['name']}“ ist gerade nicht erreichbar.")
        if state == "busy" and game != g["id"]:
            raise ApiError(409, f"„{tablet['name']}“ ist belegt, dort läuft schon ein Spiel.")
        con.execute("UPDATE games SET tablet = ? WHERE id = ?", (tablet["id"], g["id"]))  # ab jetzt darf dort eingetragen werden
        if state == "free":
            with tablet_lock:
                tablet_sent[tablet["id"]] = (g["id"], time.time())
    return {"name": tablet["name"]}


def api_tablet_cups(r):
    """Für das Wandtablet: sein Name, ein geschicktes Spiel und die mit ihm verknüpften Turniere, die gerade laufen können (das neueste zuerst).
    Es meldet dabei, welches Spiel es zeigt."""
    now, given = time.time(), r.query.get("spiel", "")
    since, shows, wanted = now - WATCH_HOURS * 3600, int(given) if re.fullmatch(r"[0-9]{1,15}", given) else 0, None
    with database() as con:
        if role_of(r.user) == "tablet":
            with tablet_lock:
                tablet_seen[r.user["id"]] = (shows, now)
                sent, at = tablet_sent.get(r.user["id"], (0, 0))
            if is_open(con, sent) and at > now - TABLET_SENT and not is_open(con, shows):
                wanted = sent
            elif sent:
                with tablet_lock:
                    if tablet_sent.get(r.user["id"]) == (sent, at):
                        del tablet_sent[r.user["id"]]
        cups = con.execute("SELECT * FROM tournaments t WHERE EXISTS (SELECT 1 FROM json_each(t.tablets) j WHERE j.value = ? AND j.key < t.boards) AND (created > ? OR EXISTS (SELECT 1 FROM games g WHERE g.tournament = t.id "
                           "AND g.updated > ?)) ORDER BY id DESC LIMIT 5", (r.user["id"], since, since)).fetchall()
        return {"name": r.user["name"], "open": wanted, "tournaments": [tournament_out(con, t, r.user) for t in cups]}


def api_tablet_create(r):
    name = text(r.data, "name", "Name", 30)
    username, hashed = f"tablet-{secrets.token_hex(4)}", hash_password(secrets.token_urlsafe(32))  # das Passwort kennt niemand
    with database(write=True) as con:
        user_id = con.execute("INSERT INTO users(username, name, password, admin, inviter, created) VALUES(?,?,?,?,?,?)",
                              (username, name, hashed, *TABLET, int(time.time()))).lastrowid
        save_tablet_board(con, r, user_id)
        link = tablet_link(con, name, user_id, r.user["id"])
    audit(r, "tablet_angelegt", name=name)
    return link


def api_tablet_connect(r):
    """Der Link verbindet genau ein Gerät. Ein früher verbundenes verliert dabei den Zugang."""
    with database(write=True) as con:
        row = find_invite(con, r.data, tablet=True)
        con.execute("DELETE FROM invites WHERE id = ?", (row["id"],))
        con.execute("DELETE FROM sessions WHERE user_id = ?", (row["user_id"],))
        r.start_session(con, row["user_id"], TABLET_STAY)
    audit(r, "tablet_verbunden", ziel=row["username"])
    return {}


# ---------- Gerät: Status und Sicherung ----------

def read_line(path):
    try:
        with open(path, encoding="utf-8") as file:
            return file.readline().strip("\0\n ")
    except (OSError, ValueError):
        return ""


def cpu_temperature():
    """Grad Celsius oder None, wenn das System keinen Prozessorfühler zeigt."""
    base = "/sys/class/thermal"
    for zone in sorted(os.listdir(base)) if os.path.isdir(base) else ():
        value = read_line(f"{base}/{zone}/temp")
        if read_line(f"{base}/{zone}/type") in ("cpu-thermal", "cpu_thermal", "x86_pkg_temp", "soc_thermal", "soc-thermal") and value.isdigit():
            return round(int(value) / 1000)
    return None


def memory():
    """(frei, gesamt) in Byte, (None, None) außerhalb von Linux."""
    found = {}
    try:
        with open("/proc/meminfo", encoding="ascii") as file:
            for line in file:
                key, value = line.split(":")
                found[key] = int(value.split()[0]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return found.get("MemAvailable"), found.get("MemTotal")


def lan_address():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 9))  # sendet nichts, zeigt nur die eigene Adresse im Netz
            return probe.getsockname()[0]
    except OSError:
        return "10.42.0.1" if WLAN["name"] else None  # nur das eigene WLAN


def api_device(r):
    disk, (free, total), uptime = shutil.disk_usage(DATA_DIR), memory(), read_line("/proc/uptime").split()
    with database() as con:
        saved = load_setting(con, "letzte_sicherung", None)
        playing = game_running(con)
    return {"model": read_line("/proc/device-tree/model") or None, "host": socket.gethostname(), "address": lan_address(), "port": PORT,
            "temperature": cpu_temperature(), "disk_free": disk.free, "disk_total": disk.total, "memory_free": free, "memory_total": total,
            "started": int(time.time() - float(uptime[0])) if uptime else None, "database": os.path.getsize(DB),
            "updated": int(os.path.getmtime(os.path.abspath(__file__))), "last_backup": saved, "restore": RESTORE_WEB,
            "power": POWER_WEB, "playing": playing, "wlan": WLAN if WLAN["name"] else None, "now": int(time.time())}


def same_file(path, digest):
    """Gleicht die Datei der Fassung bei GitHub? Verglichen wird mit deren Prüfsumme, Zeilenenden von Windows zählen nicht."""
    try:
        with open(path, "rb") as file:
            data = file.read()
    except OSError:
        return False
    return digest in (hashlib.sha1(b"blob %d\0" % len(d) + d).hexdigest() for d in (data, data.replace(b"\r\n", b"\n")))


def ask_github(path):
    request = urllib.request.Request(f"{UPDATE_API}/{path}", headers={"User-Agent": "dartsboard", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=8) as response:
        return json.loads(response.read(2_000_000))


def look_for_update():
    here = os.path.dirname(os.path.abspath(__file__))
    commit = ask_github("commits/main")["commit"]
    released = int(datetime.fromisoformat(commit["committer"]["date"].replace("Z", "+00:00")).timestamp())
    tree = commit["tree"]["sha"]
    if not re.fullmatch(r"[0-9a-f]{40,64}", tree):
        raise ValueError("unerwartete Antwort")
    places = {"server.py": os.path.join(here, "server.py"), **{f"deploy/{n}": f"/usr/local/sbin/{n}" for n in ("dartsboard-admin", "dartsboard-power", "dartsboard-wlan")}}
    changed = False
    for entry in ask_github(f"git/trees/{tree}?recursive=1")["tree"]:
        path = places.get(entry["path"])
        if re.fullmatch(r"static/[\w.-]+", entry["path"]):
            path = os.path.join(here, entry["path"])
        if path and entry["type"] == "blob" and not same_file(path, entry["sha"]):
            changed = True
    # Wer eine noch nicht veröffentlichte Fassung installiert hat, soll keine ältere angeboten bekommen
    return {"state": "new" if changed and released > os.path.getmtime(os.path.abspath(__file__)) else "current", "released": released}


update_lock, update_answer = threading.Lock(), {"until": 0, "result": None}


def api_update(r):
    """Gibt es eine neuere Fassung? Die Antwort gilt sechs Stunden, nach einem Fehler zehn Minuten."""
    if not UPDATE_CHECK:
        return {"state": "off"}
    with update_lock:
        if time.time() > update_answer["until"]:
            try:
                result, hours = look_for_update(), 6
            except (OSError, ValueError, KeyError, TypeError, AttributeError):  # kein Internet, GitHub antwortet nicht oder anders als erwartet
                result, hours = {"state": "unknown"}, 1 / 6
            update_answer.update(result=result, until=time.time() + hours * 3600)
        return update_answer["result"]


def game_running(con):
    return bool(con.execute("SELECT 1 FROM games WHERE status = 'open' AND updated > ?", (time.time() - 3600,)).fetchone())


def api_power(r):
    if not POWER_WEB:
        raise ApiError(403, "Neustart und Herunterfahren sind auf diesem Gerät ausgeschaltet.")
    action = r.data.get("action")
    if action not in ("reboot", "poweroff"):
        raise ApiError(400, "Ungültige Anfrage.")
    confirm_password(r, "Das Passwort stimmt nicht.")
    failed = ApiError(503, "Das Gerät reagiert nicht darauf. In der Konsole hilft: dartsboard-admin power ja")
    if not RUN_DIR:
        raise failed
    wish = os.path.join(RUN_DIR, "geraet")
    with open(wish + ".neu", "w", encoding="ascii") as file:
        file.write(action)
    os.replace(wish + ".neu", wish)
    audit(r, "geraet_" + action)
    for _ in range(30):  # der Helfer nimmt den Wunsch sofort weg
        time.sleep(0.1)
        if not os.path.exists(wish):
            return {}
    with contextlib.suppress(FileNotFoundError):
        os.remove(wish)
    raise failed


backup_lock = threading.Lock()
TEMP = "zwischenablage-"
# Zurückgespielte Tabellen, Eltern vor Kindern. Anmeldungen und Einladungen einer Sicherung gelten nie.
RESTORED = ("users", "players", "tournaments", "games", "requests", "pictures", "settings", "visits")
JSON_COLUMNS = {("games", "config"): dict, ("games", "events"): list, ("games", "result"): dict, ("tournaments", "config"): dict,
                ("tournaments", "players"): list, ("tournaments", "walkovers"): dict, ("settings", "value"): object,
                ("tournaments", "tablets"): list, ("tournaments", "writers"): (list, str), ("games", "writers"): (list, str), ("users", "rights"): list}
NOT_A_BACKUP = "Das ist keine gültige Sicherung von Dartsboard. Es wurde nichts geändert."


def api_backup(r):
    """Ganze Datenbank als Datei. Ohne Anmeldungen und offene Einladungen, damit sie niemandem Zugang verschafft."""
    confirm_password(r, "Das Passwort stimmt nicht.")
    if not backup_lock.acquire(blocking=False):
        raise ApiError(409, "Es wird gerade schon eine Sicherung erstellt. Bitte gleich noch einmal probieren.")
    try:
        # neben der Datenbank: /tmp liegt oft im Arbeitsspeicher
        with tempfile.TemporaryDirectory(prefix=TEMP, dir=DATA_DIR) as folder:
            path = os.path.join(folder, "sicherung.db")
            source, copy = sqlite3.connect(DB, timeout=10), sqlite3.connect(path, isolation_level=None)
            try:
                source.backup(copy)
                copy.execute("PRAGMA journal_mode=DELETE")
                copy.execute("DELETE FROM sessions")
                copy.execute("DELETE FROM invites")
                copy.execute("VACUUM")  # sonst stünden die gelöschten Zeilen noch in der Datei
            finally:
                source.close()
                copy.close()
            with open(path, "rb") as file:
                data = file.read()
    finally:
        backup_lock.release()
    with database(write=True) as con:
        save_setting(con, "letzte_sicherung", int(time.time()))
    audit(r, "sicherung_heruntergeladen")
    return Download(data)


def columns(con, table):
    return {row[1]: row[2] for row in con.execute(f"PRAGMA table_info({table})")}


def quoted(names):
    return ", ".join(f'"{name}"' for name in names)  # "match" ist in SQLite auch ein Schlüsselwort


def valid_row(table, kinds, row):
    """Die Datei kann von Hand verändert sein: Jeder Wert muss zu seiner Spalte passen."""
    for (name, kind), value in zip(kinds.items(), row):
        if value is not None and not isinstance(value, {"INTEGER": int, "TEXT": str, "BLOB": bytes}[kind]):
            return False
        if (table, name) == ("users", "rights") and value is None:
            continue
        if (table, name) in JSON_COLUMNS and not isinstance(json.loads(value), JSON_COLUMNS[table, name]):
            return False
    values = dict(zip(kinds, row))
    if "password" in values and not re.fullmatch(r"[0-9a-f]{32}\$[0-9a-f]{64}", values["password"]):
        return False
    if table == "users":
        return values["admin"] in (0, 1) and values["inviter"] in (-2, -1, 0, 1, 2)
    if table == "settings" and values["key"] == "farben":
        stored = json.loads(values["value"])
        return isinstance(stored, dict) and all(key in COLORS and isinstance(c, str) and re.fullmatch("#[0-9a-f]{6}", c) for key, c in stored.items())
    if table == "settings" and values["key"] == "animationen":
        return valid_effects(json.loads(values["value"]), older=True)
    if table == "settings" and values["key"] in ("app_symbol", "vereinslogo"):
        return isinstance(json.loads(values["value"]), dict)
    if table == "settings" and values["key"] == "vereinsheim":
        stored = json.loads(values["value"])
        return isinstance(stored, dict) and set(stored) == {key for key, _, _ in VENUE} and all(isinstance(v, str) for v in stored.values())
    if table == "visits":
        return bool(re.fullmatch(DAY, values["day"]) and re.fullmatch(CLOCK, values["clock"]) and re.fullmatch(r"[\w-]{22}", values["token"], re.ASCII))
    return True


def read_backup(path):
    """Datei prüfen und alle Zeilen lesen: {Tabelle: (Spalten, Zeilen)}. Übernommen werden nur Daten, nie der Aufbau der fremden Datei."""
    con = sqlite3.connect(path)
    try:
        con.execute("PRAGMA trusted_schema=OFF")
        parts = con.execute("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
        known = set(re.findall(r"CREATE TABLE IF NOT EXISTS (\w+)", SCHEMA))
        tables = {name for kind, name in parts if kind == "table"}
        if not {"users", "players", "games", "settings"} <= tables <= known or any(kind not in ("table", "index") for kind, _ in parts):
            raise ApiError(400, NOT_A_BACKUP)
        if con.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ApiError(400, NOT_A_BACKUP)
        con.close()
        init_db(path)  # ältere Sicherungen auf den heutigen Stand bringen
        con = sqlite3.connect(path)
        con.execute("PRAGMA trusted_schema=OFF")
        if con.execute("PRAGMA foreign_key_check").fetchone():
            raise ApiError(400, NOT_A_BACKUP)
        content = {}
        with database() as live:
            for table in RESTORED:
                kinds = columns(live, table)
                if set(columns(con, table)) - set(kinds):
                    raise ApiError(400, "Diese Sicherung stammt aus einer neueren Fassung von Dartsboard. Bitte zuerst das Programm aktualisieren.")
                rows = con.execute(f"SELECT {quoted(kinds)} FROM {table}").fetchall()
                if not all(valid_row(table, kinds, row) for row in rows):
                    raise ApiError(400, NOT_A_BACKUP)
                content[table] = list(kinds), rows
        content["numbers"] = con.execute("SELECT name, seq FROM sqlite_sequence").fetchall()
        return content
    except (sqlite3.Error, ValueError, TypeError, RecursionError, OverflowError):
        raise ApiError(400, NOT_A_BACKUP) from None
    finally:
        con.close()


def summary(con):
    count = lambda table: con.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
    return {"users": count("users"), "players": count("players"), "games": count("games"), "last": con.execute("SELECT max(started) FROM games").fetchone()[0]}


def api_restore(r):
    """Sicherung zurückspielen. Der Körper ist eine Zeile JSON {current, replace}, danach folgt die Datei.
    Ohne replace wird nur geprüft und gegenübergestellt."""
    if not RESTORE_WEB:
        raise ApiError(403, "Zurückspielen über die Webseite ist auf diesem Gerät ausgeschaltet.")
    length = r.body_length(MAX_RESTORE)
    if shutil.disk_usage(DATA_DIR).free < 4 * length + 2 * os.path.getsize(DB):
        raise ApiError(507, "Auf dem Gerät ist zu wenig Speicher frei.")
    if not backup_lock.acquire(blocking=False):
        raise ApiError(409, "Es läuft gerade schon eine Sicherung. Bitte gleich noch einmal probieren.")
    try:
        with tempfile.TemporaryDirectory(prefix=TEMP, dir=DATA_DIR) as folder:
            path = os.path.join(folder, "sicherung.db")
            head = r.rfile.readline(min(length, 4096))
            left = length - len(head)
            with open(path, "wb") as file:
                while left:
                    part = r.rfile.read(min(left, 65536))
                    if not part:
                        raise ApiError(400, "Die Datei ist nicht vollständig angekommen.")
                    file.write(part)
                    left -= len(part)
            r.data = r.parse(head)
            confirm_password(r, "Das Passwort stimmt nicht.")
            content = read_backup(path)
            names, users = content["users"]
            if not any(row[names.index("admin")] and row[names.index("active")] for row in users):
                raise ApiError(400, "In dieser Sicherung gibt es keinen Admin. Danach käme niemand mehr in die Verwaltung.")
            games, started = content["games"][1], content["games"][0].index("started")
            result = {"file": {"users": len(users), "players": len(content["players"][1]), "games": len(games),
                               "last": max((row[started] for row in games), default=None)}, "replaced": False}
            if r.data.get("replace") is not True:
                with database() as con:
                    return {**result, "now": summary(con)}
            replace_all(content)
    finally:
        backup_lock.release()
    audit(r, "sicherung_zurueckgespielt", spiele=len(games))
    return {**result, "replaced": True}


def replace_all(content):
    """Alles in einem Schritt ersetzen: Entweder klappt es ganz, oder es bleibt, wie es war."""
    with database(write=True) as con:
        if game_running(con):
            raise ApiError(409, "Gerade läuft noch ein Spiel. Bitte erst beenden oder abbrechen.")
        # Die Schreibsperre gilt schon, die Kopie enthält also genau den Stand, der gleich ersetzt wird
        kept = f"{DB}.web-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}"
        source, copy = sqlite3.connect(DB, timeout=10), sqlite3.connect(kept)
        try:
            source.backup(copy)
            copy.execute("PRAGMA journal_mode=DELETE")
        finally:
            source.close()
            copy.close()
        os.chmod(kept, 0o600)
        con.execute("PRAGMA defer_foreign_keys=ON")
        for table in ("sessions", "invites", *reversed(RESTORED)):
            con.execute(f"DELETE FROM {table}")
        for table in RESTORED:
            names, rows = content[table]
            con.executemany(f"INSERT INTO {table}({quoted(names)}) VALUES({', '.join('?' * len(names))})", rows)
        for table, number in content["numbers"]:  # Nummern gelöschter Spieler und Spiele nicht neu vergeben
            if table in RESTORED and isinstance(number, int):
                con.execute("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = ?", (number, table))
    # Nur die letzten fünf Kopien dieses Wegs behalten, sonst läuft der Speicher voll
    folder, start = os.path.split(DB + ".web-")
    for name in sorted(n for n in os.listdir(folder) if n.startswith(start))[:-5]:
        os.remove(os.path.join(folder, name))


# (Methode, Pfad, Funktion, wer darf: all, user = jeder Angemeldete, player = alle außer Zuschauern, inviter, host, admin)
ROUTES = [(m, re.compile(p), f, role) for m, p, f, role in (
    ("GET", r"/api/state", api_state, "all"),
    ("POST", r"/api/login", api_login, "all"),
    ("POST", r"/api/logout", api_logout, "user"),
    ("POST", r"/api/logout/others", api_logout_others, "user"),
    ("POST", r"/api/account", api_account, "user"),
    ("POST", r"/api/invite/check", api_invite_check, "all"),
    ("POST", r"/api/invite/accept", api_invite_accept, "all"),
    ("POST", r"/api/tablet/connect", api_tablet_connect, "all"),
    ("POST", r"/api/request/check", api_request_check, "all"),
    ("POST", r"/api/request", api_request, "all"),
    ("POST", r"/api/watch", api_watch, "all"),
    ("POST", r"/api/visit", api_visit, "all"),
    ("PUT", r"/api/admin/venue", api_venue_save, "admin"),
    ("POST", r"/api/admin/visits", api_visit_create, "visits"),
    ("PUT", r"/api/admin/visits/([0-9]{1,15})", api_visit_update, "visits"),
    ("DELETE", r"/api/admin/visits/([0-9]{1,15})", api_visit_delete, "visits"),
    ("POST", r"/api/admin/watch-key", api_watch_key_new, "watch"),
    ("PUT", r"/api/admin/watch-key", api_watch_key_days, "watch"),
    ("DELETE", r"/api/admin/watch-key", api_watch_key_off, "watch"),
    ("POST", r"/api/admin/screen-key", api_screen_key_new, "admin"),
    ("DELETE", r"/api/admin/screen-key", api_screen_key_off, "admin"),
    ("POST", r"/api/players", api_player_create, "players"),
    ("PUT", r"/api/players/([0-9]{1,15})", api_player_update, "player"),
    ("DELETE", r"/api/players/([0-9]{1,15})", api_player_delete, "player"),
    *((method, rf"/api/players/([0-9]{{1,15}})/{kind}", functools.partial(func, kind), "user" if method == "GET" else "player")
      for kind in ("photo", "logo") for method, func in (("GET", api_picture), ("PUT", api_picture_save), ("DELETE", api_picture_delete))),
    ("GET", r"/api/club-logo", api_club_logo, "all"),
    ("PUT", r"/api/admin/club-logo", api_club_logo_save, "admin"),
    ("DELETE", r"/api/admin/club-logo", api_club_logo_delete, "admin"),
    ("GET", r"/api/games", api_games, "user"),
    ("POST", r"/api/games", api_game_create, "player"),
    ("GET", r"/api/games/([0-9]{1,15})", api_game_get, "user"),
    ("PUT", r"/api/games/([0-9]{1,15})", api_game_save, "player"),
    ("PUT", r"/api/games/([0-9]{1,15})/correct", api_game_correct, "correct"),
    ("DELETE", r"/api/games/([0-9]{1,15})", api_game_delete, "player"),
    ("GET", r"/api/stats", api_stats, "user"),
    ("GET", r"/api/tournaments", api_tournaments, "user"),
    ("POST", r"/api/tournaments", api_tournament_create, "tournaments"),
    ("GET", r"/api/tournaments/([0-9]{1,15})", api_tournament_get, "user"),
    ("PUT", r"/api/tournaments/([0-9]{1,15})/walkover", api_walkover, "player"),
    ("PUT", r"/api/tournaments/([0-9]{1,15})/boards", api_tournament_boards, "player"),
    ("DELETE", r"/api/tournaments/([0-9]{1,15})", api_tournament_delete, "player"),
    ("GET", r"/api/admin", api_admin, "manage"),
    ("GET", r"/api/admin/device", api_device, "admin"),
    ("GET", r"/api/admin/update", api_update, "admin"),
    ("POST", r"/api/admin/backup", api_backup, "admin"),
    ("POST", r"/api/admin/restore", api_restore, "admin"),
    ("POST", r"/api/admin/power", api_power, "admin"),
    ("PUT", r"/api/admin/colors", api_colors_save, "admin"),
    ("PUT", r"/api/admin/effects", api_effects_save, "admin"),
    ("PUT", r"/api/admin/app-icon", api_icon_save, "admin"),
    ("POST", r"/api/admin/request-key", api_request_key_new, "admin"),
    ("DELETE", r"/api/admin/request-key", api_request_key_off, "admin"),
    ("POST", r"/api/admin/requests/([0-9]{1,15})/approve", api_request_approve, "invite"),
    ("DELETE", r"/api/admin/requests/([0-9]{1,15})", api_request_reject, "invite"),
    ("POST", r"/api/admin/tablets", api_tablet_create, "admin"),
    ("GET", r"/api/tablet/cups", api_tablet_cups, "user"),
    ("GET", r"/api/tablets", api_tablets, "player"),
    ("POST", r"/api/games/([0-9]{1,15})/tablet", api_game_send, "tablet"),
    ("GET", r"/api/writers", api_writers, "player"),
    ("PUT", r"/api/games/([0-9]{1,15})/writers", api_game_writers, "player"),
    ("PUT", r"/api/tournaments/([0-9]{1,15})/writers", api_tournament_writers, "player"),
    ("POST", r"/api/admin/invites", api_invite_create, "invite"),
    ("DELETE", r"/api/admin/invites/([0-9]{1,15})", api_invite_delete, "invite"),
    ("POST", r"/api/admin/invites/([0-9]{1,15})/renew", api_invite_renew, "invite"),
    ("PUT", r"/api/admin/users/([0-9]{1,15})", api_user_update, "admin"),
    ("DELETE", r"/api/admin/users/([0-9]{1,15})", api_user_delete, "admin"),
    ("POST", r"/api/admin/users/([0-9]{1,15})/logout", api_user_logout, "admin"),
    ("POST", r"/api/admin/users/([0-9]{1,15})/reset", api_user_reset, "admin"),
)]

# Mehr als das darf ein Wandtablet nicht schreiben, auch nicht sich abmelden
TABLET_WRITES = (api_player_create, api_game_create, api_game_save)

FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/board.js": ("board.js", "text/javascript; charset=utf-8"),
    "/engine.js": ("engine.js", "text/javascript; charset=utf-8"),
    "/tournament.js": ("tournament.js", "text/javascript; charset=utf-8"),
    "/theme.js": ("theme.js", "text/javascript; charset=utf-8"),
    "/sw.js": ("sw.js", "text/javascript; charset=utf-8"),
    "/stats.js": ("stats.js", "text/javascript; charset=utf-8"),
    "/qr.js": ("qr.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/icon.svg": ("icon.svg", "image/svg+xml"),
    "/app-icon.png": ("app-icon.png", "image/png"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
}


class Handler(BaseHTTPRequestHandler):
    server_version = "dartsboard"
    sys_version = ""
    timeout = 20

    def client_ip(self):
        peer = self.client_address[0]
        if peer in TRUSTED_PROXIES:
            # von rechts: der letzte Eintrag, der nicht vom Proxy selbst stammt
            for part in reversed(self.headers.get("X-Forwarded-For", "").split(",")):
                try:
                    ip = ipaddress.ip_address(part.strip())
                except ValueError:
                    continue
                if not ip.is_loopback and str(ip) not in TRUSTED_PROXIES:
                    return str(ip)
        return peer

    def set_cookie(self, value, max_age):
        https = self.client_address[0] in TRUSTED_PROXIES and self.headers.get("X-Forwarded-Proto") == "https"
        self.cookie = (f"{COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax"
                       + ("; Secure" if https else ""))

    def start_session(self, con, user_id, idle=None):
        token, idle = secrets.token_urlsafe(32), idle or (STAY if self.data.get("stay") in (True, "on") else SHORT)
        con.execute("DELETE FROM sessions WHERE expires < ?", (time.time(),))
        con.execute("INSERT INTO sessions(token, user_id, expires, idle) VALUES(?,?,?,?)",
                    (token_hash(token), user_id, int(time.time()) + idle, idle))
        con.execute("UPDATE users SET last_login = ? WHERE id = ?", (int(time.time()), user_id))
        self.set_cookie(token, idle)

    def keep_session(self):
        """Die Frist läuft ab der letzten Nutzung. Nicht jedes Mal schreiben, eine kleine Ungenauigkeit genügt."""
        now, idle = int(time.time()), self.user["idle"]
        if now + idle - self.user["expires"] > idle // 50:
            with database(write=True) as con:
                con.execute("UPDATE sessions SET expires = ? WHERE token = ?", (now + idle, self.session))
            self.set_cookie(self.token, idle)

    def load_user(self):
        self.user = self.session = self.token = None
        match = re.search(rf"(?:^|;\s*){COOKIE}=([\w-]+)", self.headers.get("Cookie", ""))
        if match:
            self.token, self.session = match[1], token_hash(match[1])
            with database() as con:
                self.user = con.execute("SELECT u.*, s.expires, s.idle, (SELECT id FROM players WHERE user_id = u.id) AS player FROM sessions s JOIN users u ON u.id = s.user_id "
                                        "WHERE s.token = ? AND s.expires > ? AND u.active = 1",
                                        (self.session, time.time())).fetchone()

    def body_length(self, limit):
        # Eigener Header: Fremde Webseiten können ihn nicht ohne Erlaubnis mitsenden (CSRF-Schutz).
        if self.headers.get("X-Darts") != "1":
            raise ApiError(403, "Anfrage abgelehnt.")
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "Ungültige Anfrage.") from None
        if not 0 <= length <= limit:
            raise ApiError(413, "Anfrage zu groß.")
        return length

    def parse(self, body):
        try:
            data = json.loads(body or b"{}")
        except (ValueError, RecursionError):
            raise ApiError(400, "Ungültige Anfrage.") from None
        if not isinstance(data, dict):
            raise ApiError(400, "Ungültige Anfrage.")
        return data

    def api(self, path, query):
        for method, pattern, func, role in ROUTES:
            match = pattern.fullmatch(path)
            if not match or method != self.command:
                continue
            self.query = {k: v[0] for k, v in parse_qs(query).items()}
            self.arg = int(match[1]) if match.groups() else None
            self.load_user()
            # Eine Sicherung liest api_restore selbst, sie ist zu groß für den Arbeitsspeicher
            self.data = {} if method == "GET" or func is api_restore else self.parse(self.rfile.read(self.body_length(MAX_BODY if self.user else 16384)))
            if role != "all" and not self.user:
                raise ApiError(401, "Bitte zuerst anmelden.")
            if role in ("player", *ROLE_RIGHTS["user"]) and role_of(self.user) == "viewer":
                raise ApiError(403, "Als Zuschauer kannst du nur zusehen. Zum Mitspielen gibt dir ein Admin eine andere Rolle.")
            if role != "all" and method != "GET" and role_of(self.user) == "tablet" and func not in TABLET_WRITES:
                raise ApiError(403, "Das geht am Wandtablet nicht. Bitte dafür das eigene Handy nehmen.")
            if role in RIGHTS and role not in rights_of(self.user):
                raise ApiError(403, f"{RIGHTS[role]} Das Recht dazu gibt dir ein Admin.")
            if role == "admin" and not self.user["admin"]:
                raise ApiError(403, "Das darf nur der Admin.")
            if role == "manage" and not set(MANAGE) & set(rights_of(self.user)):
                raise ApiError(403, "In die Verwaltung kommst du nur mit einem Recht, das dir ein Admin gibt.")
            # Als Nutzung zählen Eingaben und das Öffnen der Seite. Was eine offene Seite von selbst nachlädt, zählt nicht.
            if self.user and (func is api_state or method != "GET" and role != "all"):
                self.keep_session()
            return func(self)
        raise ApiError(404, "Nicht gefunden.")

    def handle_request(self):
        self.cookie = None
        url = urlsplit(self.path)
        if url.path.startswith("/api/"):
            try:
                status, result = 200, self.api(url.path, url.query)
            except ApiError as error:
                status, result = error.status, {"error": error.message, **error.extra}
            except OSError:
                raise
            except Exception as error:
                print(f"Fehler bei {self.command} {url.path}: {error!r}", file=sys.stderr, flush=True)
                status, result = 500, {"error": "Auf dem Server ist ein Fehler aufgetreten. Bitte später noch einmal probieren."}
            if isinstance(result, Download):
                self.reply(status, result.data, "application/octet-stream", "no-store")
                return
            if isinstance(result, Picture):
                self.reply(status, result.data, "image/png", "private, max-age=31536000, immutable")
                return
            self.reply(status, json.dumps(result, ensure_ascii=False).encode(), "application/json", "no-store")
        elif self.command == "GET" and url.path in FILES:
            name, mime = FILES[url.path]
            with open(os.path.join(STATIC, name), "rb") as file:
                body = file.read()
            if url.path in ("/", "/icon.svg", "/app-icon.png", "/manifest.webmanifest"):
                body = in_colors(url.path, body)
            self.reply(200, body, mime, "no-cache")
        else:
            self.reply(404, "Nicht gefunden".encode(), "text/plain; charset=utf-8", "no-store")

    do_GET = do_POST = do_PUT = do_DELETE = handle_request

    def reply(self, status, body, mime, cache):
        packed = len(body) > 1400 and not mime.startswith("image/png") and "gzip" in self.headers.get("Accept-Encoding", "")
        if packed:
            body = gzip.compress(body, 6)
        self.send_response(status)
        if packed:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
                         "connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
        if self.cookie:
            self.send_header("Set-Cookie", self.cookie)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def local_url():
    """Adresse für Links in der Konsole, wenn keine öffentliche Adresse eingestellt ist."""
    host = BIND
    if BIND in ("0.0.0.0", "::", ""):
        host = lan_address() or "<server>"
    return f"http://{f'[{host}]' if ':' in host else host}:{PORT}"


def main():
    init_db()
    command = sys.argv[1] if len(sys.argv) > 1 else "serve"
    if command == "serve":
        for name in os.listdir(DATA_DIR):  # Reste, falls beim letzten Mal der Strom ausfiel
            if name.startswith(TEMP):
                shutil.rmtree(os.path.join(DATA_DIR, name), ignore_errors=True)
        ThreadingHTTPServer.daemon_threads = True
        print(f"Dartsboard läuft auf {BIND}:{PORT}, Daten in {DATA_DIR}", flush=True)
        ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
    elif command == "admin-link":
        with database(write=True) as con:
            link = create_invite(con, "Admin", "admin")
        print((link["base"] or local_url()) + link["path"])
    elif command == "reset-link" and len(sys.argv) == 3:
        with database(write=True) as con:
            user = con.execute("SELECT * FROM users WHERE username = ?", (sys.argv[2].lower(),)).fetchone()
            if not user:
                sys.exit("Diesen Benutzernamen gibt es nicht.")
            link = create_invite(con, user["name"], user_id=user["id"])
        print((link["base"] or local_url()) + link["path"])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
