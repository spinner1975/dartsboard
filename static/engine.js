'use strict';
/**
 * Spielregeln. Ein Spiel ist eine Liste von Ereignissen; der Spielstand entsteht, indem man sie der Reihe nach
 * anwendet. Rückgängig heißt: letztes Ereignis weglassen und neu rechnen.
 *
 * Ereignisse: "T20", "D25" (Bull), "S25", "M" (daneben), "=60" (Summe einer Aufnahme), "=40/2" (Checkout mit
 * 2 Darts), {t:"add",p}, {t:"rm",p}, {t:"order",o:[...]}, {t:"on"} (nach dem Sieg um die Plätze weiterspielen, nur
 * 301 bis 1001 und Cricket), {t:"end"} (dabei vorzeitig aufhören).
 * {t:"swap"} (vor dem ersten Wurf beginnt der Nächste).
 *
 * Doppel (nur im Turnier, 301 bis 1001 und Cricket): config.teams = [[1, 2], [3, 4]]. Partner teilen sich den
 * Punktestand, die Aufnahmen gehören weiter dem, der geworfen hat.
 */
const Darts = (() => {
  // Felder im Uhrzeigersinn, oben beginnend
  const WHEEL = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const FOX_START = 2; // Der Fuchs beginnt auf der 18

  const parse = e => (e === 'M' ? { m: 0, n: 0 } : { m: ' SDT'.indexOf(e[0]), n: +e.slice(1) });
  const isDart = e => typeof e === 'string' && e[0] !== '=';

  // ---------- Was mit wie vielen Darts möglich ist ----------
  const ALL = [];
  for (const m of [3, 1, 2]) for (let n = 20; n >= 1; n--) ALL.push({ e: ' SDT'[m] + n, m, s: m * n });
  ALL.push({ e: 'S25', m: 1, s: 25 }, { e: 'D25', m: 2, s: 50 });
  const closes = (m, out) => out === 'single' || m === 2 || (out === 'master' && m === 3);
  const FAVOURITE = ['D20', 'D16', 'D18', 'D12', 'D8', 'D10', 'D14', 'D6', 'D4', 'D2'];
  const LAST = {
    double: ALL.filter(d => d.m === 2),
    master: ALL.filter(d => d.m > 1),
    single: ALL.slice(),
  };
  const rank = d => { const i = FAVOURITE.indexOf(d.e); return i < 0 ? (d.e === 'D25' ? 30 : 20) : i; };
  LAST.double.sort((a, b) => rank(a) - rank(b));
  LAST.master.sort((a, b) => (a.m === 2 ? rank(a) : 40 - a.s / 3) - (b.m === 2 ? rank(b) : 40 - b.s / 3));
  LAST.single.sort((a, b) => (a.m === 1 ? 0 : a.m) - (b.m === 1 ? 0 : b.m) || b.s - a.s);
  // Für die Würfe davor lieber einfache Felder, wenn sie reichen; sonst hohe Triples
  const SETUP = [...ALL.filter(d => d.m === 1 && d.s <= 20), ...ALL.filter(d => d.m === 3), ALL.find(d => d.e === 'S25'),
    ALL.find(d => d.e === 'D25'), ...ALL.filter(d => d.m === 2 && d.s < 50)];

  const paths = new Map();
  /** Vorschlag zum Ausmachen: kürzester Weg mit höchstens "darts" Würfen oder null. */
  function checkout(left, out, darts) {
    const key = left + out + darts;
    if (!paths.has(key)) paths.set(key, find());
    return paths.get(key);
    function find() {
      if (left < 1 || left > 180) return null;
      const last = (rest, limit = 99) => LAST[out].find((d, i) => d.s === rest && i < limit);
      const one = last(left);
      if (one) return [one.e];
      if (darts > 1) {
        for (const limit of [8, 99]) for (const a of SETUP) { const z = last(left - a.s, limit); if (z) return [a.e, z.e]; }
      }
      if (darts > 2) {
        const high = [...ALL.filter(d => d.m === 3), ...SETUP];
        for (const limit of [8, 99]) for (const a of high) for (const b of SETUP) {
          const z = last(left - a.s - b.s, limit);
          if (z) return [a.e, b.e, z.e];
        }
      }
      return null;
    }
  }

  const totals = new Set([0]);
  for (let i = 0; i < 3; i++) for (const t of [...totals]) for (const d of ALL) totals.add(t + d.s);
  const possibleTotal = s => totals.has(s);
  /** Mit genau "darts" Würfen ausgemacht möglich? Danebengeworfene zählen mit. */
  const canFinish = (left, out, darts) => { const way = checkout(left, out, darts); return !!way && way.length <= darts; };

  // ---------- Spielstand ----------
  class Game {
    constructor(mode, config, events = []) {
      this.mode = mode;
      this.config = config;
      this.players = new Map();
      this.order = [];
      this.turn = null; // angefangene Aufnahme
      this.last = null; // zuletzt beendete Aufnahme
      this.over = false;
      this.winners = [];
      this.shanghai = false;
      this.places = []; // X01 und Cricket: wer fertig ist, der Reihe nach
      this.playOn = false; // es geht nur noch um die Plätze, der Sieger steht fest
      for (const id of config.players) this.join(id);
      this.cur = mode === 'fox' ? config.fox : this.order[0];
      for (const e of events) this.apply(e);
    }

    join(id) {
      let p = this.players.get(id);
      if (!p) {
        p = { id, active: true, turns: [], done: false };
        const score = this.mode === 'x01' ? { left: this.config.start, in: this.config.in === 'single' }
          : this.mode === 'cricket' ? { marks: Object.fromEntries(this.config.numbers.map(n => [n, 0])), points: 0 } : {};
        if (this.config.teams) {
          const mate = this.members(id).map(x => this.players.get(x)).find(Boolean), pool = p.pool = mate ? mate.pool : score;
          for (const key of Object.keys(pool)) Object.defineProperty(p, key, { get: () => pool[key], set: v => { pool[key] = v; } });
        } else Object.assign(p, score);
        if (this.mode === 'shanghai') p.points = 0;
        if (this.mode === 'clock') p.pos = 1;
        if (this.mode === 'fox') {
          const fox = this.players.get(this.config.fox);
          p.fox = id === this.config.fox;
          p.pos = p.fox ? 0 : (fox ? fox.pos : 0) - this.config.lead;
          p.hits = 0;
        }
        this.players.set(id, p);
      }
      p.active = true;
      this.order.push(id);
    }

    /** Wer mit "id" zusammen spielt, er selbst eingeschlossen. */
    members(id) { return (this.config.teams || []).find(t => t.includes(id)) || [id]; }
    /** Je Team einer, ohne Teams jeder Spieler. */
    sides() { return this.active().filter((p, i, all) => all.findIndex(q => this.members(q.id).includes(p.id)) === i); }
    /** Aufnahmen eines Teams in der Reihenfolge, in der sie geworfen wurden. */
    sideTurns(p) {
      const all = this.order.filter(id => this.members(p.id).includes(id)).map(id => this.players.get(id).turns);
      if (all.length < 2) return p.turns;
      return Array.from({ length: all[0].length + all[1].length }, (_, i) => all[i % 2][i >> 1]);
    }

    get current() { return this.players.get(this.cur); }
    get dartsLeft() { return 3 - (this.turn ? this.turn.darts.length : 0); }
    active() { return this.order.map(id => this.players.get(id)); }

    /** Zahl, auf die der Spieler jetzt werfen muss (Training), sonst null. */
    target(p) {
      if (this.mode === 'shanghai') return Math.min(this.rounds(p) + 1, this.config.rounds);
      if (this.mode === 'clock') return p.pos > 20 ? 25 : p.pos;
      if (this.mode === 'fox') return WHEEL[(FOX_START + p.pos + 20) % 20];
      return null;
    }
    rounds(p) { return p.turns.length - (this.turn && this.turn.p === p.id ? 1 : 0); }

    /** Darf dieses Ereignis jetzt kommen? Liefert einen Grund oder "". */
    refuse(e) {
      if (typeof e === 'string') {
        if (this.over) return 'Das Spiel ist schon entschieden.';
        if (e[0] !== '=') return '';
        if (this.mode !== 'x01') return 'Eine Summe geht nur bei 301 bis 1001.';
        if (this.turn) return 'Diese Aufnahme hat schon mit einzelnen Würfen begonnen.';
        return possibleTotal(parseInt(e.slice(1), 10)) ? '' : 'Diese Summe ist mit drei Darts nicht möglich.';
      }
      if (e.t === 'swap') return this.canSwap() ? '' : 'Tauschen geht nur vor dem ersten Wurf.';
      if (e.t === 'on') return this.canPlayOn() ? '' : 'Hier gibt es keine Plätze mehr auszuspielen.';
      if (this.over) return 'Das Spiel ist schon entschieden.';
      if (e.t === 'end') return this.playOn ? '' : 'Es gibt noch keinen Sieger.';
      if (e.t === 'rm' && this.places.includes(e.p)) return 'Wer schon fertig ist, behält seinen Platz.';
      if (e.t === 'rm' && this.order.length < 2) return 'Der letzte Spieler kann nicht rausgenommen werden.';
      if (e.t === 'rm' && this.mode === 'fox' && e.p === this.config.fox) return 'Ohne Fuchs geht die Fuchsjagd nicht weiter.';
      if (e.t === 'rm' && this.mode === 'fox' && this.order.length < 3) return 'Der Fuchs braucht mindestens einen Jäger.';
      return '';
    }

    apply(e) {
      if (this.refuse(e)) return;
      if (typeof e !== 'string') { this.roster(e); return; }
      const p = this.current;
      if (!this.turn) {
        this.turn = { p: p.id, darts: [], score: 0, bust: false, start: p.left, wasIn: p.in };
        p.turns.push(this.turn);
      }
      const end = e[0] === '=' ? this.total(p, e) : this.dart(p, e);
      if (this.over || end || this.turn.darts.length >= 3) this.finishTurn(p);
    }

    total(p, e) {
      const t = this.turn, [sum, count] = e.slice(1).split('/').map(Number);
      const rest = p.left - sum, out = this.config.out;
      t.sum = sum;
      t.used = 3;
      if (sum) p.in = true;
      if (rest < 0 || (rest === 1 && out !== 'single') || (rest === 0 && !canFinish(sum, out, 3))) {
        t.bust = true;
        p.in = t.wasIn;
      } else {
        p.left = rest;
        t.score = sum;
        if (!rest) { t.used = count || 3; t.out = true; this.finish(p); }
      }
      return true;
    }

    dart(p, e) {
      const { m, n } = parse(e), t = this.turn, d = { e, m, n, s: m * n, hit: false };
      t.darts.push(d);
      // "shanghai" heißt schon die Eigenschaft für den Sofortsieg
      return this.mode === 'shanghai' ? this.shanghaiDart(p, d, t) : this[this.mode](p, d, t);
    }

    x01(p, d, t) {
      d.left = p.left;
      if (!p.in) {
        if (d.m !== 2) { d.waiting = true; return false; }
        p.in = true;
      }
      const rest = p.left - d.s, out = this.config.out;
      if (rest < 0 || (rest === 1 && out !== 'single') || (rest === 0 && !closes(d.m, out))) {
        t.bust = true;
        t.score = 0;
        p.left = t.start;
        p.in = t.wasIn;
        return true;
      }
      p.left = rest;
      t.score += d.s;
      d.hit = d.s > 0;
      if (rest) return false;
      t.out = true;
      this.finish(p);
      return true;
    }

    cricket(p, d, t) {
      d.marks = 0;
      if (!(d.n in p.marks)) return false;
      const open = this.active().some(o => o !== p && o.marks[d.n] < 3);
      for (let i = 0; i < d.m; i++) {
        if (p.marks[d.n] < 3) p.marks[d.n]++;
        else if (open) { p.points += d.n; t.score += d.n; } else break;
        d.marks++;
      }
      d.hit = d.marks > 0;
      this.checkCricket();
      return p.done;
    }
    /** Fertig ist, wer alles zu und die meisten Punkte hat. Um die Plätze zählen nur noch die Übrigen: Ist einer
        fertig, kann ein anderer, der schon alles zu hat, damit ebenfalls fertig sein. */
    checkCricket() {
      while (!this.over) {
        const all = this.unfinished(), top = Math.max(...all.map(p => p.points));
        const won = all.find(p => p.points === top && Object.values(p.marks).every(v => v >= 3));
        if (!won) return;
        this.finish(won);
      }
    }

    shanghaiDart(p, d, t) {
      d.target = this.target(p);
      if (d.n !== d.target) return false;
      d.hit = true;
      p.points += d.s;
      t.score += d.s;
      if (new Set(t.darts.filter(x => x.hit).map(x => x.m)).size === 3) {
        this.shanghai = true;
        t.shanghai = true;
        this.win([p.id]);
      }
      return false;
    }

    clock(p, d) {
      const { rule, bull } = this.config, target = d.target = this.target(p);
      const need = target === 25 ? 0 : { double: 2, triple: 3 }[rule] || 0;
      if (d.n !== target || (need && d.m !== need)) return false;
      d.hit = true;
      const last = bull ? 21 : 20;
      p.pos = p.pos >= last ? last + 1 : Math.min(p.pos + (rule === 'jump' ? d.m : 1), 21);
      if (p.pos > last) this.win([p.id]);
      return false;
    }

    fox(p, d) {
      d.target = this.target(p);
      if (d.n !== d.target) return false;
      d.hit = true;
      if (++p.hits < this.config.hits) return false;
      p.hits = 0;
      p.pos++;
      const fox = this.players.get(this.config.fox);
      if (p.fox ? p.pos >= 20 : p.pos >= fox.pos) this.win([p.id]);
      return false;
    }

    finishTurn(p) {
      this.last = p.turns.at(-1);
      this.turn = null;
      if (this.over) return;
      if (this.mode === 'shanghai') {
        p.done = p.turns.length >= this.config.rounds;
        if (this.checkShanghai()) return;
      }
      this.cur = this.after(p.id);
    }
    checkShanghai() {
      const all = this.active();
      if (!all.every(p => p.done)) return false;
      const top = Math.max(...all.map(p => p.points));
      this.win(all.filter(p => p.points === top).map(p => p.id));
      return true;
    }
    /** Nächster Spieler nach "id", der noch werfen darf. */
    after(id) {
      const from = this.order.indexOf(id);
      for (let i = 1; i <= this.order.length; i++) {
        const next = this.order[(from + i) % this.order.length];
        if (!this.players.get(next).done) return next;
      }
      return id;
    }

    /** Können die Übrigen nach dem Sieg noch um die Plätze spielen? */
    canPlayOn() { return ['x01', 'cricket'].includes(this.mode) && this.over && !this.playOn && !this.config.teams && this.unfinished().length > 1; }
    unfinished() { return this.active().filter(p => !p.done); }
    /** X01 ausgemacht oder Cricket geschafft: Der Erste gewinnt, danach geht es höchstens noch um die Plätze. */
    finish(p) {
      p.done = true;
      this.places.push(p.id);
      if (this.playOn) this.settle(); else this.win([p.id]);
    }
    settle() { if (this.unfinished().length < 2) { this.over = true; this.turn = null; } }

    /** Vor dem ersten Wurf darf ein anderer beginnen. Im Turnier steht es fest, bei der Fuchsjagd beginnt der Fuchs. */
    canSwap() { return !this.over && this.mode !== 'fox' && this.order.length > 1 && [...this.players.values()].every(p => !p.turns.length); }

    roster(e) {
      if (e.t === 'swap') {
        this.order = [...this.order.slice(1), this.order[0]];
        this.cur = this.order[0];
        return;
      }
      if (e.t === 'on') {
        this.playOn = true;
        this.over = false;
        if (this.mode === 'cricket') this.checkCricket();
        this.cur = this.after(this.winners[0]);
        return;
      }
      if (e.t === 'end') { this.over = true; this.turn = null; return; }
      if (e.t === 'add') {
        if (!this.order.includes(e.p)) this.join(e.p);
        return;
      }
      if (e.t === 'order') {
        const known = e.o.filter(id => this.order.includes(id));
        this.order = [...known, ...this.order.filter(id => !known.includes(id))];
        return;
      }
      if (!this.order.includes(e.p)) return;
      const next = this.after(e.p);
      if (this.cur === e.p) { this.turn = null; this.cur = next; }
      this.order = this.order.filter(id => id !== e.p);
      this.players.get(e.p).active = false;
      if (this.playOn) this.settle();
      if (this.mode === 'cricket') {
        this.checkCricket();
        if (!this.over && this.current.done) { if (this.turn) this.finishTurn(this.current); else this.cur = this.after(this.cur); }
      }
      if (this.mode === 'shanghai') this.checkShanghai();
    }

    win(ids) { this.over = true; this.winners = ids.flatMap(id => this.members(id)); }

    /** Mitspieler, die beste Platzierung zuerst. */
    ranking() {
      const value = {
        x01: p => -p.left,
        cricket: p => p.points * 100 + Object.values(p.marks).reduce((a, b) => a + b, 0),
        shanghai: p => p.points,
        clock: p => p.pos,
        fox: p => p.pos,
      }[this.mode];
      const place = p => (this.places.includes(p.id) ? this.places.indexOf(p.id) : Infinity);
      return this.sides().sort((a, b) => this.winners.includes(b.id) - this.winners.includes(a.id) || (place(a) === place(b) ? 0 : place(a) - place(b)) || value(b) - value(a));
    }

    summary(p) {
      const darts = this.sideTurns(p).reduce((a, t) => a + used(t), 0);
      switch (this.mode) {
        case 'x01': return this.winners.includes(p.id) || this.places.includes(p.id) ? `fertig mit ${darts} Darts` : `${p.left} Rest`;
        case 'clock': return this.winners.includes(p.id) ? `fertig mit ${darts} Darts` : `bei ${p.pos > 20 ? 'Bull' : p.pos}`;
        case 'fox': return p.fox ? `Fuchs, ${p.pos} von 20 Feldern` : 'Jäger';
        default: return `${p.points} Punkte`;
      }
    }

    result() {
      return { winners: this.winners, rows: this.ranking().map(p => ({ p: p.id, v: this.summary(p) })) };
    }
  }
  /** Eine fertige Aufnahme (Spieler p, seine i-te, ab 0) durch "darts" ersetzen und das Spiel damit neu durchrechnen.
      Alle anderen Aufnahmen bleiben bei ihrem Spieler. Was nach einem früheren Ende käme, fällt weg (dropped); wo jetzt
      Darts fehlen, etwa weil es kein Überwerfen mehr ist, zählen sie als daneben (filled). */
  function correct(mode, config, events, p, i, darts) {
    const old = new Game(mode, config), parts = [];
    let part = null;
    for (const e of events) {
      if (old.refuse(e)) continue;
      if (typeof e === 'string') {
        if (!old.turn) parts.push(part = { p: old.current.id, i: old.current.turns.length, list: [] });
        part.list.push(e);
      } else if (old.turn) part.list.push(e); else parts.push({ change: e });
      old.apply(e);
      if (part) part.ended = !old.turn;
    }
    const game = new Game(mode, config), out = [];
    let dropped = 0, filled = 0;
    const put = e => { if (!game.refuse(e)) { game.apply(e); out.push(e); } };
    for (const x of parts) {
      if (x.change) { put(x.change); continue; }
      if (game.over || game.current.id !== x.p) { dropped++; continue; }
      const mine = x.p === p && x.i === i;
      let ended = false;
      for (const e of mine ? darts : x.list) {
        if (typeof e !== 'string') { put(e); ended = ended || !game.turn; } else if (!ended) { put(e); ended = !game.turn; }
      }
      if (x.ended && game.turn) {
        if (!mine) filled++;
        while (game.turn) put('M');
      }
    }
    return { game, events: out, dropped, filled };
  }
  /** Geworfene Darts einer Aufnahme; überworfen zählt wie im Turnier als drei. */
  const used = t => (t.sum !== undefined ? t.used : t.bust ? 3 : t.darts.length);

  const randomCricket = () => {
    const pool = Array.from({ length: 20 }, (_, i) => i + 1), out = [];
    while (out.length < 6) out.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
    return [...out.sort((a, b) => b - a), 25];
  };

  return { WHEEL, FOX_START, Game, correct, parse, isDart, checkout, canFinish, possibleTotal, used, randomCricket,
    CRICKET: [20, 19, 18, 17, 16, 15, 25] };
})();
if (typeof module !== 'undefined') module.exports = Darts;
