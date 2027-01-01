'use strict';
// Spielregeln prüfen: node test_engine.js
const test = require('node:test'), assert = require('node:assert/strict');
const D = require('./static/engine.js');
const x01 = (events, o = {}) => new D.Game('x01', { players: [1, 2], start: 301, in: 'single', out: 'double', ...o }, events);
const left = (g, id) => g.players.get(id).left;
const T3 = ['T20', 'T20', 'T20'], MMM = ['M', 'M', 'M'];

test('X01: Aufnahme, Wechsel, Summe', () => {
  const g = x01([...T3, '=100', 'S5']);
  assert.equal(left(g, 1), 116); assert.equal(left(g, 2), 201); assert.equal(g.cur, 1); assert.equal(g.dartsLeft, 2);
});
test('X01: Checkout nur mit Doppel, sonst überworfen', () => {
  const pre = ['=180', '=0', '=81', '=0']; // Rest 40
  assert.deepEqual(x01([...pre, 'D20']).winners, [1]);
  const bust = x01([...pre, 'S20', 'S20']);
  assert.equal(left(bust, 1), 40); assert.equal(bust.cur, 2); assert.equal(bust.players.get(1).turns.at(-1).bust, true);
  assert.equal(left(x01([...pre, 'S19', 'S20']), 1), 40); // Rest 1
  assert.equal(left(x01([...pre, 'T20']), 1), 40);
  assert.deepEqual(x01([...pre, 'S20', 'S20'], { out: 'single' }).winners, [1]);
  assert.deepEqual(x01([...pre, 'S10', 'T10'], { out: 'master' }).winners, [1]);
  assert.deepEqual(x01([...pre, 'S20', 'S20'], { out: 'master' }).winners, []);
});
test('X01: Checkout als Summe', () => {
  const g = x01(['=180', '=0', '=81', '=0', '=40/1']);
  assert.equal(g.over, true); assert.equal(D.used(g.players.get(1).turns.at(-1)), 1);
  const no = x01(['=132', '=0', '=169']); // 169 ist gar keine mögliche Summe
  assert.equal(no.cur, 1); assert.equal(left(no, 1), 169);
  const over = x01(['=180', '=0', '=81', '=0', '=60']);
  assert.equal(left(over, 1), 40); assert.equal(over.cur, 2);
});
test('X01: Double In', () => {
  const g = x01(['S20', 'D10', 'S5'], { in: 'double' });
  assert.equal(left(g, 1), 276);
});
test('X01: nach dem Sieg um die Plätze weiterspielen', () => {
  globalThis.Darts = D; // im Browser liegt es im globalen Bereich
  const S = require('./static/stats.js'), on = { t: 'on' };
  const four = (ev, o = {}) => x01(ev, { players: [1, 2, 3, 4], ...o });
  const won = ['=180', '=180', '=180', '=0', '=81', '=81', '=81', '=0', '=40/1']; // 1 fertig, 2 und 3 auf 40, 4 auf 301
  const stop = four(won);
  assert.equal(stop.over, true); assert.equal(stop.canPlayOn(), true); assert.equal(four([...won, '=40']).places.length, 1);
  const go = four([...won, on]);
  assert.equal(go.over, false); assert.equal(go.cur, 2); assert.deepEqual(go.winners, [1]); assert.equal(go.canPlayOn(), false);
  const second = four([...won, on, 'M', 'M', 'M', 'S20', 'D10']); // 3 macht aus, danach 4, dann 2 (1 und 3 übersprungen)
  assert.equal(second.over, false); assert.deepEqual(second.places, [1, 3]); assert.equal(second.cur, 4); assert.equal(second.turn, null);
  assert.equal(four([...won, on, ...MMM, 'S20', 'D10', '=60']).cur, 2);
  const done = four([...won, on, ...MMM, 'S20', 'D10', '=60', 'D20']);
  assert.equal(done.over, true); assert.deepEqual(done.winners, [1]); assert.equal(done.turn, null);
  assert.deepEqual(done.result(), { winners: [1], rows: [{ p: 1, v: 'fertig mit 7 Darts' }, { p: 3, v: 'fertig mit 8 Darts' }, { p: 2, v: 'fertig mit 10 Darts' }, { p: 4, v: '241 Rest' }] });
  assert.deepEqual(done.last.darts.map(d => d.e), ['D20']);
  const stats = id => S.add(S.blank(), done, id);
  assert.deepEqual([1, 2, 3, 4].map(id => [stats(id).versus, stats(id).wins, stats(id).x01.finished]), [[1, 1, 1], [1, 0, 1], [1, 0, 1], [1, 0, 0]]);
  assert.equal(stats(3).x01.best[301], 8);
  const early = four([...won, on, 'S20', { t: 'end' }]);
  assert.equal(early.over, true); assert.deepEqual(early.ranking().map(p => p.id), [1, 2, 3, 4]);
  assert.equal(four([...won, on, { t: 'rm', p: 1 }]).order.length, 4); // Fertige bleiben
  const gone = four([...won, on, { t: 'rm', p: 2 }]);
  assert.equal(gone.cur, 3); assert.equal(gone.over, false);
  assert.equal(four([...won, on, { t: 'rm', p: 2 }, { t: 'rm', p: 3 }]).over, true);
  // Nicht möglich: zu zweit, vor dem Sieg, im Doppel, bei anderen Spielen
  assert.equal(x01(['=180', '=0', '=81', '=0', '=40/1', on]).over, true);
  assert.equal(four([on, { t: 'end' }]).over, false);
  assert.equal(four(won, { teams: [[1, 3], [2, 4]] }).canPlayOn(), false);
});
test('Cricket: nach dem Sieg um die Plätze weiterspielen', () => {
  const on = { t: 'on' }, A = ['T20', 'T19', 'T18'], B = ['T17', 'T16', 'T15'], C = ['D25', 'S25'], four = ev => cricket(ev, [1, 2, 3, 4]);
  // 1 macht alles zu, 2 fehlt nur noch das Bull, 3 und 4 haben nichts
  const won = [...A, ...A, ...MMM, ...MMM, ...B, ...B, ...MMM, ...MMM, ...C];
  const stop = four(won);
  assert.deepEqual([stop.over, stop.winners, stop.places, stop.canPlayOn()], [true, [1], [1], true]);
  assert.equal(four([...won, 'T20']).places.length, 1);
  const go = four([...won, on]);
  assert.deepEqual([go.over, go.cur, go.winners, go.canPlayOn()], [false, 2, [1], false]);
  const second = four([...won, on, ...C]); // mit dem zweiten Dart fertig: 3 ist sofort dran
  assert.deepEqual([second.over, second.places, second.cur, second.turn], [false, [1, 2], 3, null]);
  assert.equal(four([...won, on, ...C, ...MMM, ...MMM]).cur, 3); // 1 und 2 werden übersprungen
  const done = four([...won, on, ...C, ...A, ...MMM, ...B, ...MMM, ...C]);
  assert.deepEqual([done.over, done.winners, done.places, done.turn], [true, [1], [1, 2, 3], null]);
  assert.deepEqual(done.ranking().map(p => p.id), [1, 2, 3, 4]);
  // 2 hat alles zu, aber weniger Punkte als 1: ohne den Sieger ist er sofort fertig
  const three = ev => cricket(ev, [1, 2, 3]);
  const rich = ['T20', 'T20', 'M', ...A, ...MMM, 'T19', 'T18', 'T17', ...B, ...MMM, 'T16', 'T15', 'M', ...C, 'M', ...MMM, ...C];
  assert.deepEqual([three(rich).winners, three(rich).places], [[1], [1]]);
  const both = three([...rich, on]);
  assert.deepEqual([both.over, both.places, both.turn], [true, [1, 2], null]);
  const plus = cricket([...rich.slice(0, 9), ...MMM, ...rich.slice(9, 18), ...MMM, ...rich.slice(18, 27), ...MMM, ...rich.slice(27), on], [1, 2, 3, 4]);
  assert.deepEqual([plus.over, plus.places, plus.cur], [false, [1, 2], 3]);
  // Punkte bringt eine Zahl nur, solange sie bei einem der Übrigen offen ist
  assert.equal(four([...won, on, 'T20']).players.get(2).points, 60);
  // Aufhören, rausnehmen, nicht zu zweit und nicht im Doppel
  assert.equal(four([...won, on, 'M', { t: 'end' }]).over, true);
  assert.equal(four([...won, on, { t: 'rm', p: 1 }]).order.length, 4);
  assert.equal(four([...won, on, { t: 'rm', p: 3 }, { t: 'rm', p: 4 }]).over, true);
  assert.equal(cricket([...A, ...MMM, ...B, ...MMM, ...C]).canPlayOn(), false);
  assert.equal(new D.Game('cricket', { players: [1, 2, 3, 4], numbers: D.CRICKET, random: false, teams: [[1, 3], [2, 4]] }, won).canPlayOn(), false);
});
test('Checkout-Vorschläge stimmen für alle Reste', () => {
  const val = e => { const d = D.parse(e); return d.m * d.n; };
  const none = [];
  for (let r = 2; r <= 180; r++) {
    const w = D.checkout(r, 'double', 3);
    if (!w) { none.push(r); continue; }
    assert.equal(w.reduce((a, e) => a + val(e), 0), r); assert.equal(w.at(-1)[0], 'D'); assert.ok(w.length <= 3);
  }
  assert.deepEqual(none.filter(r => r <= 170), [159, 162, 163, 165, 166, 168, 169]);
  assert.deepEqual(D.checkout(170, 'double', 3), ['T20', 'T20', 'D25']);
  assert.deepEqual(D.checkout(40, 'double', 3), ['D20']);
  assert.equal(D.checkout(170, 'double', 2), null);
  assert.deepEqual(Array.from({ length: 181 }, (_, i) => i).filter(i => !D.possibleTotal(i)), [163, 166, 169, 172, 173, 175, 176, 178, 179]);
});
const cricket = (events, players = [1, 2]) => new D.Game('cricket', { players, numbers: D.CRICKET, random: false }, events);
test('Cricket: schließen, punkten, gewinnen', () => {
  const g = cricket(['T20', 'S20', 'D1']);
  assert.equal(g.players.get(1).points, 20);
  const shut = cricket(['T20', 'M', 'M', 'T20', 'S20', 'M', 'S20']);
  assert.equal(shut.players.get(1).points, 0); assert.equal(shut.players.get(2).points, 0);
  const all = ['T20', 'T19', 'T18', ...MMM, 'T17', 'T16', 'T15', ...MMM, 'S25', 'D25'];
  assert.deepEqual(cricket(all).winners, [1]);
  // Zu, aber nach Punkten hinten: Es geht weiter
  const behind = cricket(['M', 'M', 'M', 'T20', 'T20', 'M', 'T19', 'T18', 'T17', ...MMM, 'T16', 'T15', 'S25', ...MMM, 'D25', 'T20']);
  assert.equal(behind.over, false);
});
test('Cricket: Rausnehmen beendet das Spiel, wenn dadurch jemand gewinnt', () => {
  const ev = ['M', 'M', 'M', 'T20', 'T20', 'M', 'T19', 'T18', 'T17', ...MMM, 'T16', 'T15', 'S25', ...MMM, 'D25', 'T20', 'M'];
  const g = cricket([...ev, { t: 'add', p: 3 }, { t: 'rm', p: 2 }]);
  assert.deepEqual(g.winners, [1]);
});
test('Zufalls-Cricket: sechs verschiedene Zahlen und Bull', () => {
  for (let i = 0; i < 200; i++) { const n = D.randomCricket(); assert.equal(new Set(n).size, 7); assert.equal(n[6], 25); assert.ok(n.slice(0, 6).every(x => x >= 1 && x <= 20)); }
});
const sh = (events, players = [1, 2]) => new D.Game('shanghai', { players, rounds: 7 }, events);
test('Shanghai: Zielzahl, Sofortsieg, Ende nach allen Runden', () => {
  const g = sh(['S1', 'T1', 'S20', ...MMM, 'S2']);
  assert.equal(g.players.get(1).points, 6);
  assert.deepEqual(sh(['T1', 'S1', 'D1']).winners, [1]);
  let ev = []; for (let r = 1; r <= 7; r++) ev.push('S' + r, 'M', 'M', ...MMM);
  assert.deepEqual(sh(ev).winners, [1]); assert.equal(sh(ev.slice(0, -1)).over, false);
  // Wer später dazukommt, wirft seine Runden nach
  const late = sh([...ev.slice(0, 6), { t: 'add', p: 3 }, ...ev.slice(6)]);
  assert.equal(late.over, false);
});
const clock = (events, o = {}) => new D.Game('clock', { players: [1], rule: 'any', bull: true, ...o }, events);
test('Around the Clock', () => {
  const run = Array.from({ length: 20 }, (_, i) => 'S' + (i + 1));
  assert.equal(clock(run).over, false); assert.deepEqual(clock([...run, 'S25']).winners, [1]);
  assert.deepEqual(clock(run, { bull: false }).winners, [1]);
  assert.equal(clock(['T1', 'S4'], { rule: 'jump' }).players.get(1).pos, 5);
  const j = clock(['T1', 'T4', 'T7', 'T10', 'T13', 'T16', 'T19'], { rule: 'jump' });
  assert.equal(j.players.get(1).pos, 21); assert.equal(j.over, false);
  assert.deepEqual(clock(['T1', 'T4', 'T7', 'T10', 'T13', 'T16', 'T19'], { rule: 'jump', bull: false }).winners, [1]);
  assert.equal(clock(['S1', 'D1'], { rule: 'double' }).players.get(1).pos, 2);
});
const fox = (events, o = {}) => new D.Game('fox', { players: [2, 1], fox: 1, hits: 1, lead: 2, ...o }, events);
test('Fuchsjagd', () => {
  const s = fox([]);
  assert.equal(s.cur, 1); assert.equal(s.target(s.players.get(1)), 18); assert.equal(s.target(s.players.get(2)), 20);
  assert.deepEqual(fox([...MMM, 'S20', 'S1']).winners, [2]);
  const field = i => 'S' + D.WHEEL[(2 + i) % 20];
  let ev = []; for (let i = 0; i < 20; i++) { ev.push(field(i)); if (i % 3 === 2) ev.push(...MMM); }
  assert.deepEqual(fox(ev).winners, [1]);
  assert.equal(fox(['S18', 'T18'], { hits: 2 }).players.get(1).pos, 1);
});
test('Spieler hinzufügen, rausnehmen, verschieben im laufenden Spiel', () => {
  const g = x01(['=60', { t: 'add', p: 3 }, 'S20', { t: 'rm', p: 2 }]);
  assert.deepEqual(g.order, [1, 3]); assert.equal(g.cur, 3); assert.equal(g.turn, null);
  assert.equal(g.players.get(2).turns.length, 1); // Würfe bleiben erhalten
  const back = x01(['=60', { t: 'add', p: 3 }, 'S20', { t: 'rm', p: 2 }, { t: 'add', p: 2 }]);
  assert.equal(left(back, 2), 281); assert.deepEqual(back.order, [1, 3, 2]);
  const o = x01(['S1', { t: 'add', p: 3 }, { t: 'order', o: [3, 2, 1] }, 'S1', 'S1']);
  assert.equal(o.cur, 3);
  assert.deepEqual(x01([{ t: 'rm', p: 1 }, { t: 'rm', p: 2 }]).order, [2]);
});

