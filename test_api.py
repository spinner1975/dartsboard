"""Test gegen eine eigene Instanz mit leerer Datenbank: python3 test_api.py"""
import base64
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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
    return call("POST", "invite/accept", {"token": token, "username": username, "name": name, "password": "Kuchen Regen Tor 7"})


def token(link):
    return link.strip().split("einladung=")[1]


def png(width=1, height=1, extra=b""):
    chunk = lambda name, body: len(body).to_bytes(4, "big") + name + body + zlib.crc32(name + body).to_bytes(4, "big")
    head = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 0, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(b"\0\0")) + chunk(b"IEND", b"") + extra


def run(env):
    os.environ["DATA_DIR"] = env["DATA_DIR"]
    sys.path.insert(0, os.path.dirname(os.path.abspath(SERVER)))
    from server import easy_to_guess
    who = ("Anna", "Beispiel", "Hammer", "DC Musterstadt", "anna.b")
    for bad in ("123456789012", "abcdefghijkl", "qwertzuiopü1", "aaaaaaaaaaaa", "121212121212", "abc1abc1abc1", "Passwort1234", "P@ssw0rt2024!",
                "Dartsboard180", "Sommer2026!!", "passwortpasswort", "AnnaBeispiel1", "Musterstadt99!", "4nn4Beispiel!", "Hammer-Hammer1"):
        expect(f"Leicht zu erraten: {bad}", easy_to_guess(bad, who), True)
    for good in ("Kuchen Regen Tor 7", "Tasse Wolke Fahrrad Nebel", "Sommer Wolke Tasse", "xK9#vQ2m!pLw", "Anna mag blaue Fahrräder", "83920174651938", "4f0e2c1a-9b7d-4c3e"):
        expect(f"Gutes Passwort: {good}", easy_to_guess(good, who), False)
    link = subprocess.check_output([sys.executable, SERVER, "admin-link"], env=env, text=True)
    status, _, admin = accept(token(link), "chef", "Chef")
    expect("Admin richtet Zugang ein", status, 200)
    expect("Link gilt nur einmal", accept(token(link), "zwei", "Zwei")[0], 404)
    me = call("GET", "state", cookie=admin)[1]
    expect("Zugang hat eigenen Spieler", me["user"]["player"], me["players"][0]["id"])
    for path in ("games", "stats", "admin"):
        expect(f"Ohne Anmeldung kein Zugriff auf {path}", call("GET", path)[0], 401)
    expect("Ohne Anmeldung keine Spielernamen", call("GET", "state")[1].keys(), {"user", "colors", "club"})
    expect("Ohne eigenen Header abgelehnt", call("POST", "players", {"name": "X"}, admin, header=False)[0], 403)

    anna_id = call("POST", "players", {"name": "Anna"}, admin)[1]["id"]
    expect("Name doppelt", call("POST", "players", {"name": "anna"}, admin)[0], 409)
    expect("Umlaut doppelt", [call("POST", "players", {"name": n}, admin)[0] for n in ("Ömer", "ömer")], [200, 409])
    outdated = call("POST", "admin/invites", {"player": anna_id}, admin)[1]
    link = call("POST", "admin/invites", {"player": anna_id}, admin)[1]
    expect("Neue Einladung ersetzt die alte desselben Spielers", call("POST", "invite/check", {"token": token(outdated["path"])})[0], 404)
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
        "token": key, "username": username, "name": name, "password": "Kuchen Regen Tor 7"})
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
    login = lambda username: call("POST", "login", {"username": username, "password": "Kuchen Regen Tor 7"})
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

    def sql(query, *values):
        con = sqlite3.connect(os.path.join(env["DATA_DIR"], "dartsboard.db"))
        rows = con.execute(query, values).fetchall()
        con.commit()
        con.close()
        return rows

    save = lambda rev, events, status="open", result=None: call(
        "PUT", f"games/{game}", {"rev": rev, "events": events, "status": status, "result": result or {}}, admin)
    expect("Würfe speichern", save(1, ["T20", "S5", "M", "=60"])[1], {"rev": 2, "mine": True, "writes": True})
    status, res, _ = save(1, ["T1"])
    expect("Veralteter Stand abgelehnt", (status, res["game"]["events"]), (409, ["T20", "S5", "M", "=60"]))
    for bad in ("T25", "S0", "S21", "=181", "x", 5, {"t": "add", "p": "1"}, {"t": "order", "o": [1, 1]}, {"t": "x"}, {"t": "swap", "p": 1}):
        expect(f"Ungültiges Ereignis {bad}", save(2, [bad])[0], 400)
    expect("Unveränderter Stand kurz beantwortet", call("GET", f"games/{game}?rev=2", cookie=anna)[1], {"rev": 2, "same": True, "writes": True, "board_name": None, "effects": {"feuerwerk": True, "fruehstueck": True, "lolli": True, "madhouse": True}})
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
    expect("Mitglied trägt in fremdes Spiel nichts ein", stop(his, 1, "open", anna), 403)
    writers = lambda path, wanted, who=admin: call("PUT", f"{path}/writers", {"writers": wanted}, who)[0]
    expect("Schreiber bestimmt nur der Ersteller", writers(f"games/{his}", [uid], anna), 403)
    expect("Schreiber geprüft", [writers(f"games/{his}", w) for w in ("alle", [99999], [uid, uid], ["1"], [True], None)], [400] * 6)
    expect("Schreiber bestimmen", (writers(f"games/{his}", [uid]), call("GET", f"games/{his}", cookie=admin)[1]["writers"], "writers" in call("GET", f"games/{his}", cookie=anna)[1]), (200, [uid], False))
    expect("Schreiber darf eintragen", stop(his, 1, "open", anna), 200)
    expect("Und nicht den Startspieler tauschen", call("PUT", f"games/{his}", {"rev": 2, "events": [{"t": "swap"}], "status": "open", "result": {}}, anna)[0], 403)
    expect("Aber keine Spieler ändern", call("PUT", f"games/{his}", {"rev": 2, "events": [{"t": "add", "p": neu}], "status": "open", "result": {}}, anna)[0], 403)
    expect("Eigenes Spiel abbrechen", stop(hers, 1, "aborted", anna), 200)
    expect("Eigenes Spiel wieder öffnen", stop(hers, 2, "open", anna), 200)
    expect("Admin bricht ab", stop(his, 2, "aborted", admin), 200)
    expect("Mitglied öffnet es nicht wieder", stop(his, 3, "open", anna), 403)
    expect("Admin bricht fremdes Spiel ab", call("PUT", f"games/{hers}", {"rev": 3, "events": [], "status": "aborted", "result": {}}, admin)[0], 200)
    for one in (hers, his):
        expect("Admin löscht Spiel", call("DELETE", f"games/{one}", cookie=admin)[0], 200)
    expect("Gelöschtes Spiel ist weg", call("GET", f"games/{hers}", cookie=anna)[0], 404)
    expect("Eigenes Spiel löschen", call("DELETE", f"games/{game}", cookie=anna)[0], 200)
    theirs = call("POST", "games", {**solo, "writers": "players"}, admin)[1]["id"]
    expect("Alle Mitspieler: nur wer mitspielt", [call("GET", f"games/{theirs}", cookie=who)[1]["writes"] for who in (anna, cem, admin)], [True, False, True])
    expect("Schreiber beendet und korrigiert gleich danach", [stop(theirs, 1, "done", anna), stop(theirs, 2, "done", anna)], [200, 200])
    age = lambda one: sql("UPDATE games SET updated = updated - 601 WHERE id = ?", one)
    age(theirs)
    expect("Nach 10 Minuten bleibt es unverändert", [stop(theirs, 3, s, anna) for s in ("done", "open")], [403, 403])
    expect("Admin korrigiert beendetes Spiel", stop(theirs, 3, "open", admin), 200)
    call("DELETE", f"games/{theirs}", cookie=admin)

    trio = call("POST", "games", {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": [anna_id, neu, gast]}, "writers": [uid]}, admin)[1]["id"]
    save = lambda rev, events, status, who: call("PUT", f"games/{trio}", {"rev": rev, "events": events, "status": status, "result": {}}, who)[0]
    save(1, ["T20"], "done", admin)
    age(trio)
    expect("Mitglied ändert beendetes Spiel nicht", [save(2, e, "open", anna) for e in ([], ["T20", "S1"], ["S1", {"t": "on"}], ["T20", {"t": "on", "p": 1}])], [403, 403, 403, 400])
    expect("Mitglied spielt um die Plätze weiter", [save(2, ["T20", {"t": "on"}, "S1"], "open", anna), save(3, ["T20", {"t": "on"}, "S1", {"t": "end"}], "done", anna)], [200, 200])
    age(trio)
    expect("Aber nur einmal", save(4, ["T20", {"t": "on"}, "S1", {"t": "end"}, {"t": "on"}], "open", anna), 403)
    call("DELETE", f"games/{trio}", cookie=admin)
    for mode, config, allowed in (("cricket", {"numbers": [20, 19, 18, 17, 16, 15, 25], "random": False}, 200), ("shanghai", {"rounds": 7}, 403)):
        trio = call("POST", "games", {"mode": mode, "config": {**config, "players": [anna_id, neu, gast]}, "writers": [uid]}, admin)[1]["id"]
        save(1, ["T20"], "done", admin)
        age(trio)
        expect(f"Um die Plätze weiter bei {mode}", save(2, ["T20", {"t": "on"}], "open", anna), allowed)
        call("DELETE", f"games/{trio}", cookie=admin)
    cup = {"name": "Pokal", "kind": "ko", "mode": "x01", "config": {"start": 501, "in": "single", "out": "double"},
           "legs": 2, "third": True, "players": [anna_id, neu, gast]}
    for label, change in (("ein Spieler", {"players": [neu]}), ("Legs", {"legs": 6}), ("Legs als Bool", {"legs": True}), ("Art", {"kind": "x"}),
                          ("Training", {"mode": "clock"}), ("Startwert", {"config": {"start": 1}}), ("ohne Einstellungen", {"config": None})):
        expect(f"Turnier geprüft: {label}", call("POST", "tournaments", {**cup, **change}, anna)[0], 400)
    cup_id = call("POST", "tournaments", cup, anna)[1]["id"]
    # Zuschauer-Link: ohne Anmeldung, nur ansehen
    look = lambda key, **more: call("POST", "watch", {"token": key, **more})
    expect("Zuschauen anfangs abgeschaltet", [look(k)[0] for k in ("", "x", None)], [404] * 3)
    expect("Zuschauer-Link nur durch Admin", [call(m, "admin/watch-key", {} if m == "POST" else None, who)[0] for m in ("POST", "DELETE") for who in (anna, None)], [403, 401, 403, 401])
    expect("Gültigkeit geprüft", [call("POST", "admin/watch-key", {"days": d}, admin)[0] for d in (2, -1, "7", True, None)], [400] * 5)
    expect("Dauer ändern nur bei gültigem Link", call("PUT", "admin/watch-key", {"days": 7}, admin)[0], 409)
    call("POST", "admin/watch-key", {}, admin)
    link = lambda: call("GET", "admin", cookie=admin)[1]["watch_link"]["path"].split("zuschauen=")[1]
    first_key = link()
    twins = [call("POST", "players", {"name": "Tom", "last": last, "nick": nick, "club": "Geheimclub"}, admin)[1]["id"] for last, nick in (("Adler", ""), ("Brandt", ""), ("Geheimname", "Blitz"))]
    seen = call("POST", "games", {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": twins}}, admin)[1]["id"]
    status, view, _ = look(first_key)
    shown = [g for g in view["games"] if g["id"] == seen]
    expect("Zuschauer sieht das laufende Spiel", (status, len(shown), shown[0]["events"]), (200, 1, []))
    expect("Zuschauer sieht das Turnier", [t["id"] for t in view["tournaments"]], [cup_id])
    expect("Nur Spitzname, Vorname, Anfangsbuchstabe", [view["names"][str(p)] for p in twins], ["Tom A.", "Tom B.", "Blitz"])
    expect("Nichts Internes für Zuschauer", ([w for w in ("Geheim", "Adler", "username", "created_by", "mine", "password") if w in json.dumps(view)], sorted(view)),
           ([], ["effects", "games", "names", "tournaments", "version"]))
    expect("Unverändert kurz beantwortet", look(first_key, version=view["version"])[1], {"same": True})
    save = lambda rev, status: call("PUT", f"games/{seen}", {"rev": rev, "events": ["T20"], "status": status, "result": {}}, admin)
    ids = lambda: [g["id"] for g in look(link())[1]["games"]]
    save(1, "done")
    expect("Beendetes Spiel bleibt kurz stehen", seen in ids(), True)
    again = call("POST", "games", {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": twins[:2]}}, admin)[1]["id"]
    expect("Nächstes Spiel löst es ab", (seen in ids(), again in ids()), (False, True))
    expect("Zuschauer kommt an nichts anderes", [call(m, p, d)[0] for m, p, d in (("GET", f"games/{again}", None), ("PUT", f"games/{again}", {"token": first_key}), ("GET", "stats", None), ("GET", "tournaments", None))], [401] * 4)
    left = lambda: round((call("GET", "admin", cookie=admin)[1]["watch_link"]["until"] - time.time()) / 86400, 2)
    expect("Gilt ohne Angabe einen Tag", left(), 1)
    call("PUT", "admin/watch-key", {"days": 7}, admin)
    expect("Verlängert, Link bleibt", (left(), link() == first_key), (7, True))
    def expire(until):
        con = sqlite3.connect(os.path.join(env["DATA_DIR"], "dartsboard.db"))
        con.execute("UPDATE settings SET value = ? WHERE key = 'zuschauer_bis'", (str(int(until)),))
        con.commit()
        con.close()
    expire(time.time() - 1)
    expect("Abgelaufen", (look(first_key)[0], call("GET", "admin", cookie=admin)[1]["watch_link"], call("PUT", "admin/watch-key", {"days": 7}, admin)[0]), (404, None, 409))
    call("POST", "admin/watch-key", {"days": 0}, admin)
    expect("Admin gibt unbegrenzt frei", (call("GET", "admin", cookie=admin)[1]["watch_link"]["until"], look(link())[0]), (0, 200))
    # Bildschirm im Vereinsheim: eigener dauerhafter Link, nur vom Admin
    beamer = lambda key, **more: call("POST", "watch", {"token": key, "screen": True, **more})
    expect("Bildschirm-Link anfangs aus", (beamer("x")[0], beamer(None)[0], call("POST", "watch", {"screen": True}, admin)[0]), (404, 404, 404))
    call("POST", "admin/screen-key", {}, admin)
    wall = lambda: call("GET", "admin", cookie=admin)[1]["screen_link"]["path"].split("bildschirm=")[1]
    first_wall = wall()
    status, view, _ = beamer(first_wall)
    last = [g for g in view["recent"] if g["id"] == seen]
    expect("Bildschirm zeigt auch letzte Ergebnisse", (status, len(last), len(view["recent"]) <= 6, bool(view["app"])), (200, 1, True, True))
    expect("Bildschirm kennt die Animationen", view["effects"], {"feuerwerk": True, "fruehstueck": True, "lolli": True, "madhouse": True})
    expect("Bildschirm zeigt nur Kurznamen", ([w for w in ("Geheim", "Adler", "username", "created_by", "mine") if w in json.dumps(view)], view["names"][str(twins[2])]), ([], "Blitz"))
    expect("Bildschirm unverändert kurz beantwortet", beamer(first_wall, version=view["version"])[1], {"same": True})
    call("POST", "admin/watch-key", {}, admin)
    expect("Links sind nicht vertauschbar", (look(first_wall)[0], beamer(link())[0]), (404, 404))
    expect("Zuschauer-Link ohne letzte Ergebnisse", [key in look(link())[1] for key in ("recent", "app")], [False, False])
    call("DELETE", "admin/watch-key", cookie=admin)
    expect("Bildschirm unabhängig vom Zuschauer-Link", beamer(first_wall)[0], 200)
    call("POST", "admin/screen-key", {}, admin)
    expect("Neuer Bildschirm-Link sperrt den alten", (beamer(first_wall)[0], beamer(wall())[0]), (404, 200))
    first_wall = wall()
    call("POST", "admin/watch-key", {}, admin)
    expect("Neuer Link sperrt den alten", (look(first_key)[0], look(link())[0]), (404, 200))
    last_key = link()
    call("DELETE", "admin/watch-key", cookie=admin)
    expect("Abgeschaltet", (look(last_key)[0], call("GET", "admin", cookie=admin)[1]["watch_link"]), (404, None))
    # Rolle Zuschauer: angemeldet, aber nur ansehen
    made = call("POST", "admin/invites", {"name": "Zoe", "last": "Zusch", "role": "viewer"}, admin)[1]
    expect("Einladung sagt, dass es nur ums Zuschauen geht", call("POST", "invite/check", {"token": token(made["path"])})[1]["viewer"], True)
    zoe = accept(token(made["path"]), "zoe", "Zoe Zusch")[2]
    state = call("GET", "state", cookie=zoe)[1]
    expect("Zuschauer ist kein Spieler", (state["user"]["viewer"], state["user"]["inviter"], state["user"]["host"], state["user"]["player"], [p for p in state["players"] if p["name"] == "Zoe Zusch" or p["mine"]]), (True, False, False, None, []))
    expect("Zuschauer sieht alles an", [call(*w, cookie=zoe)[0] for w in (("GET", "games"), ("GET", f"games/{again}"), ("GET", "stats"), ("GET", "tournaments"), ("GET", f"tournaments/{cup_id}"), ("POST", "watch", {}))], [200] * 6)
    expect("Zuschauen ohne Link nur angemeldet", call("POST", "watch", {})[0], 404)
    x = {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": twins}}
    expect("Zuschauer ändert nichts", [call(m, p, d, zoe)[0] for m, p, d in (
        ("POST", "players", {"name": "Neu"}), ("PUT", f"players/{twins[0]}", {"name": "Neu"}), ("DELETE", f"players/{twins[0]}", None),
        ("PUT", f"players/{twins[0]}/photo", {}), ("DELETE", f"players/{twins[0]}/logo", None), ("POST", "games", x),
        ("PUT", f"games/{again}", {"rev": 1, "events": ["T20"], "status": "open", "result": {}}), ("DELETE", f"games/{again}", None),
        ("POST", "tournaments", cup), ("PUT", f"tournaments/{cup_id}/walkover", {}), ("PUT", f"tournaments/{cup_id}/boards", {"boards": 2}), ("DELETE", f"tournaments/{cup_id}", None),
        ("GET", "admin", None), ("POST", "admin/invites", {"name": "Q"}), ("POST", "admin/watch-key", {}), ("DELETE", "admin/watch-key", None), ("POST", "admin/request-key", {}), ("POST", "admin/screen-key", {}))], [403] * 18)
    uid_of = lambda name: next(u["id"] for u in call("GET", "admin", cookie=admin)[1]["users"] if u["username"] == name)
    call("PUT", f"admin/users/{uid_of('zoe')}", {"role": "user"}, admin)
    state = call("GET", "state", cookie=zoe)[1]
    expect("Wird Benutzer und damit Spieler", (state["user"]["viewer"], [(p["name"], p["last"], p["mine"]) for p in state["players"] if p["id"] == state["user"]["player"]]), (False, [("Zoe Zusch", "Zusch", True)]))
    own = call("POST", "games", x, zoe)[1]["id"]
    call("PUT", f"admin/users/{uid_of('zoe')}", {"role": "viewer"}, admin)
    expect("Wieder Zuschauer: Spieler bleibt, eigenes Spiel ist zu", (call("GET", "state", cookie=zoe)[1]["user"]["player"] is None, call("GET", f"games/{own}", cookie=zoe)[1]["mine"], call("DELETE", f"games/{own}", cookie=zoe)[0]), (False, False, 403))
    # Rolle "host": einladen und Zuschauer-Link
    hugo = accept(token(call("POST", "admin/invites", {"name": "Hugo", "role": "host"}, admin)[1]["path"]), "hugo", "Hugo")[2]
    expect("Host schaltet, verlängert und beendet den Link", [call(m, "admin/watch-key", {"days": 7}, hugo)[0] for m in ("POST", "PUT", "DELETE", "POST")], [200] * 4)
    expect("Host höchstens eine Woche", [call(m, "admin/watch-key", {"days": d}, hugo)[0] for m in ("POST", "PUT") for d in (1, 7, 30, 0)], [200, 200, 403, 403] * 2)
    view = call("GET", "admin", cookie=hugo)[1]
    expect("Host sieht den Link, aber keine Zugänge", (bool(view["watch_link"]), view["users"]), (True, []))
    expect("Bildschirm-Link nur für Admins", (view["screen_link"], [call(m, "admin/screen-key", {}, hugo)[0] for m in ("POST", "DELETE")]), (None, [403, 403]))
    call("DELETE", "admin/screen-key", cookie=admin)
    expect("Bildschirm-Link abgeschaltet", (beamer(first_wall)[0], call("GET", "admin", cookie=admin)[1]["screen_link"]), (404, None))
    expect("Host lädt Zuschauer und Benutzer ein, mehr nicht", [call("POST", "admin/invites", {"name": f"H {role}", "role": role}, hugo)[0] for role in ("viewer", "user", "inviter", "host", "admin")], [200, 200, 403, 403, 403])
    expect("Host verwaltet sonst nichts", [call("POST", "admin/request-key", {}, hugo)[0], call("PUT", f"admin/users/{uid_of('zoe')}", {"role": "user"}, hugo)[0]], [403, 403])
    call("PUT", f"admin/users/{uid_of('hugo')}", {"role": "inviter"}, admin)
    expect("Nur einladen: Link nicht sichtbar, nicht änderbar", (call("GET", "admin", cookie=hugo)[1]["watch_link"], call("DELETE", "admin/watch-key", cookie=hugo)[0]), (None, 403))
    expect("Herabgestuft verfallen die Einladungen", [i for i in call("GET", "admin", cookie=admin)[1]["invites"] if i["name"].startswith("H ")], [])
    call("DELETE", "admin/watch-key", cookie=admin)
    for one in (seen, again, own):
        call("DELETE", f"games/{one}", cookie=admin)
    for name in ("zoe", "hugo"):
        call("DELETE", f"admin/users/{uid_of(name)}", cookie=admin)
    for one in twins:
        call("DELETE", f"players/{one}", cookie=admin)
    leg = {"mode": "x01", "config": {**cup["config"], "players": [neu, gast]}, "tournament": cup_id, "match": "k0-1"}
    first = call("POST", "games", leg, admin)[1]["id"]
    expect("Zweites Gerät landet im selben Spiel", call("POST", "games", {**leg, "config": {**cup["config"], "players": [gast, neu]}}, anna)[1]["id"], first)
    expect("Fremder Spieler im Turnierspiel", call("POST", "games", {**leg, "config": {**cup["config"], "players": [neu, foreign]}}, admin)[0], 400)
    expect("Unbekannte Paarung", call("POST", "games", {**leg, "match": "x"}, admin)[0], 400)
    put = lambda events: call("PUT", f"games/{first}", {"rev": 1, "events": events, "status": "done", "result": {"winners": [neu], "rows": []}}, admin)
    expect("Kein Startspielertausch im Turnierspiel", put([{"t": "swap"}])[0], 400)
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
    for boards in (0, 9, True, "2"):
        expect(f"Scheiben geprüft: {boards!r}", call("POST", "tournaments", {**cup, "boards": boards}, anna)[0], 400)
    crowd = [anna_id, neu, gast, call("POST", "players", {"name": "Scheibe"}, anna)[1]["id"]]
    many = call("POST", "tournaments", {**cup, "kind": "league", "boards": 2, "players": crowd}, anna)[1]["id"]
    def on_board(a, b, board):
        return call("POST", "games", {**leg, "tournament": many, "match": f"l{min(a, b)}-{max(a, b)}", "board": board, "config": {**cup["config"], "players": [a, b]}}, anna)
    expect("Scheibe muss es geben", [on_board(crowd[0], crowd[1], b)[0] for b in (None, 0, 3, True)], [400] * 4)
    one = on_board(crowd[0], crowd[1], 1)[1]["id"]
    expect("Scheibe steht im Spiel", call("GET", f"games/{one}", cookie=anna)[1]["board"], 1)
    expect("Zweites Gerät landet im selben Spiel, auch von einer anderen Scheibe", on_board(crowd[0], crowd[1], 2)[1]["id"], one)
    expect("Scheibe belegt", on_board(crowd[2], crowd[3], 1)[0], 409)
    expect("Spieler wirft schon woanders", on_board(crowd[0], crowd[2], 2)[0], 409)
    two = on_board(crowd[2], crowd[3], 2)
    expect("Zwei Spiele gleichzeitig", two[0], 200)
    boards = lambda n, cookie: call("PUT", f"tournaments/{many}/boards", {"boards": n}, cookie)
    expect("Scheiben ändern nur Ersteller oder Admin", boards(3, other)[0], 403)
    expect("Belegte Scheibe bleibt", boards(1, anna)[0], 409)
    call("DELETE", f"games/{two[1]['id']}", cookie=anna)
    expect("Scheiben ändern", (boards(1, anna)[1]["boards"], boards(4, admin)[1]["boards"]), (1, 4))
    call("DELETE", f"games/{one}", cookie=anna)
    call("DELETE", f"tournaments/{many}", cookie=anna)
    get = lambda pid: next(p for p in call("GET", "state", cookie=admin)[1]["players"] if p["id"] == pid)
    lena = call("POST", "players", {"name": " Lena ", "last": "van  Dyk", "club": "DC Muster"}, admin)[1]["id"]
    parts = lambda pid: tuple(get(pid)[k] for k in ("name", "first", "last", "club"))
    expect("Vorname, Nachname und Verein", parts(lena), ("Lena van Dyk", "Lena", "van Dyk", "DC Muster"))
    expect("Gleicher Vorname geht, gleicher ganzer Name nicht",
           [call("POST", "players", {"name": "Lena", "last": x}, admin)[0] for x in ("Anders", "VAN DYK")], [200, 409])
    call("PUT", f"players/{lena}", {"name": "Lena"}, admin)
    expect("Nachname und Verein sind freiwillig", parts(lena), ("Lena", "Lena", "", ""))
    expect("Zu langer Verein", call("PUT", f"players/{lena}", {"name": "Lena", "club": "x" * 41}, admin)[0], 400)
    call("PUT", f"players/{lena}", {"name": "Lena", "nick": "Hammer"}, admin)
    expect("Spitzname", (get(lena)["nick"], get(lena)["name"]), ("Hammer", "Lena"))
    expect("Spitzname nur einmal, auch nicht als Name", [call("POST", "players", {"name": n, "nick": k}, admin)[0]
           for n, k in (("Uwe", "hammer"), ("Hammer", ""), ("Uwe", "Lena"))], [409] * 3)
    expect("Eigenen Spitznamen behalten", call("PUT", f"players/{lena}", {"name": "Lena", "nick": "Hammer", "club": "DC"}, admin)[0], 200)
    expect("Zu langer Spitzname", call("PUT", f"players/{lena}", {"name": "Lena", "nick": "x" * 21}, admin)[0], 400)
    linked = call("POST", "admin/invites", {"player": lena}, admin)[1]["path"]
    expect("Einladung kennt den Spitznamen", call("POST", "invite/check", {"token": token(linked)})[1]["nick"], "Hammer")
    home = lambda pid: get(pid)["home"]
    expect("Eigener Verein ist erst einmal aus", home(lena), False)
    call("PUT", f"players/{lena}", {"name": "Lena", "nick": "Hammer", "home": "on"}, admin)
    expect("Haken für den eigenen Verein", home(lena), True)
    linked = call("POST", "admin/invites", {"player": lena}, admin)[1]["path"]
    expect("Einladung kennt den Haken", call("POST", "invite/check", {"token": token(linked)})[1]["home"], True)
    call("PUT", f"players/{lena}", {"name": "Lena", "nick": "Hammer"}, admin)
    expect("Haken wieder weg", home(lena), False)
    expect("Neuer Spieler mit Haken", home(call("POST", "players", {"name": "Haken", "home": True}, admin)[1]["id"]), True)
    pia = call("POST", "admin/invites", {"name": "Pia", "last": "Probe"}, admin)[1]["path"]
    expect("Einladung füllt beide Namen vor", [call("POST", "invite/check", {"token": token(pia)})[1][k] for k in ("name", "last")], ["Pia", "Probe"])
    cookie = call("POST", "invite/accept", {"token": token(pia), "username": "pia", "name": "Pia", "last": "Probe", "club": "DC Pia", "home": "on", "password": "Kuchen Regen Tor 7"})[2]
    pia_id = call("GET", "state", cookie=cookie)[1]["user"]["player"]
    expect("Haken aus der Einladung", home(pia_id), True)
    expect("Angaben aus der Einladung", parts(pia_id), ("Pia Probe", "Pia", "Probe", "DC Pia"))
    call("POST", "account", {"name": "Pia", "last": "Neu", "club": "", "username": "pia", "current": "Kuchen Regen Tor 7"}, cookie)
    expect("Eigene Angaben ändern", (parts(pia_id), call("GET", "state", cookie=cookie)[1]["user"]["name"]), (("Pia Neu", "Pia", "Neu", ""), "Pia Neu"))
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
    both, only = {"feuerwerk": True, "fruehstueck": True, "lolli": True, "madhouse": True}, {"feuerwerk": False, "fruehstueck": True, "lolli": True, "madhouse": True}
    expect("Animationen nur für Admins", call("PUT", "admin/effects", only, anna)[0], 403)
    for bad in ({"feuerwerk": False}, {**both, "x": True}, {**both, "feuerwerk": 1}):
        expect(f"Animationen geprüft {bad}", call("PUT", "admin/effects", bad, admin)[0], 400)
    expect("Animationen ab Werk an", call("GET", "admin", cookie=admin)[1]["effects"], both)
    call("PUT", "admin/effects", only, admin)
    any_game = call("GET", "stats", cookie=admin)[1]["games"][0]["id"]
    expect("Feuerwerk aus gilt im Spiel", (call("GET", f"games/{any_game}", cookie=anna)[1]["effects"], call("GET", "admin", cookie=admin)[1]["effects"]), (only, only))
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
    expect("Farbe schon in der ausgelieferten Seite", b'name="theme-color" content="#0d4a8f"' in read("/"), True)
    expect("Symbol fehlt noch, nur Admin erfährt es", [call("GET", "state", cookie=c)[1]["icon"] for c in (admin, anna)], [version, None])
    icon = base64.b64encode(png(extra=b"Test")).decode()
    expect("Kein PNG", call("PUT", "admin/app-icon", {"version": version, "data": "PHN2Zz4="}, admin)[0], 400)
    expect("Symbol zu alten Farben", call("PUT", "admin/app-icon", {"version": "alt", "data": icon}, admin)[0], 409)
    expect("Symbol speichern", call("PUT", "admin/app-icon", {"version": version, "data": icon}, admin)[0], 200)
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

    # Bilder: je Spieler ein Profilbild und ein Vereinslogo, dazu das Logo der Seite
    def fetch(path, cookie=""):
        try:
            with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{PORT}/api/{path}", headers={"Cookie": cookie})) as res:
                return res.status, res.headers["Content-Type"], res.read()
        except urllib.error.HTTPError as err:
            return err.code, None, None

    b64 = lambda data: {"data": base64.b64encode(data).decode()}
    mia, mia_id = person("Mia", "user")
    own = call("GET", "state", cookie=mia)[1]["user"]["player"]
    entry = lambda: next(p for p in call("GET", "state", cookie=admin)[1]["players"] if p["id"] == own)
    expect("Anfangs keine Bilder", (entry()["photo"], entry()["logo"]), (None, None))
    expect("Eigene Bilder speichern", [call("PUT", f"players/{own}/{kind}", b64(png()), mia)[0] for kind in ("photo", "logo")], [200, 200])
    first = entry()["photo"]
    expect("Neues Bild ersetzt das alte", (call("PUT", f"players/{own}/photo", b64(png(2, 1)), mia)[0], entry()["photo"] != first), (200, True))
    expect("Bild abrufen", fetch(f"players/{own}/photo", mia), (200, "image/png", png(2, 1)))
    expect("Bild ohne Anmeldung gesperrt", fetch(f"players/{own}/photo")[0], 401)
    other = person("Kai", "user")[0]
    expect("Fremde Bilder nicht ändern", (call("PUT", f"players/{own}/photo", b64(png()), other)[0],
                                          call("DELETE", f"players/{own}/logo", cookie=other)[0]), (403, 403))
    expect("Admin darf Bilder entfernen", (call("DELETE", f"players/{own}/logo", cookie=admin)[0], entry()["logo"]), (200, None))
    for label, bad in (("kein PNG", b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>" + b" " * 40), ("zu groß", png(extra=b"x" * 190_000)),
                       ("zu viele Pixel", png(20000, 20000)), ("leer", b"")):
        expect(f"Bild abgelehnt: {label}", call("PUT", f"players/{own}/photo", b64(bad), mia)[0], 400)
    expect("Bild abgelehnt: kein Base64", call("PUT", f"players/{own}/photo", {"data": 5}, mia)[0], 400)
    expect("Unbekannte Bildart", call("PUT", f"players/{own}/banner", b64(png()), mia)[0], 404)
    guest = call("POST", "players", {"name": "Gast mit Bild"}, mia)[1]["id"]
    expect("Bild für selbst angelegten Spieler", call("PUT", f"players/{guest}/photo", b64(png()), mia)[0], 200)
    call("DELETE", f"players/{guest}", cookie=mia)
    expect("Mit dem Spieler verschwindet sein Bild", fetch(f"players/{guest}/photo", admin)[0], 404)
    expect("Vereinslogo nur durch Admin", call("PUT", "admin/club-logo", b64(png()), mia)[0], 403)
    expect("Kein Vereinslogo", fetch("club-logo")[0], 404)
    expect("Vereinslogo speichern", call("PUT", "admin/club-logo", b64(png()), admin)[0], 200)
    expect("Vereinslogo auch auf der Anmeldeseite", (fetch("club-logo")[0], bool(call("GET", "state")[1]["club"])), (200, True))
    expect("Vereinslogo entfernen", (call("DELETE", "admin/club-logo", cookie=admin)[0], call("GET", "state")[1]["club"]), (200, None))

    # Passwortregeln in allen Wegen: Einladung, Anfrage, Konto, neues Passwort per Link
    fresh = invite(admin, "Nora", "user")
    join = lambda pw, **more: call("POST", "invite/accept", {"token": token(fresh), "username": "nora", "name": "Nora", "password": pw, **more})[0]
    expect("Zu kurz, zu einfach, Vereinsname", [join("Kuchen Tor7"), join("Passwort1234"), join("Musterstadt12", club="DC Musterstadt")], [400] * 3)
    expect("Einladung gilt nach abgelehntem Passwort weiter", join("Kuchen Regen Tor 7"), 200)
    before = time.time()
    status, answer, nora = call("POST", "login", {"username": "nora", "password": "Kuchen Regen Tor 7"})
    expect("Gutes Passwort: kein Hinweis", (status, answer), (200, {"renew": False}))
    seen_at = next(u["last_login"] for u in call("GET", "admin", cookie=admin)[1]["users"] if u["username"] == "nora")
    expect("Letzte Anmeldung gemerkt", 0 <= seen_at - int(before) <= 5, True)
    from server import hash_password, outdated
    expect("Alte Passwörter erkannt", [outdated(p, who) for p in ("kurz-xK9#v", "Passwort1234", "AnnaBeispiel1", "Tasse Wolke Fahrrad Nebel")], [True, True, True, False])
    def store_password(password):
        con = sqlite3.connect(os.path.join(env["DATA_DIR"], "dartsboard.db"))
        con.execute("UPDATE users SET password = ? WHERE username = 'nora'", (hash_password(password),))
        con.commit()
        con.close()
    store_password("altes-xK9#")
    expect("Altes Passwort: Anmeldung geht, mit Hinweis", call("POST", "login", {"username": "nora", "password": "altes-xK9#"})[:2], (200, {"renew": True}))
    expect("Falsches Passwort: kein Hinweis", "renew" in call("POST", "login", {"username": "nora", "password": "falsch"})[1], False)
    store_password("Kuchen Regen Tor 7")
    change = lambda pw: call("POST", "account", {"name": "Nora", "username": "nora", "current": "Kuchen Regen Tor 7", "password": pw}, nora)[0]
    expect("Passwort ändern", [change("Sommer2026!!"), change("Lampe Teich Brot 4")], [400, 200])
    nora_id = call("GET", "state", cookie=nora)[1]["user"]["id"]
    reset = token(call("POST", f"admin/users/{nora_id}/reset", {}, admin)[1]["path"])
    expect("Link für neues Passwort", [call("POST", "invite/accept", {"token": reset, "password": pw})[0] for pw in ("Nora-Nora-123", "Kuchen Regen Tor 7")], [400, 200])

    # Angemeldet bleiben, Frist ab der letzten Nutzung, überall abmelden
    login = lambda **more: call("POST", "login", {"username": "nora", "password": "Kuchen Regen Tor 7", **more})[2]
    key = lambda cookie: hashlib.sha256(cookie.split("=")[1].encode()).hexdigest()
    hours = lambda cookie: round((sql("SELECT expires FROM sessions WHERE token = ?", key(cookie))[0][0] - time.time()) / 3600, 1)
    age = lambda cookie, left: sql("UPDATE sessions SET expires = ? WHERE token = ?", int(time.time() + left * 3600), key(cookie))
    own, shared = login(stay="on"), login()
    expect("Mit Haken 30 Tage, ohne 4 Stunden", (hours(own), hours(shared)), (720, 4))
    age(own, 48)
    age(shared, 1)
    expect("Nachladen zählt nicht als Nutzung", (call("GET", "games", cookie=shared)[2], hours(shared)), ("", 1))
    expect("Eingabe verlängert, auch das Cookie", (call("POST", "players", {"name": "Fristtest"}, shared)[2], hours(shared)), (shared, 4))
    expect("Öffnen verlängert, auch das Cookie", (call("GET", "state", cookie=own)[2], hours(own)), (own, 720))
    age(shared, -1)
    expect("Nach Ablauf abgemeldet", (call("GET", "state", cookie=shared)[1]["user"], call("POST", "players", {"name": "Zuspät"}, shared)[0]), (None, 401))
    call("POST", "logout/others", {}, own)  # aus früheren Schritten
    shared = login()
    expect("Andere Geräte abmelden", (call("POST", "logout/others", {}, own)[1], call("GET", "games", cookie=own)[0], call("GET", "games", cookie=shared)[0]), ({"count": 1}, 200, 401))
    logins = lambda: next(u["logins"] for u in call("GET", "admin", cookie=admin)[1]["users"] if u["username"] == "nora")
    admin_id = call("GET", "state", cookie=admin)[1]["user"]["id"]
    expect("Admin sieht offene Anmeldungen", logins(), 1)
    expect("Überall abmelden nur durch Admin", [call("POST", f"admin/users/{who}/logout", {}, by)[0] for who, by in ((admin_id, own), (nora_id, None), (admin_id, admin))], [403, 401, 400])
    expect("Admin meldet Benutzer überall ab", (call("POST", f"admin/users/{nora_id}/logout", {}, admin)[1], call("GET", "games", cookie=own)[0], logins()), ({"count": 1}, 401, 0))

    # Funktionen per Haken, Schreiber im Turnier
    link = call("POST", "admin/invites", {"name": "Rita", "role": "user", "rights": ["games", "watch"]}, admin)[1]
    rita = accept(token(link["path"]), "rita", "Rita")[2]
    me = lambda who: call("GET", "state", cookie=who)[1]["user"]
    rita_id, rita_player = me(rita)["id"], me(rita)["player"]
    expect("Haken aus der Einladung gelten", (me(rita)["rights"], me(rita)["host"], me(rita)["inviter"]), (["games", "watch"], True, False))
    solo = {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": [rita_player]}}
    mini = {"name": "Schreibercup", "kind": "ko", "mode": "x01", "config": {"start": 301, "in": "single", "out": "double"}, "legs": 1, "boards": 1, "players": [rita_player, call("POST", "players", {"name": "Rolf"}, admin)[1]["id"]]}
    tries = lambda who: [call(m, p, d, who)[0] for m, p, d in (("POST", "players", {"name": "Neu"}), ("POST", "tournaments", mini), ("POST", "admin/invites", {"name": "Q"}), ("POST", "admin/visits", {}), ("POST", "games/1/tablet", {}))]
    expect("Ohne Haken gesperrt", tries(rita), [403] * 5)
    view = call("GET", "admin", cookie=rita)[1]
    expect("Verwaltung zeigt nur das Erlaubte", (view["users"], view["invites"], view["requests"], view["request_link"], view["visits"]), ([], [], [], None, []))
    give = lambda rights, who=admin, role="user": call("PUT", f"admin/users/{rita_id}", {"role": role, "rights": rights}, who)[0]
    expect("Haken geprüft, nur durch Admin", (give(["quatsch"]), give("games"), give([1]), give(["games"], rita)), (400, 400, 400, 403))
    expect("Spiele anlegen ohne Haken gesperrt", (give([]), call("POST", "games", solo, rita)[0], call("GET", "games", cookie=rita)[0], call("GET", "admin", cookie=rita)[0]), (200, 403, 200, 403))
    expect("Zuschauer und Admin haben keine eigenen Haken", (give(["games"], role="viewer"), me(rita)["rights"], give([], role="admin"), len(me(rita)["rights"])), (200, [], 200, 8))
    expect("Ohne Angabe gilt die Vorlage der Rolle", (give(None), me(rita)["rights"]), (200, ["games", "tournaments", "players", "tablet"]))
    # Aufnahme korrigieren: mit dem Haken auch in fremden, alten Spielen
    old_id = call("POST", "games", {"mode": "x01", "config": {**solo["config"], "players": [rita_player]}}, admin)[1]["id"]
    ended = {"winners": [rita_player], "rows": []}
    call("PUT", f"games/{old_id}", {"rev": 1, "events": ["=180", "=81", "=40/1"], "status": "done", "result": ended}, admin)
    sql("UPDATE games SET updated = 1000 WHERE id = ?", old_id)
    fixed = lambda who=None, **more: call("PUT", f"games/{old_id}/correct", {"rev": 2, "events": ["=180", "=81", "=40/2"], "status": "done", "result": ended, **more}, who or rita)
    expect("Korrigieren ohne Haken gesperrt", (fixed()[0], call("PUT", f"games/{old_id}/correct", {})[0]), (403, 401))
    give(["correct"])
    expect("Korrektur geprüft", [fixed(**bad)[0] for bad in ({"rev": 1}, {"status": "aborted"}, {"events": ["=999"]}, {"events": [{"t": "add", "p": 1}, "=60"]}, {"result": 5})], [409, 400, 400, 400, 400])
    expect("Mit Haken fremdes altes Spiel korrigiert", (fixed()[0], call("GET", f"games/{old_id}", cookie=rita)[1]["events"], sql("SELECT updated FROM games WHERE id = ?", old_id)[0][0]), (200, ["=180", "=81", "=40/2"], 1000))
    expect("Korrektur öffnet das Spiel wieder", (fixed(admin, rev=3, events=["=180", "=80"], status="open", result={})[0], call("GET", f"games/{old_id}", cookie=rita)[1]["status"]), (200, "open"))
    call("DELETE", f"games/{old_id}", cookie=admin)
    give(["games", "invite"])
    expect("Einladende vergeben keine Haken", (call("POST", "admin/invites", {"name": "Q", "rights": ["watch"]}, rita)[0], call("POST", "admin/invites", {"name": "Haken-Q"}, rita)[0]), (403, 200))
    give(["games"])
    expect("Haken weg, Einladungslinks verfallen", [i for i in call("GET", "admin", cookie=admin)[1]["invites"] if i["name"] == "Haken-Q"], [])
    mini_id = call("POST", "tournaments", mini, admin)[1]["id"]
    leg = {**solo, "config": {**solo["config"], "players": mini["players"]}, "tournament": mini_id, "match": "k0-0"}
    set_writers = lambda wanted, who=admin: call("PUT", f"tournaments/{mini_id}/writers", {"writers": wanted}, who)[0]
    cup_flags = lambda: [call("GET", f"tournaments/{mini_id}", cookie=rita)[1][k] for k in ("writes", "writers", "owner")]
    expect("Fremdes Turnier: Starten gesperrt", (call("POST", "games", leg, rita)[0], cup_flags(), set_writers([rita_id], rita)), (403, [False, [], me(admin)["name"]], 403))
    expect("Alle Mitspieler", (set_writers("players"), cup_flags()[:2]), (200, [False, "players"]))
    started = call("POST", "games", leg, rita)[1]["id"]
    put = lambda rev, status="open", who=rita: call("PUT", f"games/{started}", {"rev": rev, "events": ["T20"], "status": status, "result": {}}, who)[0]
    expect("Mitspieler startet und trägt ein, bricht aber nicht ab und löscht nicht", (put(1), put(2, "aborted"), call("DELETE", f"games/{started}", cookie=rita)[0], call("GET", f"games/{started}", cookie=rita)[1]["mine"]), (200, 403, 403, False))
    expect("Schreiber im Spiel eines Turniers nicht einzeln", call("PUT", f"games/{started}/writers", {"writers": []}, admin)[0], 409)
    expect("Erlaubnis zurückgenommen gilt sofort", (set_writers([]), put(2)), (200, 403))
    expect("Ausgewählte Person", (set_writers([rita_id]), cup_flags()[:2], put(2)), (200, [True, []], 200))
    expect("Auswählbar sind Benutzer, keine Admins", [p["name"] for p in call("GET", "writers", cookie=admin)[1]["people"] if p["name"] in ("Rita", me(admin)["name"])], ["Rita"])
    call("DELETE", f"admin/users/{rita_id}", cookie=admin)
    expect("Gelöschter Zugang verschwindet aus den Schreibern", call("GET", f"tournaments/{mini_id}", cookie=admin)[1]["writers"], [])
    for path in (f"games/{started}", f"tournaments/{mini_id}", *(f"players/{x}" for x in mini["players"])):
        expect(f"Schreiber aufräumen {path.split('/')[0]}", call("DELETE", path, cookie=admin)[0], 200)

    # Wandtablet: ein Gerät ohne Passwort, an dem alle spielen
    expect("Tablet anlegen nur durch Admin", [call("POST", "admin/tablets", {"name": "Scheibe 1"}, who)[0] for who in (None, login())], [401, 403])
    link = call("POST", "admin/tablets", {"name": "Scheibe 1"}, admin)[1]
    key1 = link["path"].split("#tablet=")[1]
    expect("Tablet-Link setzt kein Passwort", (call("POST", "invite/check", {"token": key1})[0], call("POST", "invite/accept", {"token": key1, "password": "Kuchen Regen Tor 7"})[0]), (404, 404))
    other = token(call("POST", f"admin/users/{nora_id}/reset", {}, admin)[1]["path"])
    expect("Anderer Link verbindet kein Tablet", call("POST", "tablet/connect", {"token": other})[0], 404)
    status, _, tablet = call("POST", "tablet/connect", {"token": key1})
    expect("Tablet verbunden, Link gilt nur einmal", (status, call("POST", "tablet/connect", {"token": key1})[0], hours(tablet)), (200, 404, 87600))
    state = call("GET", "state", cookie=tablet)[1]
    expect("Tablet ist kein Spieler und kein Admin", [state["user"][k] for k in ("tablet", "player", "admin", "inviter", "host", "viewer")] + [any(p["name"] == "Scheibe 1" for p in state["players"])], [True, None, False, False, False, False, False])
    tablet_id = state["user"]["id"]
    guest = call("POST", "players", {"name": "Tabletgast"}, tablet)
    guest_id = guest[1]["id"]
    expect("Gast anlegen, aber nicht ändern oder löschen", (guest[0], [p["mine"] for p in guest[1]["players"] if p["id"] == guest_id], call("PUT", f"players/{guest_id}", {"name": "Weg"}, tablet)[0], call("DELETE", f"players/{guest_id}", cookie=tablet)[0]), (200, [False], 403, 403))
    expect("Am Tablet gesperrt", [call(m, p, d, tablet)[0] for m, p, d in (
        ("GET", "admin", None), ("GET", "admin/device", None), ("POST", "admin/invites", {"name": "Y"}), ("POST", "admin/tablets", {"name": "Y"}), ("POST", "logout", {}), ("POST", "logout/others", {}),
        ("POST", "account", {"name": "Y", "username": "ypsilon"}), ("POST", "tournaments", {}), ("PUT", f"players/{guest_id}/photo", {}), ("POST", "admin/watch-key", {}))], [403] * 10)
    config = {"players": [guest_id], "start": 301, "in": "single", "out": "double"}
    new_game = lambda who: call("POST", "games", {"mode": "x01", "config": config}, who)[1]["id"]
    save = lambda game, stand, who=tablet: call("PUT", f"games/{game}", {"rev": call("GET", f"games/{game}", cookie=who)[1]["rev"], "events": [], "status": stand}, who)
    own_game, foreign_game = new_game(tablet), new_game(admin)
    expect("Fremdes Spiel am Tablet nur ansehen", (call("GET", f"games/{foreign_game}", cookie=tablet)[1]["writes"], save(foreign_game, "open")[0]), (False, 403))
    sql("UPDATE games SET tablet = ? WHERE id = ?", tablet_id, foreign_game)
    flags = lambda game: [call("GET", f"games/{game}", cookie=tablet)[1][k] for k in ("mine", "deletable")]
    expect("Freies Spiel nennt das Tablet, an dem es läuft", [call("GET", f"games/{x}", cookie=admin)[1]["board_name"] for x in (own_game, foreign_game)], ["Scheibe 1"] * 2)
    asked = lambda ids, **more: call("POST", "games", {"mode": "x01", "config": {**config, "players": ids}, "ask": True, **more}, admin)
    busy = asked([guest_id])
    expect("Rückfrage, wenn jemand schon woanders wirft", (busy[0], busy[1]), (409, {"error": "Tabletgast wirft gerade an „Scheibe 1“.", "busy": True}))
    sql("UPDATE games SET updated = updated - 1801 WHERE id IN (?,?)", own_game, foreign_game)
    free = asked([guest_id])
    expect("Vergessene Spiele fragen nicht mehr nach", free[0], 200)
    expect("Spiel ohne Tablet hat keinen Scheibennamen", (call("GET", f"games/{free[1]['id']}", cookie=admin)[1]["board_name"], asked([guest_id])[1]["error"]), (None, "Tabletgast wirft gerade in einem anderen Spiel."))
    call("DELETE", f"games/{free[1]['id']}", cookie=admin)
    expect("Eigenes Spiel: abbrechen ja, löschen nein", (flags(own_game), call("DELETE", f"games/{own_game}", cookie=tablet)[0]), ([True, False], 403))
    expect("Geschicktes Spiel: mitschreiben ja, abbrechen nein", (flags(foreign_game), save(foreign_game, "open")[0], save(foreign_game, "aborted")[0]), ([False, False], 200, 403))
    expect("Beendetes Spiel kurz korrigierbar", (save(foreign_game, "done")[1]["writes"], save(foreign_game, "aborted")[0], save(foreign_game, "open")[0], save(foreign_game, "done")[0]), (True, 403, 200, 200))
    expect("Eigenes abbrechen und wieder öffnen", [save(own_game, s)[0] for s in ("aborted", "open", "done")], [200] * 3)
    sql("UPDATE games SET updated = updated - 601 WHERE id IN (?,?)", own_game, foreign_game)
    expect("Nach 10 Minuten gesperrt, auch das eigene", [(flags(g), save(g, "open")[0], save(g, "aborted")[0]) for g in (own_game, foreign_game)], [([False, False], 403, 403)] * 2)
    expect("Admin darf weiterhin", save(own_game, "open", admin)[0], 200)
    entry = lambda: next(u for u in call("GET", "admin", cookie=admin)[1]["users"] if u["id"] == tablet_id)
    expect("Rolle bleibt, Tablet-Rolle nicht vergebbar", (call("PUT", f"admin/users/{tablet_id}", {"role": "admin"}, admin)[0], call("PUT", f"admin/users/{nora_id}", {"role": "tablet"}, admin)[0], call("POST", "admin/invites", {"name": "Y", "role": "tablet"}, admin)[0], entry()["role"]), (400, 400, 400, "tablet"))
    rename = lambda user_id, name, who=admin: call("PUT", f"admin/users/{user_id}", {"name": name}, who)[0]
    expect("Umbenennen nur Admin, nur Tablets, nicht leer", (rename(tablet_id, "X", tablet), rename(tablet_id, "X", None), rename(nora_id, "X"), rename(tablet_id, " "), rename(tablet_id, "x" * 31), entry()["name"]), (403, 401, 400, 400, 400, "Scheibe 1"))
    expect("Umbenannt, Tablet bleibt verbunden", (rename(tablet_id, "Scheibe links"), entry()["name"], call("GET", "state", cookie=tablet)[1]["user"]["name"]), (200, "Scheibe links", "Scheibe links"))
    put_board = lambda user_id, nr, who=admin: call("PUT", f"admin/users/{user_id}", {"board": nr}, who)[0]
    cups = lambda: call("GET", "tablet/cups", cookie=tablet)[1]
    expect("Ohne Verknüpfung kein Turnier am Tablet", cups()["tournaments"], [])
    expect("Scheibe nur durch Admin, nur für Tablets, nur 1 bis 8", (put_board(tablet_id, 1, tablet), put_board(tablet_id, 1, None), put_board(nora_id, 1), [put_board(tablet_id, x) for x in (0, 9, "1", True, 1.5)]), (403, 401, 400, [400] * 5))
    expect("Scheibe setzen", (put_board(tablet_id, 2), entry()["board"], [t["board"] for t in call("GET", "tablets", cookie=admin)[1]["tablets"] if t["id"] == tablet_id]), (200, 2, [2]))
    expect("Jede Scheibe nur einmal", (call("POST", "admin/tablets", {"name": "Zweites", "board": 2}, admin)[0], [u["name"] for u in call("GET", "admin", cookie=admin)[1]["users"] if u["name"] == "Zweites"]), (409, []))
    pair = [call("POST", "players", {"name": n}, admin)[1]["id"] for n in ("Cupa", "Cupb")]
    make = lambda n, links: call("POST", "tournaments", {"name": f"Cup {n}", "kind": "ko", "mode": "x01", "config": {"start": 301, "in": "single", "out": "double"}, "legs": 1, "boards": n, "tablets": links, "players": pair}, admin)
    cup = lambda n, links: make(n, links)[1]["id"]
    expect("Verknüpfung geprüft", [make(2, x)[0] for x in ("x", [None] * 3, [tablet_id] * 2, [nora_id], [99999999], ["1"], [True])], [400] * 7)
    one, two, three = cup(1, []), cup(2, [None, tablet_id]), cup(3, [tablet_id])
    link_of = lambda x, who=admin: [t and t["name"] for t in call("GET", f"tournaments/{x}", cookie=who)[1]["tablets"]]
    expect("Name je Scheibe", (link_of(one), link_of(two), link_of(three)), ([None], [None, "Scheibe links"], ["Scheibe links", None, None]))
    at_two = call("POST", "games", {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": pair}, "tournament": two, "match": "k0-0", "board": 2}, admin)[1]["id"]
    game_board = lambda: [call("GET", f"games/{at_two}", cookie=admin)[1][k] for k in ("board", "board_name")]
    expect("Spiel nennt das Tablet", game_board(), [2, "Scheibe links"])
    pairing = {"mode": "x01", "config": {"start": 301, "in": "single", "out": "double", "players": pair}, "match": "k0-0"}
    expect("Tablet startet nur im verknüpften Turnier", (call("POST", "games", {**pairing, "tournament": one}, tablet)[0], call("POST", "games", {**pairing, "tournament": two, "board": 2}, tablet)[1].get("id")), (403, at_two))
    relink = lambda n, links, who=admin: call("PUT", f"tournaments/{two}/boards", {"boards": n, **({} if links is None else {"tablets": links})}, who)[0]
    expect("Verknüpfung ändern nur Ersteller oder Admin", (relink(2, [], login()), relink(2, [], tablet), link_of(two)), (403, 403, [None, "Scheibe links"]))
    expect("Nur Scheiben ändern behält die Tablets", (relink(4, None), link_of(two)), (200, [None, "Scheibe links", None, None]))
    expect("Verknüpfung lösen", (relink(2, []), link_of(two), game_board()), (200, [None, None], [2, None]))
    relink(2, [None, tablet_id])
    call("DELETE", f"games/{at_two}", cookie=admin)
    listed = lambda: [t["id"] for t in cups()["tournaments"] if t["id"] in (one, two, three)]
    expect("Verknüpfte Turniere, neuestes zuerst", listed(), [three, two])
    sql("UPDATE tournaments SET created = created - 50000 WHERE id = ?", three)
    expect("Turniere von früher lösen nichts aus", listed(), [two])
    expect("Ohne Anmeldung keine Turniere", call("GET", "tablet/cups")[0], 401)
    expect("Nummer wieder lösen, Verknüpfung bleibt", (put_board(tablet_id, None), entry()["board"], listed()), (200, None, [two]))
    for path in (*(f"tournaments/{x}" for x in (one, two, three)), *(f"players/{x}" for x in pair)):
        call("DELETE", path, cookie=admin)
    send = lambda game, to, who=admin: call("POST", f"games/{game}/tablet", {"tablet": to}, who)[0]
    seen = lambda: next(t for t in call("GET", "tablets", cookie=admin)[1]["tablets"] if t["id"] == tablet_id)
    poll = lambda game="": call("GET", f"tablet/cups?spiel={game}", cookie=tablet)[1]["open"]
    first, other_game = new_game(admin), new_game(admin)
    expect("Tablets nur mit Anmeldung, Tablet selbst schickt nichts", (call("GET", "tablets")[0], send(first, tablet_id, None), send(first, tablet_id, tablet)), (401, 401, 403))
    poll()
    expect("Freies Tablet, falsches Ziel", (seen()["state"], send(first, nora_id), send(first, "x"), send(99999999, tablet_id)), ("free", 404, 404, 404))
    expect("Geschickt: Tablet bekommt das Spiel und gilt als belegt", (send(first, tablet_id), seen()["state"], seen()["game"], poll(), poll()), (200, "busy", first, first, first))
    expect("Zweites Spiel abgelehnt, dasselbe noch einmal geht", (send(other_game, tablet_id), send(first, tablet_id)), (409, 200))
    expect("Tablet zeigt es, der Auftrag ist erledigt", (poll(first), seen()["state"], poll(first), poll("quatsch")), (None, "busy", None, None))
    expect("Danach wieder frei", (seen()["state"], send(other_game, tablet_id), poll()), ("free", 200, other_game))
    save(other_game, "aborted", admin)
    expect("Beendetes Spiel wird nicht mehr geöffnet", (poll(), seen()["state"], send(other_game, tablet_id)), (None, "free", 409))
    for x in (first, other_game):
        call("DELETE", f"games/{x}", cookie=admin)
    key2 = call("POST", f"admin/users/{tablet_id}/reset", {}, admin)[1]["path"].split("#tablet=")[1]
    second = call("POST", "tablet/connect", {"token": key2})[2]
    expect("Neu verbinden löst das alte Gerät ab", (call("GET", "games", cookie=tablet)[0], call("GET", "games", cookie=second)[0], entry()["logins"]), (401, 200, 1))
    call("POST", f"admin/users/{tablet_id}/logout", {}, admin)
    expect("Tablet abmelden", (call("GET", "games", cookie=second)[0], entry()["logins"]), (401, 0))
    for path in (f"admin/users/{tablet_id}", f"games/{own_game}", f"games/{foreign_game}", f"players/{guest_id}"):
        expect(f"Aufräumen {path.split('/')[0]}", call("DELETE", path, cookie=admin)[0], 200)

    # Einladungen an andere Vereine
    day = lambda more: time.strftime("%Y-%m-%d", time.localtime(time.time() + more * 86400))
    venue = {"host": "SV Beispiel", "street": "Musterweg 1", "city": "12345 Musterstadt", "hint": ""}
    visit = {"club": "DC Gast", "occasion": "Freundschaftsspiel", "day": day(7), "clock": "19:30", "note": "Bitte\n eigene Darts"}
    look = lambda key: call("POST", "visit", {"token": key})
    expect("Ohne Adresse keine Vereinseinladung", call("POST", "admin/visits", visit, admin)[0], 409)
    nora_now = call("POST", "login", {"username": "nora", "password": "Kuchen Regen Tor 7"})[2]
    expect("Adresse nur durch Admin", [call("PUT", "admin/venue", venue, who)[0] for who in (nora_now, None, admin)], [403, 401, 200])
    expect("Adresse geprüft", [call("PUT", "admin/venue", {**venue, **bad}, admin)[0] for bad in ({"street": ""}, {"city": 5}, {"hint": "x" * 201}, {"street": "ß" * 80})], [400] * 4)
    expect("Einladen nur mit Recht", [call("POST", "admin/visits", visit, who)[0] for who in (nora_now, None)], [403, 401])
    expect("Termin geprüft", [call("POST", "admin/visits", {**visit, **bad}, admin)[0] for bad in ({"day": day(-1)}, {"day": "2027-02-30"}, {"day": "20270201"}, {"clock": "24:00"}, {"clock": "7:00"}, {"club": " "}, {"day": None}, {"note": "x" * 301})], [400] * 8)
    visit_id = call("POST", "admin/visits", visit, admin)[1]["id"]
    listed = lambda who=admin: next(v for v in call("GET", "admin", cookie=who)[1]["visits"] if v["id"] == visit_id)
    key = listed()["path"].split("#verein=")[1]
    expect("Gast sieht Termin und Adresse, sonst nichts", look(key)[:2], (200, {"visit": {**visit, "note": "Bitte eigene Darts"}, "venue": venue}))
    expect("Falscher Schlüssel", [look(k)[0] for k in ("x", "", None, 5, ["a"], "ü")], [404] * 6)
    call("PUT", f"admin/users/{nora_id}", {"role": "inviter"}, admin)
    expect("Fremde Einladung sehen, aber nicht ändern", (listed(nora_now)["mine"], call("PUT", f"admin/visits/{visit_id}", visit, nora_now)[0], call("DELETE", f"admin/visits/{visit_id}", cookie=nora_now)[0]), (False, 403, 403))
    own_visit = call("POST", "admin/visits", visit, nora_now)[1]["id"]
    expect("Eigene ändern und löschen", (call("PUT", f"admin/visits/{own_visit}", visit, nora_now)[0], call("DELETE", f"admin/visits/{own_visit}", cookie=nora_now)[0], call("DELETE", f"admin/visits/{own_visit}", cookie=nora_now)[0]), (200, 200, 404))
    call("PUT", f"admin/users/{nora_id}", {"role": "user"}, admin)
    call("PUT", f"admin/visits/{visit_id}", {**visit, "clock": "20:00"}, admin)
    expect("Geändert, Link bleibt", (look(key)[1]["visit"]["clock"], listed()["path"].endswith(key)), ("20:00", True))
    sql("UPDATE visits SET day = ? WHERE id = ?", day(0), visit_id)
    expect("Am Tag selbst gültig", look(key)[0], 200)
    sql("UPDATE visits SET day = ? WHERE id = ?", day(-1), visit_id)
    expect("Danach vorbei", (look(key)[0], call("GET", "admin", cookie=admin)[1]["visits"]), (404, []))
    call("POST", "admin/visits", visit, admin)  # steht unten in der Sicherung
    expect("Vergangene wird aufgeräumt", len(call("GET", "admin", cookie=admin)[1]["visits"]), 1)

    # Gerät und Sicherung nur für Admins
    expect("Gerät und Sicherung nur für Admins", [call(m, f"admin/{p}", {"current": "Kuchen Regen Tor 7"}, who)[0] for m, p in (("GET", "device"), ("POST", "backup")) for who in (nora, None)], [401] * 4)
    nora = call("POST", "login", {"username": "nora", "password": "Kuchen Regen Tor 7"})[2]
    expect("Benutzer kommen nicht heran", [call(m, f"admin/{p}", {"current": "Kuchen Regen Tor 7"}, nora)[0] for m, p in (("GET", "device"), ("POST", "backup"))], [403] * 2)
    device = call("GET", "admin/device", cookie=admin)[1]
    expect("Kein eigenes WLAN, Uhrzeit stimmt", (device["wlan"], abs(device["now"] - time.time()) < 5), (None, True))
    expect("Neustart ist ohne Einstellung aus, für Benutzer immer", [device["power"], *(call("POST", "admin/power", {"action": "reboot", "current": "Kuchen Regen Tor 7"}, who)[0] for who in (admin, nora, None))], [False, 403, 403, 401])
    expect("Zurückspielen ist ohne Einstellung aus", (device["restore"], call("POST", "admin/restore", {}, admin)[0]), (False, 403))
    expect("Gerätestatus", (0 < device["disk_free"] <= device["disk_total"], device["database"] > 0, device["last_backup"]), (True, True, None))
    expect("Sicherung nur mit richtigem Passwort", [call("POST", "admin/backup", {"current": pw}, admin)[0] for pw in ("falsch", None, "")], [400] * 3)
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/api/admin/backup", method="POST", data=json.dumps({"current": "Kuchen Regen Tor 7"}).encode(), headers={"X-Darts": "1", "Cookie": admin})
    with urllib.request.urlopen(req) as res:
        kind, copy = res.headers["Content-Type"], res.read()
    expect("Sicherung ist eine Datenbank", (kind, copy[:15]), ("application/octet-stream", b"SQLite format 3"))
    expect("Letzte Sicherung gemerkt", time.time() - call("GET", "admin/device", cookie=admin)[1]["last_backup"] < 5, True)
    update_tests(env, admin, nora)
    restore_tests(env, admin, nora, copy)
    power_tests(env, admin)
    with tempfile.TemporaryDirectory() as other:  # zurückspielen: ein zweiter Server startet mit der Datei
        with open(os.path.join(other, "dartsboard.db"), "wb") as file:
            file.write(copy)
        con, old = (sqlite3.connect(os.path.join(folder, "dartsboard.db")) for folder in (other, env["DATA_DIR"]))
        same = [con.execute(q).fetchall() == old.execute(q).fetchall() for q in ("SELECT * FROM users", "SELECT * FROM players", "SELECT * FROM games", "SELECT * FROM tournaments", "SELECT * FROM pictures")]
        empty = [con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("sessions", "invites")]
        hashes = [row[0].encode() in copy for row in old.execute("SELECT token FROM sessions UNION SELECT token FROM invites")]
        con.close()
        old.close()
        expect("Sicherung vollständig, ohne Anmeldungen und Einladungen", (same, empty, any(hashes), len(hashes) > 3), ([True] * 5, [0, 0], False, True))
        second = subprocess.Popen([sys.executable, SERVER], env={**env, "DATA_DIR": other, "PORT": "3119"}, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        try:
            time.sleep(1)
            req = urllib.request.Request("http://127.0.0.1:3119/api/login", method="POST", data=json.dumps({"username": "nora", "password": "Kuchen Regen Tor 7"}).encode(), headers={"X-Darts": "1"})
            with urllib.request.urlopen(req) as res:
                expect("Anmeldung an der zurückgespielten Sicherung", res.status, 200)
        finally:
            second.terminate()
            second.wait()

    codes = [call("POST", "login", {"username": "chef", "password": "falsch-falsch"})[0] for _ in range(11)]
    expect("Passwort raten wird gesperrt", codes, [401] * 10 + [429])
    expect("Von einer anderen Adresse bleibt die Anmeldung möglich",
           call("POST", "login", {"username": "chef", "password": "Kuchen Regen Tor 7"}, ip="198.51.100.7")[0], 200)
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


def update_tests(env, admin, nora):
    """Vergleich mit GitHub, das hier ein kleiner eigener Server spielt."""
    root = os.path.dirname(os.path.abspath(SERVER))
    state = {"date": "2099-01-01T00:00:00Z", "change": "", "broken": False, "asked": 0}

    def sha(path):
        with open(os.path.join(root, path), "rb") as file:
            data = file.read()
        return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()

    class GitHub(BaseHTTPRequestHandler):
        def do_GET(self):
            state["asked"] += 1
            paths = ["server.py", "README.md", *(f"static/{name}" for name in sorted(os.listdir(os.path.join(root, "static"))))]
            if "commits" in self.path:
                body = {"commit": {"committer": {"date": state["date"]}, "tree": {"sha": "a" * 40}}}
            else:
                body = {"tree": [{"path": p, "type": "blob", "sha": "0" * 40 if p in (state["change"], "README.md") else sha(p)} for p in paths]}
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"[1]" if state["broken"] else json.dumps(body).encode())

        def log_message(self, *args):
            pass

    github = ThreadingHTTPServer(("127.0.0.1", 3123), GitHub)
    threading.Thread(target=github.serve_forever, daemon=True).start()

    def ask(cookie=admin, times=1, **more):
        server = subprocess.Popen([sys.executable, SERVER], env={**env, "PORT": "3122", "UPDATE_API": "http://127.0.0.1:3123", **more}, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        try:
            time.sleep(0.7)
            for _ in range(times):
                req = urllib.request.Request("http://127.0.0.1:3122/api/admin/update", headers={"Cookie": cookie})
                with urllib.request.urlopen(req) as res:
                    answer = json.load(res)
            return answer["state"]
        except urllib.error.HTTPError as err:
            return err.code
        finally:
            server.terminate()
            server.wait()

    expect("Gleiche Dateien: aktuell, die Anleitung zählt nicht", ask(), "current")
    state.update(change="static/app.js", asked=0)
    expect("Neuere Fassung, nur einmal nachgefragt", (ask(times=3), state["asked"]), ("new", 2))
    state["date"] = "2001-01-01T00:00:00Z"
    expect("Ältere Fassung wird nicht angeboten", ask(), "current")
    state["broken"] = True
    expect("Unerwartete Antwort", ask(), "unknown")
    expect("Kein Internet", ask(UPDATE_API="http://127.0.0.1:9"), "unknown")
    state["asked"] = 0
    expect("Ausgeschaltet, und nicht für Benutzer", (ask(UPDATE_CHECK="nein"), ask(nora), state["asked"]), ("off", 403, 0))
    github.shutdown()
    github.server_close()


def power_tests(env, admin):
    """Der Dienst hinterlegt nur einen Wunsch. Den Helfer spielt hier der Test, es wird nichts neu gestartet."""
    with tempfile.TemporaryDirectory() as folder:
        source, target = sqlite3.connect(os.path.join(env["DATA_DIR"], "dartsboard.db")), sqlite3.connect(os.path.join(folder, "dartsboard.db"))
        source.backup(target)
        source.close()
        target.close()
        run_dir = os.path.join(folder, "run")
        os.mkdir(run_dir)
        wish, seen = os.path.join(run_dir, "geraet"), []

        def helper():
            for _ in range(60):
                time.sleep(0.05)
                if os.path.exists(wish):
                    with open(wish) as file:
                        seen.append(file.read())
                    os.remove(wish)
                    return

        def send(action, current="Kuchen Regen Tor 7"):
            req = urllib.request.Request("http://127.0.0.1:3121/api/admin/power", method="POST", headers={"Cookie": admin, "X-Darts": "1"}, data=json.dumps({"action": action, "current": current}).encode())
            try:
                with urllib.request.urlopen(req) as res:
                    return res.status
            except urllib.error.HTTPError as err:
                return err.code

        server = subprocess.Popen([sys.executable, SERVER], env={**env, "DATA_DIR": folder, "PORT": "3121", "POWER_WEB": "ja", "RUNTIME_DIRECTORY": run_dir}, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        try:
            time.sleep(1)
            expect("Neustart nur mit Passwort und bekanntem Wunsch", [send("reboot", "falsch"), send("halt"), send(None), send(["reboot"]), os.listdir(run_dir)], [400, 400, 400, 400, []])
            for action in ("reboot", "poweroff"):
                threading.Thread(target=helper, daemon=True).start()
                expect(f"Wunsch {action}", (send(action), seen.pop()), (200, action))
            expect("Ohne Helfer: Fehler, und der Wunsch bleibt nicht liegen", (send("reboot"), os.listdir(run_dir)), (503, []))
        finally:
            server.terminate()
            server.wait()


def restore_tests(env, admin, nora, copy):
    """Zurückspielen über die Webseite, an einem eigenen Server mit derselben Datenbank."""
    port = "3120"
    good = "Kuchen Regen Tor 7"

    def send(data, cookie, replace=False, current=good, header=True):
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/admin/restore", method="POST", headers={"Cookie": cookie, **({"X-Darts": "1"} if header else {})},
                                     data=json.dumps({"current": current, "replace": replace}).encode() + b"\n" + data)
        try:
            with urllib.request.urlopen(req) as res:
                return res.status, json.load(res)
        except urllib.error.HTTPError as err:
            return err.code, json.load(err)

    def changed(*commands):
        path = os.path.join(folder, "geaendert")
        with open(path, "wb") as file:
            file.write(copy)
        con = sqlite3.connect(path)
        for command in commands:
            con.execute(command)
        con.commit()
        con.close()
        with open(path, "rb") as file:
            return file.read()

    with tempfile.TemporaryDirectory() as folder:
        data_dir = os.path.join(folder, "daten")
        os.mkdir(data_dir)
        live = os.path.join(data_dir, "dartsboard.db")
        source, target = sqlite3.connect(os.path.join(env["DATA_DIR"], "dartsboard.db")), sqlite3.connect(live)
        source.backup(target)
        target.execute("UPDATE games SET updated = 1")
        target.execute("INSERT INTO players(name, created) VALUES('Nur jetzt', 1)")
        target.commit()
        source.close()
        ask = lambda q: target.execute(q).fetchall()
        dump = lambda: [ask(f"SELECT * FROM {t}") for t in ("users", "players", "games", "tournaments", "pictures", "settings", "sessions", "invites")]
        server = subprocess.Popen([sys.executable, SERVER], env={**env, "DATA_DIR": data_dir, "PORT": port, "RESTORE_WEB": "ja"}, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        try:
            time.sleep(1)
            before = dump()
            expect("Zurückspielen nur für Admins mit Passwort", [send(copy, nora)[0], send(copy, "")[0], send(copy, admin, current="falsch")[0], send(copy, admin, header=False)[0]], [403, 401, 400, 403])
            evil = {"kein SQLite": b"kaputt" * 100, "leer": b"", "abgeschnitten": copy[:len(copy) // 2],
                    "Auslöser": changed("CREATE TRIGGER t AFTER INSERT ON users BEGIN DELETE FROM players; END"),
                    "Ansicht": changed("CREATE VIEW v AS SELECT 1"), "fremde Tabelle": changed("CREATE TABLE x(a)"),
                    "falscher Typ": changed("UPDATE games SET started = 'x' WHERE id = (SELECT min(id) FROM games)"),
                    "kaputtes JSON": changed("UPDATE games SET events = '{' WHERE id = (SELECT min(id) FROM games)"),
                    "falsche Farbe": changed("INSERT OR REPLACE INTO settings VALUES('farben', '{\"farbe\": \"<script>\"}')"),
                    "fremde Animation": changed("INSERT OR REPLACE INTO settings VALUES('animationen', '{\"x\": true}')"),
                    "falsche Adresse": changed("UPDATE settings SET value = '{\"host\": 1}' WHERE key = 'vereinsheim'"), "falscher Termin": changed("UPDATE visits SET day = 'x'"),
                    "neuere Fassung": changed("ALTER TABLE users ADD COLUMN neu TEXT"), "kein Admin": changed("UPDATE users SET admin = 0")}
            server_answers = {}
            for name, data in evil.items():
                server_answers[name] = send(data, admin, True)
                if len(server_answers) % 6 == 0:  # neu starten, sonst greift die Sperre nach zehn Passworteingaben
                    server.terminate()
                    server.wait()
                    server = subprocess.Popen([sys.executable, SERVER], env={**env, "DATA_DIR": data_dir, "PORT": port, "RESTORE_WEB": "ja"}, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
                    time.sleep(1)
            expect("Falsche Dateien abgelehnt", {name: status for name, (status, _) in server_answers.items()}, {name: 400 for name in evil})
            older = changed("INSERT OR REPLACE INTO settings VALUES('animationen', '{\"feuerwerk\": false, \"fruehstueck\": true}')")
            expect("Ältere Sicherung ohne Lolli", send(older, admin)[0], 200)
            status, preview = send(copy, admin)
            expect("Vorschau", (status, preview["replaced"], preview["now"]["players"] - preview["file"]["players"]), (200, False, 1))
            expect("Bisher nichts geändert", dump() == before, True)
            target.execute("UPDATE games SET status = 'open', updated = ? WHERE id = (SELECT max(id) FROM games)", (int(time.time()),))
            target.commit()
            expect("Nicht während eines Spiels", send(copy, admin, True)[0], 409)
            target.execute("UPDATE games SET updated = 1")
            target.commit()
            status, answer = send(copy, admin, True)
            expect("Zurückgespielt", (status, answer.get("replaced")), (200, True))
            path = os.path.join(folder, "vergleich")
            with open(path, "wb") as file:
                file.write(copy)
            wanted = sqlite3.connect(path)
            expect("Stand der Sicherung", [ask(f"SELECT * FROM {t}") == wanted.execute(f"SELECT * FROM {t}").fetchall() for t in ("users", "players", "games", "tournaments", "pictures", "settings", "requests", "visits")], [True] * 8)
            wanted.close()
            expect("Alle abgemeldet", (ask("SELECT count(*) FROM sessions"), send(copy, admin)[0]), ([(0,)], 401))
            kept = [n for n in os.listdir(data_dir) if ".web-" in n]
            old = sqlite3.connect(os.path.join(data_dir, kept[0]))
            expect("Bisheriger Stand aufgehoben", (len(kept), old.execute("SELECT count(*) FROM players WHERE name = 'Nur jetzt'").fetchone()), (1, (1,)))
            old.close()
            expect("Keine Reste", [n for n in os.listdir(data_dir) if n.startswith("zwischenablage")], [])
        finally:
            server.terminate()
            server.wait()
            target.close()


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
