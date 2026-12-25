'use strict';
// Turnierplan prüfen: node --test test_tournament.js
const test = require('node:test'), assert = require('node:assert/strict');
const T = require('./static/tournament.js');
const make = (n, o = {}) => ({ kind: 'ko', players: Array.from({ length: n }, (_, i) => i + 1), legs: 1, third: false, walkovers: {}, games: [], ...o });
let nr = 0;
const leg = (t, m, w, status = 'done') => t.games.push({ id: ++nr, match: m.key, players: [m.a, m.b], status, winners: status === 'done' ? [w] : [] });
/** Alles zu Ende spielen; es gewinnt, wer pick(m) liefert. */
function play(t, pick) {
  for (let i = 0; i < 2000; i++) { const p = T.plan(t); if (p.done) return p; assert.ok(p.ready.length, 'Turnier hängt'); leg(t, p.ready[0], pick(p.ready[0])); }
  assert.fail('kein Ende');
}

test('K.-o.: jede Teilnehmerzahl geht auf', () => {
  for (let n = 2; n <= 32; n++) for (const third of [false, true]) {
    const t = make(n, { third }), first = T.plan(t).rounds[0].matches;
    assert.ok(first.every(m => m.a), 'kein Freilos gegen Freilos');
    assert.deepEqual(first.flatMap(m => [m.a, m.b]).filter(Boolean).sort((a, b) => a - b), t.players);
    const p = play(t, m => Math.min(m.a, m.b));
    assert.deepEqual(p.winners, [1]); assert.equal(p.places[1][1], 2);
    assert.equal(t.games.length, n - 1 + (third && n > 3 ? 1 : 0));
    if (third && n > 3) assert.deepEqual(p.places.map(x => x[1]).slice(2).sort(), [3, 4]);
  }
});
test('Gewinnlegs, Anwurf wechselt, überzählige Legs zählen nicht', () => {
  const t = make(2, { legs: 2 }), m = () => T.plan(t).matches[0];
  assert.deepEqual(T.throwing(t, m()), [1, 2]);
  leg(t, m(), 1); assert.equal(m().winner, null); assert.deepEqual(T.throwing(t, m()), [2, 1]);
  leg(t, m(), 2); assert.deepEqual(m().legs, [1, 1]);
  leg(t, m(), 2); assert.equal(m().winner, 2);
  leg(t, m(), 1); leg(t, m(), 1); assert.equal(m().winner, 2); assert.deepEqual(m().legs, [1, 2]);
});
test('Abgebrochene und laufende Legs', () => {
  const t = make(2);
  leg(t, T.plan(t).matches[0], 0, 'aborted'); assert.equal(T.plan(t).ready.length, 1);
  leg(t, T.plan(t).matches[0], 0, 'open'); const p = T.plan(t);
  assert.equal(p.ready.length, 0); assert.equal(p.running.length, 1);
});
test('Gelöschtes Leg ändert die Paarung, spätere Spiele der alten Paarung zählen nicht', () => {
  const t = make(4), a = T.plan(t).matches;
  leg(t, a[0], a[0].a); leg(t, a[1], a[1].a);
  leg(t, T.plan(t).rounds[1].matches[0], a[0].a); assert.ok(T.plan(t).done);
  t.games[0].winners = [a[0].b];
  const p = T.plan(t); assert.equal(p.done, false); assert.equal(p.ready.length, 1);
});
test('Kampflos', () => {
  const t = make(2, { walkovers: { 'k0-0': 2 } });
  assert.deepEqual(T.plan(t).winners, [2]);
  t.walkovers = { 'k0-0': 99 }; assert.equal(T.plan(t).done, false);
});
test('Platz 3 steht vor dem Finale', () => {
  const t = make(4, { third: true }); const p = T.plan(t);
  assert.deepEqual(p.matches.map(m => m.key), ['k0-0', 'k0-1', 'p3', 'k1-0']);
});
test('Liga: jeder genau einmal gegen jeden, niemand doppelt in einer Runde', () => {
  for (let n = 2; n <= 16; n++) {
    const t = make(n, { kind: 'league' }), p = T.plan(t);
    assert.equal(new Set(p.matches.map(m => m.key)).size, n * (n - 1) / 2);
    for (const r of p.rounds) { const ids = r.matches.flatMap(m => [m.a, m.b]); assert.equal(new Set(ids).size, ids.length); }
    const end = play(t, m => Math.min(m.a, m.b));
    assert.deepEqual(end.table.map(r => r.id), t.players); assert.deepEqual(end.winners, [1]);
  }
});
test('Liga: Dreiergleichstand teilt den Platz, zwei gleichauf entscheidet der direkte Vergleich', () => {
  const circle = { '1-2': 1, '2-3': 2, '1-3': 3 }, key = m => `${Math.min(m.a, m.b)}-${Math.max(m.a, m.b)}`;
  const p = play(make(3, { kind: 'league' }), m => circle[key(m)]);
  assert.deepEqual(p.table.map(r => r.place), [1, 1, 1]); assert.equal(p.winners.length, 3);
  const four = { '1-2': 2, '1-3': 1, '1-4': 1, '2-3': 3, '2-4': 2, '3-4': 4 };
  const q = play(make(4, { kind: 'league' }), m => four[key(m)]);
  assert.deepEqual(q.table.map(r => [r.place, r.id, r.wins]), [[1, 2, 2], [2, 1, 2], [3, 4, 1], [4, 3, 1]]);
});
test('Doppel: Teams statt Spieler, Partner werfen abwechselnd', () => {
  for (const kind of ['ko', 'league']) {
    const t = make(8, { kind, legs: 2, doubles: true });
    const p0 = T.plan(t), m = p0.ready[0];
    assert.ok(p0.matches.every(x => [x.a, x.b].every(id => !id || id % 2)));
    assert.deepEqual(T.throwing(t, m), [m.a, m.b, m.a + 1, m.b + 1]);
    for (let i = 0; i < 100 && !T.plan(t).done; i++) {
      const x = T.plan(t).ready[0], w = Math.min(x.a, x.b);
      t.games.push({ id: ++nr, match: x.key, players: T.throwing(t, x), status: 'done', winners: [w, w + 1] });
    }
    assert.deepEqual(T.plan(t).winners, [1]);
    assert.deepEqual(T.team(t, 1), [1, 2]);
  }
});