test('Doppel: gemeinsamer Stand, Würfe zählen für den, der wirft', () => {
  const { Game } = require('./static/engine.js'), Stats2 = (globalThis.Darts = require('./static/engine.js'), require('./static/stats.js'));
  const teams = [[1, 2], [3, 4]], c = { start: 301, in: 'single', out: 'double', players: [1, 3, 2, 4], teams };
  let g = new Game('x01', c, ['=100', '=60', '=161', '=0']);
  assert.equal(g.players.get(1).left, 40); assert.equal(g.players.get(2).left, 40); assert.equal(g.players.get(3).left, 241);
  assert.equal(g.cur, 1);
  g = new Game('x01', c, ['=100', '=60', '=161', '=0', 'S20', 'S20']); // überworfen: zurück auf den Stand des Teams
  assert.equal(g.players.get(2).left, 40);
  g = new Game('x01', c, ['=100', '=60', '=161', '=0', 'M', 'D20']);
  assert.deepEqual(g.winners, [1, 2]);
  assert.deepEqual(g.result().rows, [{ p: 1, v: 'fertig mit 8 Darts' }, { p: 3, v: '241 Rest' }]);
  assert.deepEqual(g.sideTurns(g.players.get(2)).map(t => t.score), [100, 161, 40]);
  const one = id => Stats2.add(Stats2.blank(), g, id);
  assert.equal(one(1).x01.points, 140); assert.equal(one(2).x01.points, 161);
  assert.equal(one(2).wins, 1); assert.deepEqual(one(2).x01.best, {}); assert.equal(one(3).wins, 0);
  const k = { numbers: [20, 19, 18, 17, 16, 15, 25], random: false, players: [1, 3, 2, 4], teams };
  g = new Game('cricket', k, ['T20', 'M', 'M', 'M', 'M', 'M', 'T20', 'M', 'M']);
  assert.equal(g.players.get(1).points, 60); assert.equal(g.players.get(4).points, 0);
  assert.equal(one(1).cricket.points, 0); assert.equal(one(2).cricket.points, 60);
  g = new Game('cricket', k, [...['T20', 'T19', 'T18', 'M', 'M', 'M', 'T17', 'T16', 'T15', 'M', 'M', 'M', 'D25', 'S25']]);
  assert.deepEqual(g.winners, [1, 2]);
});
test('Startspieler tauschen nur vor dem ersten Wurf', () => {
  let g = x01([{ t: 'swap' }, '=60']);
  assert.equal(left(g, 2), 241); assert.equal(left(g, 1), 301); assert.equal(g.cur, 1);
  g = x01([{ t: 'swap' }, { t: 'swap' }, '=60']);
  assert.equal(left(g, 1), 241);
  g = x01(['S20', { t: 'swap' }]);
  assert.equal(g.cur, 1); assert.deepEqual(g.order, [1, 2]); assert.ok(g.refuse({ t: 'swap' }));
  assert.ok(new D.Game('x01', { players: [1], start: 301, in: 'single', out: 'double' }).refuse({ t: 'swap' }));
  assert.ok(new D.Game('fox', { players: [1, 2], fox: 1, lead: 2, hits: 1 }).refuse({ t: 'swap' }));
});
test('Aufnahme korrigieren rechnet das Spiel neu', () => {
  const c = { players: [1, 2], start: 301, in: 'single', out: 'double' }, fix = (events, p, i, darts) => D.correct('x01', c, events, p, i, darts);
  let r = fix(['=60', '=45', 'T20', 'T20', 'T20', '=100'], 1, 0, ['=100']);
  assert.deepEqual(r.events, ['=100', '=45', 'T20', 'T20', 'T20', '=100']);
  assert.equal(r.game.players.get(1).left, 21); assert.deepEqual([r.dropped, r.filled], [0, 0]);
  r = fix(['=60', '=45', 'S20'], 2, 0, ['T20', 'S5']); // zwei Darts: der dritte zählt als daneben, die laufende Aufnahme bleibt offen
  assert.deepEqual(r.events, ['=60', 'T20', 'S5', 'M', 'S20']); assert.equal(r.game.turn.p, 1);
  // Sieg fällt weg, wenn der Rest nicht mehr passt
  const won = ['=180', '=60', '=81', '=60', '=40/1'];
  assert.deepEqual(new D.Game('x01', c, won).winners, [1]);
  r = fix(won, 1, 1, ['=80']);
  assert.equal(r.game.over, false); assert.equal(r.game.players.get(1).left, 41);
  // Früheres Ende: was danach kommt, fällt weg
  r = fix(['=180', '=60', '=1', '=60', '=60', '=60'], 1, 1, ['T20', 'S11', 'D25']);
  assert.deepEqual([r.game.winners, r.dropped], [[1], 3]);
  // Kein Überwerfen mehr: fehlende Darts zählen als daneben, die Reihenfolge der Spieler bleibt
  r = fix(['=180', '=0', '=101', '=0', 'T20', '=60'], 1, 1, ['=1']);
  assert.deepEqual(r.events, ['=180', '=0', '=1', '=0', 'T20', 'M', 'M', '=60']);
  assert.deepEqual([r.filled, r.game.players.get(2).left], [1, 241]);
  r = D.correct('x01', c, ['=60', { t: 'add', p: 3 }, '=45', '=20'], 1, 0, ['=50']);
  assert.deepEqual(r.events, ['=50', { t: 'add', p: 3 }, '=45', '=20']); assert.equal(r.game.players.get(3).left, 281);
  const k = { numbers: [20, 19, 18, 17, 16, 15, 25], random: false, players: [1, 2] };
  r = D.correct('cricket', k, ['T20', 'M', 'M', 'T19', 'M', 'M'], 1, 0, ['T20', 'S20', 'M']);
  assert.equal(r.game.players.get(1).points, 20); assert.equal(r.game.players.get(2).marks[19], 3);
});

test('Verlauf: Gesamtschnitt bis zu jedem Spiel, alle Darts zählen zusammen', () => {
  const { Game } = require('./static/engine.js'), Stats = (globalThis.Darts = require('./static/engine.js'), require('./static/stats.js'));
  const play = (players, events) => ({ game: new Game('x01', { start: 301, in: 'single', out: 'double', players }, events) });
  const games = [play([1, 2], ['=60', '=30']), play([2, 1], ['=45']), play([1], ['=90', '=90']), play([1], ['=30'])];
  const round = list => list.map(t => [t.v, t.avg].map(v => Math.round(v * 10) / 10));
  assert.deepEqual(round(Stats.course('x01', games, 1)), [[60, 60], [90, 80], [30, 67.5]]); // im zweiten Spiel hat er nicht geworfen
  const total = games.reduce((s, x) => Stats.add(s, x.game, 1), Stats.blank());
  assert.equal(Stats.course('x01', games, 1).at(-1).avg, Stats.KEY.x01.get(total)); // endet beim Schnitt im Vergleich
  assert.deepEqual(Stats.course('x01', games, 2).map(t => games.indexOf(t.x)), [0, 1]);
  assert.deepEqual(Stats.course('cricket', games, 9), []);
});
