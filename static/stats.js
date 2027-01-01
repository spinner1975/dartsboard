'use strict';
/** Auswertung: rechnet jedes Spiel mit den Regeln aus engine.js nach und zählt zusammen. */
const Stats = (() => {
  const blank = () => ({
    games: 0, versus: 0, wins: 0, darts: 0, hits: {}, busts: 0,
    x01: { games: 0, points: 0, darts: 0, first: 0, firstDarts: 0, high: 0, n60: 0, n100: 0, n140: 0, n180: 0,
      checkout: 0, finished: 0, tries: 0, doubles: 0, best: {} },
    cricket: { games: 0, marks: 0, darts: 0, points: 0, best: 0 },
    shanghai: { games: 0, points: 0, best: 0, shanghais: 0, throws: 0, hits: 0 },
    clock: { games: 0, throws: 0, hits: 0, best: 0, finished: 0 },
    fox: { games: 0, throws: 0, hits: 0, asFox: 0, foxWins: 0, asHunter: 0, hunterWins: 0 },
    numbers: {}, // Zielzahl im Training -> [Würfe, Treffer]
  });

  const load = g => new Darts.Game(g.mode, g.config, g.events);

  /** Einen Spieler aus einem gerechneten Spiel zu "s" dazuzählen. */
  function add(s, game, id) {
    const p = game.players.get(id);
    if (!p || !p.turns.length) return s;
    const won = game.winners.includes(id), many = [...game.players.values()].filter(q => q.turns.length).length > 1;
    s.games++;
    if (many && (game.over || game.winners.length)) { s.versus++; if (won) s.wins++; }
    const m = s[game.mode];
    m.games++;
    let darts = 0;
    for (const t of p.turns) {
      darts += Darts.used(t);
      for (const d of t.darts) s.hits[d.e] = (s.hits[d.e] || 0) + 1;
    }
    s.darts += darts;
    if (game.mode === 'x01') {
      m.darts += darts;
      p.turns.forEach((t, i) => {
        m.points += t.score;
        if (i < 3) { m.first += t.score; m.firstDarts += Darts.used(t); }
        if (t.bust) s.busts++;
        m.high = Math.max(m.high, t.score);
        if (t.score === 180) m.n180++;
        else if (t.score >= 140) m.n140++;
        else if (t.score >= 100) m.n100++;
        else if (t.score >= 60) m.n60++;
        if (t.out) { m.finished++; m.checkout = Math.max(m.checkout, t.score); }
        if (game.config.out === 'double') {
          for (const d of t.darts) {
            // Versuch auf Doppel: Der Rest war mit einem Dart auszumachen
            if (!d.waiting && (d.left === 50 || (d.left <= 40 && d.left % 2 === 0))) { m.tries++; if (d.m === 2 && d.s === d.left) m.doubles++; }
          }
        }
      });
      if (p.done && !game.config.teams) m.best[game.config.start] = Math.min(m.best[game.config.start] || Infinity, darts);
    } else if (game.mode === 'cricket') {
      const marks = p.turns.reduce((a, t) => a + t.darts.reduce((b, d) => b + d.marks, 0), 0);
      m.marks += marks;
      m.darts += darts;
      m.points += p.turns.reduce((a, t) => a + t.score, 0); // im Doppel gehört p.points dem Team
      m.best = Math.max(m.best, ...p.turns.map(t => t.darts.reduce((b, d) => b + d.marks, 0)));
    } else {
      for (const t of p.turns) for (const d of t.darts) {
        const n = s.numbers[d.target] = s.numbers[d.target] || [0, 0];
        n[0]++;
        m.throws++;
        if (d.hit) { n[1]++; m.hits++; }
      }
      if (game.mode === 'shanghai') {
        m.points += p.points;
        m.best = Math.max(m.best, p.points);
        if (p.turns.some(t => t.shanghai)) m.shanghais++;
      } else if (game.mode === 'clock') {
        if (won) { m.finished++; m.best = Math.min(m.best || Infinity, darts); }
      } else if (game.over) {
        if (p.fox) { m.asFox++; if (won) m.foxWins++; } else { m.asHunter++; if (won) m.hunterWins++; }
      }
    }
    return s;
  }

  const ratio = (a, b, f = 1) => (b ? a / b * f : null);
  /** Wichtigste Kennzahl je Spielart, für Verlaufskurve und Vergleich. */
  const KEY = {
    x01: { label: 'Schnitt pro Aufnahme', short: 'Schnitt', digits: 1, get: s => ratio(s.x01.points, s.x01.darts, 3) },
    cricket: { label: 'Treffer pro Aufnahme', short: 'Treffer', digits: 2, get: s => ratio(s.cricket.marks, s.cricket.darts, 3) },
    shanghai: { label: 'Punkte pro Spiel', short: 'Punkte', digits: 1, get: s => ratio(s.shanghai.points, s.shanghai.games) },
    clock: { label: 'Trefferquote', short: 'Quote', digits: 0, unit: ' %', get: s => ratio(s.clock.hits, s.clock.throws, 100) },
    fox: { label: 'Trefferquote', short: 'Quote', digits: 0, unit: ' %', get: s => ratio(s.fox.hits, s.fox.throws, 100) },
  };
  /** Verlauf eines Spielers, älteste Spiele zuerst: je Spiel der Wert (v) und der Schnitt über die letzten "span" Spiele (avg).
      Dafür zählen alle Darts dieser Spiele zusammen, ein langes Spiel wiegt also mehr als ein kurzes. */
  function course(mode, games, id, span = 5) {
    const own = games.map(x => ({ x, v: KEY[mode].get(add(blank(), x.game, id)) })).filter(t => t.v !== null);
    return own.map((t, i) => ({ ...t, avg: KEY[mode].get(own.slice(Math.max(0, i - span + 1), i + 1).reduce((s, q) => add(s, q.x.game, id), blank())) }));
  }
  const num = (v, digits = 0, unit = '') => (v === null || v === undefined || !isFinite(v) ? '–'
    : v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + unit);
  const key = (mode, s) => num(KEY[mode].get(s), KEY[mode].digits, KEY[mode].unit);

  /** Kennzahlen einer Spielart als [Bezeichnung, Wert]. */
  function facts(mode, s) {
    const m = s[mode];
    if (mode === 'x01') {
      return [['Schnitt pro Aufnahme', key(mode, s)], ['Schnitt pro Wurf', num(ratio(m.points, m.darts), 2)], ['Schnitt der ersten 9 Darts', num(ratio(m.first, m.firstDarts, 3), 1)],
        ['Höchste Aufnahme', num(m.high)], ['Höchstes Checkout', m.finished ? num(m.checkout) : '–'],
        ['Doppelquote', m.tries ? `${num(m.doubles / m.tries * 100, 0, ' %')} (${m.doubles} von ${m.tries})` : '–'],
        ['180er', num(m.n180)], ['140 bis 179', num(m.n140)], ['100 bis 139', num(m.n100)], ['60 bis 99', num(m.n60)],
        ['Überworfen', num(s.busts)],
        ...Object.entries(m.best).map(([start, d]) => [`Schnellstes ${start}`, `${d} Darts`])];
    }
    if (mode === 'cricket') {
      return [['Treffer pro Aufnahme', key(mode, s)], ['Beste Aufnahme', `${m.best} Treffer`], ['Punkte pro Spiel', num(ratio(m.points, m.games), 1)]];
    }
    const quota = ['Trefferquote', num(ratio(m.hits, m.throws, 100), 0, ' %')];
    if (mode === 'shanghai') return [['Punkte pro Spiel', key(mode, s)], ['Bestes Spiel', `${m.best} Punkte`], quota, ['Shanghais', num(m.shanghais)]];
    if (mode === 'clock') return [quota, ['Schnellste Runde', m.best ? `${m.best} Darts` : '–'], ['Gewonnen oder fertig', num(m.finished)]];
    return [quota, ['Als Fuchs entkommen', `${m.foxWins} von ${m.asFox}`], ['Als Jäger gefangen', `${m.hunterWins} von ${m.asHunter}`]];
  }

  // ---------- Alle Würfe, quer durch die Spielarten ----------
  const blankTotal = () => ({ games: 0, darts: 0, points: 0, single: 0, double: 0, triple: 0, miss: 0, bull: 0, t20: 0, hits: {}, modes: {} });

  /** Jeden geworfenen Dart eines Spielers zählen, auch aus laufenden und abgebrochenen Spielen.
      Punkte sind der Wert des getroffenen Felds, egal ob er im Spiel gezählt hat. */
  function addTotal(s, game, id) {
    const p = game.players.get(id);
    if (!p || !p.turns.length) return s;
    let darts = 0, points = 0;
    for (const t of p.turns) {
      darts += Darts.used(t);
      if (t.sum !== undefined) points += t.sum;
      for (const d of t.darts) {
        s.hits[d.e] = (s.hits[d.e] || 0) + 1;
        if (d.e === 'M') { s.miss++; continue; }
        const times = 'SDT'.indexOf(d.e[0]) + 1, field = +d.e.slice(1);
        points += times * field;
        s[['single', 'double', 'triple'][times - 1]]++;
        if (field === 25) s.bull++;
        if (d.e === 'T20') s.t20++;
      }
    }
    if (!darts) return s;
    s.games++;
    s.darts += darts;
    s.points += points;
    const m = s.modes[game.mode] = s.modes[game.mode] || { games: 0, darts: 0, points: 0 };
    m.games++;
    m.darts += darts;
    m.points += points;
    return s;
  }

  /** Feldarten gibt es nur für einzeln erfasste Darts, nicht für eingetippte Summen. */
  function totalFacts(s) {
    const single = s.single + s.double + s.triple + s.miss;
    const share = n => (single ? `${num(n)} (${num(n / single * 100, 0, ' %')})` : '–');
    return [['Geworfene Darts', num(s.darts)], ['Geworfene Punkte', num(s.points)], ['Schnitt pro Wurf', num(ratio(s.points, s.darts), 2)],
      ['Schnitt pro 3 Darts', num(ratio(s.points, s.darts, 3), 1)], ['Einfach', share(s.single)], ['Doppel', share(s.double)],
      ['Triple', share(s.triple)], ['Bull', share(s.bull)], ['Triple 20', share(s.t20)], ['Daneben', share(s.miss)]];
  }

  return { blank, load, add, KEY, key, course, num, facts, blankTotal, addTotal, totalFacts };
})();
if (typeof module !== 'undefined') module.exports = Stats;
