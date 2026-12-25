"""Test gegen eine eigene Instanz mit leerer Datenbank: python3 test_api.py"""
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

PORT = "3118"
HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "server.py")


def call(method, path, data=None, cookie="", header=True, ip=""):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/api/{path}", method=method,
                                 data=None if method == "GET" else json.dumps(data or {}).encode())
    if header:
        req.add_header("X-Darts", "1")
    if cookie:
        req.add_header("Cookie", cookie)
    if ip:
        req.add_header("X-Forwarded-For", ip)
    try:
        with urllib.request.urlopen(req) as res:
            return res.status, json.load(res), (res.headers["Set-Cookie"] or "").split(";")[0]
    except urllib.error.HTTPError as err:
        return err.code, json.load(err), ""


def expect(label, got, want):
    print("ok  " if got == want else "FEHLER", label, "" if got == want else f"{got!r} statt {want!r}")
    if got != want:
        sys.exit(1)


def accept(token, username, name):
    return call("POST", "invite/accept", {"token": token, "username": username, "name": name, "password": "test-passwort-1"})


def token(link):
    return link.strip().split("einladung=")[1]


def run(env):
    link = subprocess.check_output([sys.executable, SERVER, "admin-link"], env=env, text=True)
    status, _, admin = accept(token(link), "chef", "Chef")
    expect("Admin richtet Zugang ein", status, 200)
    expect("Link gilt nur einmal", accept(token(link), "zwei", "Zwei")[0], 404)
    me = call("GET", "state", cookie=admin)[1]
    expect("Zugang hat eigenen Spieler", me["user"]["player"], me["players"][0]["id"])
    for path in ("games", "stats", "admin"):
        expect(f"Ohne Anmeldung kein Zugriff auf {path}", call("GET", path)[0], 401)
    expect("Ohne Anmeldung keine Spielernamen", call("GET", "state")[1].keys(), {"user", "colors"})
    expect("Ohne eigenen Header abgelehnt", call("POST", "players", {"name": "X"}, admin, header=False)[0], 403)

    anna_id = call("POST", "players", {"name": "Anna"}, admin)[1]["id"]
    expect("Name doppelt", call("POST", "players", {"name": "anna"}, admin)[0], 409)
    expect("Umlaut doppelt", [call("POST", "players", {"name": n}, admin)[0] for n in ("Ömer", "ömer")], [200, 409])
    link = call("POST", "admin/invites", {"player": anna_id}, admin)[1]
    expect("Einladung nennt den Spieler", call("POST", "invite/check", {"token": token(link["path"])})[1]["name"], "Anna")
    status, _, anna = accept(token(link["path"]), "anna", "Anna")
    expect("Einladung übernimmt vorhandenen Spieler", call("GET", "state", cookie=anna)[1]["user"]["player"], anna_id)
    expect("Mitglied darf nicht einladen", call("POST", "admin/invites", {"name": "Y"}, anna)[0], 403)
    expect("Mitglied sieht Verwaltung nicht", call("GET", "admin", cookie=anna)[0], 403)

    uid = call("GET", "state", cookie=anna)[1]["user"]["id"]
    expect("Mitglied gibt sich das Recht nicht selbst", call("PUT", f"admin/users/{uid}", {"role": "inviter"}, anna)[0], 403)
    expect("Einladungsrecht geben", call("PUT", f"admin/users/{uid}", {"role": "inviter"}, admin)[0], 200)
    expect("Recht ist sichtbar", call("GET", "state", cookie=anna)[1]["user"]["inviter"], True)
    expect("Darf jetzt einladen", call("POST", "admin/invites", {"name": "Yusuf"}, anna)[0], 200)
    expect("Aber keine Admins", call("POST", "admin/invites", {"name": "Zoe", "role": "admin"}, anna)[0], 403)
    call("POST", "admin/invites", {"name": "Zoe", "role": "admin"}, admin)
    zoe = call("GET", "admin", cookie=admin)[1]["invites"][-1]["id"]
    expect("Admin-Einladung nicht erneuerbar", call("POST", f"admin/invites/{zoe}/renew", {}, anna)[0], 403)
    expect("Admin-Einladung nicht löschbar", call("DELETE", f"admin/invites/{zoe}", cookie=anna)[0], 403)
    seen = call("GET", "admin", cookie=anna)[1]
    expect("Sieht Einladungen, aber keine Zugänge", ([i["name"] for i in seen["invites"]], seen["users"]), (["Yusuf"], []))
    expect("Verwalten bleibt verboten", call("POST", f"admin/users/{uid}/reset", {}, anna)[0], 403)
    expect("Einladende vergeben keine Rollen", call("POST", "admin/invites", {"name": "Zoe", "role": "inviter"}, anna)[0], 403)
    expect("Unbekannte Rolle", call("PUT", f"admin/users/{uid}", {"role": "chef"}, admin)[0], 400)
    for role, rights in (("inviter", (False, True)), ("admin", (True, True)), ("user", (False, False))):
        link = call("POST", "admin/invites", {"name": f"Rolle {role}", "role": role}, admin)[1]
        cookie = accept(token(link["path"]), f"rolle-{role}", f"Rolle {role}")[2]
        me = call("GET", "state", cookie=cookie)[1]["user"]
        expect(f"Einladung mit Rolle {role}", (me["admin"], me["inviter"]), rights)
    foreign = call("POST", "players", {"name": "Fremd"}, admin)[1]["id"]
    expect("Fremden Spieler nicht einladbar", call("POST", "admin/invites", {"player": foreign}, anna)[0], 403)
    expect("Recht wieder nehmen", call("PUT", f"admin/users/{uid}", {"role": "user"}, admin)[0], 200)
    expect("Einladen wieder verboten", call("POST", "admin/invites", {"name": "Y"}, anna)[0], 403)

    bert = call("POST", "players", {"name": "Bert"}, admin)[1]["id"]
    expect("Fremden Spieler löschen verboten", call("DELETE", f"players/{bert}", cookie=anna)[0], 403)
    x01 = {"players": [anna_id, bert], "start": 501, "in": "single", "out": "double"}
    game = call("POST", "games", {"mode": "x01", "config": x01}, anna)[1]["id"]
    for label, mode, config in (
            ("Startwert", "x01", {**x01, "start": 500}), ("leer", "x01", {**x01, "players": []}),
            ("doppelt", "x01", {**x01, "players": [bert, bert]}), ("Spielart", "quatsch", x01),
            ("Cricketzahlen", "cricket", {"players": [bert], "numbers": [1, 2, 3, 4, 5, 21, 25], "random": True}),
            ("Fuchs allein", "fox", {"players": [bert], "fox": bert, "hits": 1, "lead": 2})):
        expect(f"Einstellungen geprüft: {label}", call("POST", "games", {"mode": mode, "config": config}, anna)[0], 400)
    expect("Unbekannter Spieler", call("POST", "games", {"mode": "x01", "config": {**x01, "players": [999]}}, anna)[0], 409)

    ask = lambda key, username, name="Cem": call("POST", "request", {
        "token": key, "username": username, "name": name, "password": "test-passwort-1"})
    expect("Anfragen anfangs abgeschaltet", ask("x", "cem")[0], 404)
    expect("QR-Code nur durch Admin", call("POST", "admin/request-key", {}, anna)[0], 403)
    call("POST", "admin/request-key", {}, admin)
    qr = lambda: call("GET", "admin", cookie=admin)[1]["request_link"]["path"].split("anfrage=")[1]
    old = qr()
    call("POST", "admin/request-key", {}, admin)
    expect("Alter QR-Code ungültig", ask(old, "cem")[0], 404)
    expect("Anfragen", [ask(qr(), "cem")[0], ask(qr(), "cem")[0], ask(qr(), "chef")[0]], [200, 409, 409])
    ask(qr(), "bert", "Bert")
    ask(qr(), "dora", "Dora")
    login = lambda username: call("POST", "login", {"username": username, "password": "test-passwort-1"})
    expect("Vor der Freigabe keine Anmeldung", login("cem")[0], 403)
    expect("Anzahl für Admin, nicht für Mitglied", [call("GET", "state", cookie=c)[1]["requests"] for c in (admin, anna)], [3, 0])
    ids = {q["name"]: q["id"] for q in call("GET", "admin", cookie=admin)[1]["requests"]}
    expect("Mitglied darf nicht freigeben", call("POST", f"admin/requests/{ids['Cem']}/approve", {}, anna)[0], 403)
    expect("Freigeben", call("POST", f"admin/requests/{ids['Cem']}/approve", {}, admin)[0], 200)
    status, _, cem = login("cem")
    expect("Anmeldung nach Freigabe mit eigenem Spieler", (status, call("GET", "state", cookie=cem)[1]["user"]["player"] is None), (200, False))
    expect("Spielername schon vorhanden", call("POST", f"admin/requests/{ids['Bert']}/approve", {}, admin)[0], 409)
    gast = call("POST", "players", {"name": "Bertl"}, admin)[1]["id"]
    expect("Vorhandenen Spieler übernehmen", call("POST", f"admin/requests/{ids['Bert']}/approve", {"player": gast, "role": "inviter"}, admin)[0], 200)
    expect("Freigabe mit Rolle", {u["name"]: u["role"] for u in call("GET", "admin", cookie=admin)[1]["users"]}["Bertl"], "inviter")
    expect("Zugang hat dessen Spieler", call("GET", "state", cookie=login("bert")[2])[1]["user"]["player"], gast)
    expect("Ablehnen", call("DELETE", f"admin/requests/{ids['Dora']}", cookie=admin)[0], 200)
    expect("Abgelehnt heißt keine Anmeldung", login("dora")[0], 401)
    call("DELETE", "admin/request-key", cookie=admin)
    expect("Abgeschaltet", call("GET", "admin", cookie=admin)[1]["request_link"], None)

    save = lambda rev, events, status="open", result=None: call(
        "PUT", f"games/{game}", {"rev": rev, "events": events, "status": status, "result": result or {}}, admin)
    expect("Würfe speichern", save(1, ["T20", "S5", "M", "=60"])[1], {"rev": 2})
    status, res, _ = save(1, ["T1"])
    expect("Veralteter Stand abgelehnt", (status, res["game"]["events"]), (409, ["T20", "S5", "M", "=60"]))
    for bad in ("T25", "S0", "S21", "=181", "x", 5, {"t": "add", "p": "1"}, {"t": "order", "o": [1, 1]}, {"t": "x"}):
        expect(f"Ungültiges Ereignis {bad}", save(2, [bad])[0], 400)
    expect("Unveränderter Stand kurz beantwortet", call("GET", f"games/{game}?rev=2", cookie=anna)[1], {"rev": 2, "same": True})
    expect("Spieler im laufenden Spiel nicht löschbar", call("DELETE", f"players/{bert}", cookie=admin)[0], 409)
    expect("Laufendes Spiel steht als offen in der Statistik", [g["status"] for g in call("GET", "stats", cookie=anna)[1]["games"]], ["open"])
    expect("Spiel beenden", save(2, ["T20"], "done", {"winners": [anna_id], "rows": [{"p": anna_id, "v": "fertig"}]})[0], 200)
    expect("Statistik enthält alle Würfe", call("GET", "stats", cookie=anna)[1]["games"][0]["events"], ["T20"])
    expect("Verlauf", call("GET", "games", cookie=anna)[1]["done"][0]["result"]["winners"], [anna_id])
    expect("Spieler löschen", call("DELETE", f"players/{bert}", cookie=admin)[0], 200)
    neu = call("POST", "players", {"name": "Bert"}, admin)[1]["id"]
    expect("Nummer wird nie neu vergeben", neu > bert, True)
    solo = {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": [anna_id]}}
    hers, his = (call("POST", "games", solo, who)[1]["id"] for who in (anna, admin))
    expect("Mitglied löscht kein fremdes Spiel", call("DELETE", f"games/{his}", cookie=anna)[0], 403)
    expect("Admin darf fremdes Spiel löschen", call("GET", f"games/{hers}", cookie=admin)[1]["mine"], True)
    stop = lambda one, rev, status, who: call("PUT", f"games/{one}", {"rev": rev, "events": [], "status": status, "result": {}}, who)[0]
    expect("Mitglied bricht kein fremdes Spiel ab", stop(his, 1, "aborted", anna), 403)
    expect("Mitglied darf mitschreiben", stop(his, 1, "open", anna), 200)
    expect("Eigenes Spiel abbrechen", stop(hers, 1, "aborted", anna), 200)
    expect("Eigenes Spiel wieder öffnen", stop(hers, 2, "open", anna), 200)
    expect("Admin bricht ab", stop(his, 2, "aborted", admin), 200)
    expect("Mitglied öffnet es nicht wieder", stop(his, 3, "open", anna), 403)
    expect("Admin bricht fremdes Spiel ab", call("PUT", f"games/{hers}", {"rev": 3, "events": [], "status": "aborted", "result": {}}, admin)[0], 200)
    for one in (hers, his):
        expect("Admin löscht Spiel", call("DELETE", f"games/{one}", cookie=admin)[0], 200)
    expect("Gelöschtes Spiel ist weg", call("GET", f"games/{hers}", cookie=anna)[0], 404)
    expect("Eigenes Spiel löschen", call("DELETE", f"games/{game}", cookie=anna)[0], 200)
    theirs = call("POST", "games", solo, admin)[1]["id"]
    expect("Mitglied darf beenden", stop(theirs, 1, "done", anna), 200)
    expect("Fremdes beendetes Spiel bleibt unverändert", [stop(theirs, 2, s, anna) for s in ("done", "open")], [403, 403])
    expect("Admin korrigiert beendetes Spiel", stop(theirs, 2, "open", admin), 200)
    call("DELETE", f"games/{theirs}", cookie=admin)

    cup = {"name": "Pokal", "kind": "ko", "mode": "x01", "config": {"start": 501, "in": "single", "out": "double"},
           "legs": 2, "third": True, "players": [anna_id, neu, gast]}
    for label, change in (("ein Spieler", {"players": [neu]}), ("Legs", {"legs": 6}), ("Legs als Bool", {"legs": True}), ("Art", {"kind": "x"}),
                          ("Training", {"mode": "clock"}), ("Startwert", {"config": {"start": 1}}), ("ohne Einstellungen", {"config": None})):
        expect(f"Turnier geprüft: {label}", call("POST", "tournaments", {**cup, **change}, anna)[0], 400)
    cup_id = call("POST", "tournaments", cup, anna)[1]["id"]
    leg = {"mode": "x01", "config": {**cup["config"], "players": [neu, gast]}, "tournament": cup_id, "match": "k0-1"}
    first = call("POST", "games", leg, admin)[1]["id"]
    expect("Zweites Gerät landet im selben Spiel", call("POST", "games", {**leg, "config": {**cup["config"], "players": [gast, neu]}}, anna)[1]["id"], first)
    expect("Fremder Spieler im Turnierspiel", call("POST", "games", {**leg, "config": {**cup["config"], "players": [neu, foreign]}}, admin)[0], 400)
    expect("Unbekannte Paarung", call("POST", "games", {**leg, "match": "x"}, admin)[0], 400)
    put = lambda events: call("PUT", f"games/{first}", {"rev": 1, "events": events, "status": "done", "result": {"winners": [neu], "rows": []}}, admin)
    expect("Keine Spielerwechsel im Turnierspiel", put([{"t": "rm", "p": gast}])[0], 400)
    put(["T20"])
    out = call("GET", f"tournaments/{cup_id}", cookie=anna)[1]
    expect("Turnier kennt das Ergebnis", [(g["match"], g["winners"]) for g in out["games"]], [("k0-1", [neu])])
    expect("Neues Leg ist ein neues Spiel", call("POST", "games", leg, admin)[1]["id"] > first, True)
    expect("Kampflos", call("PUT", f"tournaments/{cup_id}/walkover", {"match": "k0-1", "winner": gast}, anna)[1]["walkovers"], {"k0-1": gast})
    expect("Kampflos für Fremde", call("PUT", f"tournaments/{cup_id}/walkover", {"match": "k0-1", "winner": foreign}, anna)[0], 400)
    mitglied = call("POST", "admin/invites", {"name": "Zuschauer"}, admin)[1]["path"]
    other = accept(token(mitglied), "zuschauer", "Zuschauer")[2]
    expect("Kampflos nur durch Ersteller oder Admin",
           call("PUT", f"tournaments/{cup_id}/walkover", {"match": "k0-1", "winner": neu}, other)[0], 403)
    expect("Kampflos zurück", call("PUT", f"tournaments/{cup_id}/walkover", {"match": "k0-1", "winner": None}, anna)[1]["walkovers"], {})
    four = [anna_id, neu, gast, call("POST", "players", {"name": "Vierte"}, anna)[1]["id"]]
    for label, players in (("drei Spieler", four[:3]), ("ein Team", four[:2])):
        expect(f"Doppel geprüft: {label}", call("POST", "tournaments", {**cup, "doubles": True, "players": players}, anna)[0], 400)
    pairs = call("POST", "tournaments", {**cup, "doubles": True, "players": four}, anna)[1]["id"]
    double = lambda ids: call("POST", "games", {**leg, "tournament": pairs, "match": "k0-0", "config": {**cup["config"], "players": ids}}, anna)
    expect("Doppel mit halbem Team", double(four[:3])[0], 400)
    game = double([four[0], four[2], four[1], four[3]])[1]["id"]
    expect("Teams im Spiel", call("GET", f"games/{game}", cookie=anna)[1]["config"]["teams"], [four[:2], four[2:]])
    expect("Doppel bleibt Doppel", call("GET", f"tournaments/{pairs}", cookie=anna)[1]["doubles"], True)
    call("DELETE", f"games/{game}", cookie=anna)
    call("DELETE", f"tournaments/{pairs}", cookie=anna)
    colors = call("GET", "state")[1]["colors"]
    read = lambda path: urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}").read()
    standard = read("/app-icon.png")
    expect("Farben nur für Admins", call("PUT", "admin/colors", colors, anna)[0], 403)
    expect("App-Symbol nur für Admins", call("PUT", "admin/app-icon", {}, anna)[0], 403)
    for label, change in (("kein Farbcode", {"farbe": "red;}"}), ("fehlt", {"farbe": None}), ("unlesbar", {"dunkel_text": colors["dunkel_hintergrund"]})):
        expect(f"Farben geprüft: {label}", call("PUT", "admin/colors", {**colors, **change}, admin)[0], 400)
    version = call("PUT", "admin/colors", {**colors, "farbe": "#0D4A8F"}, admin)[1]["icon"]
    expect("Farbe für alle", call("GET", "state")[1]["colors"], {**colors, "farbe": "#0d4a8f"})
    expect("Farbe in Symbol und App", (b"#0d4a8f" in read("/icon.svg"), json.loads(read("/manifest.webmanifest"))["theme_color"]), (True, "#0d4a8f"))
    expect("Symbol fehlt noch, nur Admin erfährt es", [call("GET", "state", cookie=c)[1]["icon"] for c in (admin, anna)], [version, None])
    png = base64.b64encode(b"\x89PNG\r\n\x1a\nTest").decode()
    expect("Kein PNG", call("PUT", "admin/app-icon", {"version": version, "data": "PHN2Zz4="}, admin)[0], 400)
    expect("Symbol zu alten Farben", call("PUT", "admin/app-icon", {"version": "alt", "data": png}, admin)[0], 409)
    expect("Symbol speichern", call("PUT", "admin/app-icon", {"version": version, "data": png}, admin)[0], 200)
    expect("Neues Symbol", (read("/app-icon.png")[-4:], call("GET", "state", cookie=admin)[1]["icon"]), (b"Test", None))
    call("PUT", "admin/colors", colors, admin)
    expect("Zurück zur Vorgabe", read("/app-icon.png") == standard, True)
    expect("Turnier nur mit Anmeldung", call("GET", "tournaments")[0], 401)
    expect("Turnier löschen", call("DELETE", f"tournaments/{cup_id}", cookie=anna)[0], 200)
    expect("Spiele bleiben", [g["tournament"] for g in call("GET", "stats", cookie=anna)[1]["games"] if g["status"] != "open"], [None])

    uid = call("GET", "state", cookie=anna)[1]["user"]["id"]
    expect("Zugang löschen", call("DELETE", f"admin/users/{uid}", cookie=admin)[0], 200)
    expect("Sitzung endet", call("GET", "games", cookie=anna)[0], 401)
    expect("Spieler bleibt", anna_id in [p["id"] for p in call("GET", "state", cookie=admin)[1]["players"]], True)
    def invite(who, name, role="user"):
        return call("POST", "admin/invites", {"name": name, "role": role}, who)[1]["path"]

    def person(name, role):
        cookie = accept(token(invite(admin, name, role)), name.lower(), name)[2]
        return cookie, call("GET", "state", cookie=cookie)[1]["user"]["id"]

    for label, change in (("gesperrt", ("PUT", {"active": False})), ("herabgestuft", ("PUT", {"role": "inviter"})), ("gelöscht", ("DELETE", None))):
        boss, boss_id = person(f"Boss {label}".replace(" ", "-"), "admin")
        kept = invite(boss, f"Hintertür {label}", "admin")
        reset = call("POST", f"admin/users/{call('GET', 'state', cookie=admin)[1]['user']['id']}/reset", {}, boss)[1]["path"]
        call(change[0], f"admin/users/{boss_id}", change[1], admin)
        expect(f"Links eines Admins verfallen, wenn er {label} wird",
               [call("POST", "invite/check", {"token": token(x)})[0] for x in (kept, reset)], [404, 404])
    first_inviter, second_inviter = person("Ina", "inviter")[0], person("Ole", "inviter")[0]
    invite(first_inviter, "Gast von Ina")
    seen = [i for i in call("GET", "admin", cookie=second_inviter)[1]["invites"] if i["name"] == "Gast von Ina"][0]
    expect("Fremde Einladung weder erneuern noch zurückziehen",
           (seen["mine"], call("POST", f"admin/invites/{seen['id']}/renew", {}, second_inviter)[0],
            call("DELETE", f"admin/invites/{seen['id']}", cookie=second_inviter)[0]), (False, 403, 403))
    expect("Eigene Einladung zurückziehen", call("DELETE", f"admin/invites/{seen['id']}", cookie=first_inviter)[0], 200)

    codes = [call("POST", "login", {"username": "chef", "password": "falsch-falsch"})[0] for _ in range(11)]
    expect("Passwort raten wird gesperrt", codes, [401] * 10 + [429])
    expect("Von einer anderen Adresse bleibt die Anmeldung möglich",
           call("POST", "login", {"username": "chef", "password": "test-passwort-1"}, ip="198.51.100.7")[0], 200)
    spread = [call("POST", "login", {"username": "chef", "password": "falsch-falsch"}, ip=f"203.0.113.{i}")[0] for i in range(101)]
    expect("Verteiltes Raten wird auch gesperrt", spread[-1], 429)
    call("POST", "login", {"username": "x\nAUDIT gefaelscht", "password": "falsch-falsch"}, ip="198.51.100.8")
    time.sleep(0.2)
    with open(os.path.join(env["DATA_DIR"], "log"), encoding="utf-8") as log:
        lines = log.read().splitlines()
    expect("Keine gefälschten Protokollzeilen", [l for l in lines if l.startswith("AUDIT gefaelscht")], [])
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/") as res:
        home = res.read().decode()
        expect("Startseite", "Dartsboard" in home, True)
    # Der Service Worker muss genau die Dateien kennen, die die Seite braucht; eine falsche verhindert die Installation
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/sw.js") as res:
        expect("Service Worker", res.headers["Content-Type"].startswith("text/javascript"), True)
        files = re.findall(r"'(/[^']*)'", re.search(r"FILES = \[(.*?)\]", res.read().decode()).group(1))
    expect("Alles im Vorrat", sorted(set(re.findall(r'(?:src|href)="(/[^"]*)"', home)) - set(files)), [])
    for path in files:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}") as res:
            expect(f"Datei {path}", res.status, 200)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        env = {**os.environ, "DATA_DIR": folder, "PORT": PORT, "BIND": "127.0.0.1", "TRUSTED_PROXIES": "127.0.0.1"}
        log = open(os.path.join(folder, "log"), "w")
        server = subprocess.Popen([sys.executable, SERVER], env=env, stderr=log, stdout=subprocess.DEVNULL)
        try:
            time.sleep(1)
            run(env)
            print("Alle Tests bestanden.")
        finally:
            server.terminate()
            server.wait()
            log.close()
