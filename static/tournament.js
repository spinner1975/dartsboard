'use strict';
/**
 * Turnierplan. Gespeichert sind nur Teilnehmer (in Losreihenfolge), Einstellungen und kampflose Siege.
 * Paarungen, Tabelle und Sieger entstehen hier aus den gespielten Legs. Wird ein Leg gelöscht oder
 * zurückgenommen, stimmt der Plan deshalb von selbst wieder.
 *
 * Im Doppel stehen Partner in der Liste hintereinander. Für das Team steht im Plan die Nummer des ersten.
 */
const Tournament = (() => {
  /** Plätze im Baum: Die Ersten der Liste treffen möglichst spät aufeinander und bekommen die Freilose. */
  function seeds(size) {
    let order = [0];
    while (order.length < size) order = order.flatMap(s => [s, order.length * 2 - 1 - s]);
    return order;
  }
  const roundName = matches => ({ 1: 'Finale', 2: 'Halbfinale', 4: 'Viertelfinale', 8: 'Achtelfinale' }[matches] || `Runde der letzten ${matches * 2}`);

  /** Stand einer Paarung aus ihren Legs. */
  function score(t, m) {
    Object.assign(m, { legs: [0, 0], games: [], open: null, winner: null, loser: null, walkover: false });
    if (m.bye) { m.winner = m.a; return m; }
    if (!m.a || !m.b) return m;
    for (const g of t.games) {
      if (g.match !== m.key || !g.players.includes(m.a) || !g.players.includes(m.b)) continue;
      if (g.status === 'open') m.open = g.id;
      const won = [m.a, m.b].filter(id => g.winners.includes(id));
      if (g.status !== 'done' || won.length !== 1 || Math.max(...m.legs) >= t.legs) continue;
      m.legs[won[0] === m.a ? 0 : 1]++;
      m.games.push({ id: g.id, winner: won[0] });
    }
    const w = t.walkovers[m.key];
    if (w === m.a || w === m.b) { m.winner = w; m.walkover = true; } else if (Math.max(...m.legs) >= t.legs) m.winner = m.legs[0] > m.legs[1] ? m.a : m.b;
    if (m.winner) m.loser = m.winner === m.a ? m.b : m.a;
    return m;
  }

  function knockout(t) {
    const n = t.players.length;
    let size = 2;
    while (size < n) size *= 2;
    const slots = seeds(size).map(s => t.players[s] ?? null), rounds = [];
    for (let count = size / 2, r = 0; count >= 1; count /= 2, r++) {
      const before = rounds[r - 1];
      rounds.push({ name: roundName(count), matches: Array.from({ length: count }, (_, i) => {
        const [a, b] = r ? [before.matches[2 * i].winner, before.matches[2 * i + 1].winner] : [slots[2 * i], slots[2 * i + 1]];
        return score(t, { key: `k${r}-${i}`, name: roundName(count), a, b, bye: !r && !b });
      }) });
    }
    const final = rounds.at(-1).matches[0];
    let third = null;
    if (t.third && n > 3) {
      const semi = rounds.at(-2).matches;
      third = score(t, { key: 'p3', name: 'Spiel um Platz 3', a: semi[0].loser, b: semi[1].loser });
    }
    const places = final.winner ? [[1, final.winner], [2, final.loser]] : [];
    if (third && third.winner) places.push([3, third.winner], [4, third.loser]);
    return { rounds, third, places, winners: final.winner ? [final.winner] : [], done: !!final.winner && (!third || !!third.winner) };
  }

  function league(t) {
    // Kreisverfahren: Einer bleibt stehen, die anderen rücken jede Runde weiter
    const ring = [...t.players];
    if (ring.length % 2) ring.push(null);
    const rounds = [], half = ring.length / 2;
    for (let r = 0; r < ring.length - 1; r++) {
      const matches = [];
      for (let i = 0; i < half; i++) {
        let a = ring[i], b = ring[ring.length - 1 - i];
        if (!a || !b) continue;
        if (r % 2 && !i) [a, b] = [b, a]; // sonst fängt der Erste immer an
        matches.push(score(t, { key: `l${Math.min(a, b)}-${Math.max(a, b)}`, name: `Runde ${r + 1}`, a, b }));
      }
      rounds.push({ name: `Runde ${r + 1}`, matches });
      ring.splice(1, 0, ring.pop());
    }
    const all = rounds.flatMap(r => r.matches);
    const rows = t.players.map(id => {
      const row = { id, played: 0, wins: 0, plus: 0, minus: 0 };
      for (const m of all) {
        if (m.a !== id && m.b !== id) continue;
        const [own, other] = m.a === id ? m.legs : [m.legs[1], m.legs[0]];
        if (m.winner) { row.played++; if (m.winner === id) row.wins++; }
        // Kampflos zählt als glatter Sieg
        row.plus += m.walkover ? (m.winner === id ? t.legs : 0) : own;
        row.minus += m.walkover ? (m.winner === id ? 0 : t.legs) : other;
      }
      return row;
    });
    const value = (x, y) => y.wins - x.wins || (y.plus - y.minus) - (x.plus - x.minus) || y.plus - x.plus;
    // Direkter Vergleich nur, wenn genau zwei gleichauf sind; bei dreien kann er im Kreis gehen
    const direct = (x, y) => {
      if (rows.filter(z => !value(x, z)).length !== 2) return 0;
      const m = all.find(k => [k.a, k.b].includes(x.id) && [k.a, k.b].includes(y.id));
      return m.winner ? (m.winner === x.id ? -1 : 1) : 0;
    };
    const compare = (x, y) => value(x, y) || direct(x, y);
    rows.sort(compare);
    rows.forEach((row, i) => { row.place = i && !compare(rows[i - 1], row) ? rows[i - 1].place : i + 1; });
    const done = all.every(m => m.winner);
    return { rounds, third: null, table: rows, places: done ? rows.map(r => [r.place, r.id]) : [], winners: done ? rows.filter(r => r.place === 1).map(r => r.id) : [], done };
  }

  /** Spieler eines Teams, im Einzel nur er selbst. */
  const team = (t, id) => (t.doubles ? t.players.slice(t.players.indexOf(id), t.players.indexOf(id) + 2) : [id]);
  /**
   * Verteilt die Spiele auf die Scheiben. Eine angefangene Paarung behält ihre Scheibe bis zum letzten Leg, auf die
   * freien kommen die nächsten Paarungen, deren Spieler nicht gerade woanders werfen (bei jeder gegen jeden möglich).
   * Ergebnis: [{ nr, match, busy }], busy = angefangen, sonst nur ein Vorschlag. Mit einer Scheibe leer.
   */
  function assign(t, p) {
    const count = t.boards || 1, out = count > 1 ? Array.from({ length: count }, (_, i) => ({ nr: i + 1, match: null, busy: false })) : [];
    for (const m of p.matches) m.board = null;
    p.playing = new Set();
    const put = (slot, m, busy) => { Object.assign(slot, { match: m, busy }); m.board = slot.nr; };
    const started = [...p.running, ...p.ready.filter(m => m.games.length)], homeless = [];
    for (const m of started) {
      p.playing.add(m.a).add(m.b);
      const last = t.games.filter(g => g.match === m.key && g.board && g.status !== 'aborted' && g.players.includes(m.a) && g.players.includes(m.b)).at(-1);
      const slot = last && out.find(s => s.nr === last.board && !s.match);
      if (slot) put(slot, m, true); else homeless.push(m);
    }
    for (const m of homeless) { const slot = out.find(s => !s.match); if (slot) put(slot, m, true); }
    const taken = new Set(p.playing);
    for (const slot of out) {
      const m = !slot.match && p.ready.find(x => !x.games.length && !x.board && !taken.has(x.a) && !taken.has(x.b));
      if (m) { put(slot, m, false); taken.add(m.a).add(m.b); }
    }
    return out;
  }
  function plan(cup) {
    const t = { ...cup, players: cup.doubles ? cup.players.filter((_, i) => i % 2 === 0) : cup.players };
    const p = t.kind === 'ko' ? knockout(t) : league(t);
    p.matches = [...p.rounds.flatMap(r => r.matches), ...(p.third ? [p.third] : [])];
    if (p.third) p.matches.splice(-2, 2, p.third, p.matches.at(-2)); // Platz 3 vor dem Finale
    p.running = p.matches.filter(m => m.open && !m.winner);
    p.ready = p.matches.filter(m => m.a && m.b && !m.winner && !m.open);
    p.boards = assign(t, p);
    return p;
  }
  /** Reihenfolge am Board: Der Anwurf wechselt mit jedem Leg. */
  const throwing = (t, m) => {
    const [x, y] = ((m.legs[0] + m.legs[1]) % 2 ? [m.b, m.a] : [m.a, m.b]).map(id => team(t, id));
    return x.flatMap((id, i) => [id, y[i]]);
  };

  return { plan, seeds, team, throwing };
})();
if (typeof module !== 'undefined') module.exports = Tournament;
