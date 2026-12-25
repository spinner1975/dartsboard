'use strict';
/**
 * Dartscheibe als SVG. Doppel- und Tripelring sind breiter als auf der echten Scheibe,
 * damit man sie mit dem Finger trifft.
 */
const Board = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const R = { bull: 7, ring: 16, inner: 45, triple: 60, outer: 83, double: 98, rim: 116 };
  const svg = (tag, attrs = {}, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };
  const at = (r, deg) => [r * Math.sin(deg * Math.PI / 180), -r * Math.cos(deg * Math.PI / 180)].map(v => +v.toFixed(3));
  const wedge = (r1, r2, a) => `M${at(r1, a - 9)} L${at(r2, a - 9)} A${r2} ${r2} 0 0 1 ${at(r2, a + 9)} L${at(r1, a + 9)} A${r1} ${r1} 0 0 0 ${at(r1, a - 9)}Z`;
  const BANDS = [['S', R.ring, R.inner], ['T', R.inner, R.triple], ['S', R.triple, R.outer], ['D', R.outer, R.double]];

  /** Feld an einem Punkt der Scheibe. */
  function locate(x, y) {
    const r = Math.hypot(x, y);
    if (r <= R.bull) return 'D25';
    if (r <= R.ring) return 'S25';
    if (r > R.double) return 'M';
    const n = Darts.WHEEL[Math.floor(((Math.atan2(x, -y) * 180 / Math.PI + 369) % 360) / 18)];
    return BANDS.find(b => r <= b[2])[0] + n;
  }
  /** Mitte eines Felds, für Markierungen ohne genaue Position. */
  function centre(e, i = 0) {
    if (e === 'M') return at(107, 150 + i * 30);
    const { n } = Darts.parse(e);
    if (n === 25) return e[0] === 'D' ? [i * 3 - 3, 0] : at(11.5, i * 40);
    const r = { S: 71, T: 52.5, D: 90.5 }[e[0]];
    return at(r, Darts.WHEEL.indexOf(n) * 18 + (i - 1) * 4);
  }

  function draw() {
    const root = svg('svg', { viewBox: '-118 -118 236 236', class: 'board' });
    root.append(svg('circle', { r: R.rim, class: 'rim' }), svg('circle', { r: R.rim - 1.6, class: 'hoop' }));
    const parts = [];
    const part = (el, seg, n) => { el.dataset.seg = seg; el.dataset.n = n; parts.push(el); root.append(el); };
    const labels = [];
    Darts.WHEEL.forEach((n, i) => {
      const a = i * 18, odd = i % 2 ? 'b' : 'a';
      for (const [m, r1, r2] of BANDS) part(svg('path', { d: wedge(r1, r2, a), class: `${m === 'S' ? 'single' : 'multi'} ${odd}` }), m + n, n);
      const [x, y] = at(107, a);
      const label = svg('text', { x, y, class: 'num' }, String(n));
      label.dataset.n = n;
      labels.push(label);
      root.append(label);
    });
    part(svg('circle', { r: R.ring, class: 'multi b' }), 'S25', 25);
    part(svg('circle', { r: R.bull, class: 'multi a' }), 'D25', 25);
    return { root, parts, labels };
  }

  const speak = e => {
    if (e === 'M') return 'Daneben';
    if (e[0] === '=') return e.slice(1).split('/')[0];
    const { m, n } = Darts.parse(e);
    return n === 25 ? (m === 2 ? 'Bull' : '25') : `${['', '', 'Doppel ', 'Triple '][m]}${n}`;
  };

  /**
   * Scheibe zur Eingabe: Finger auflegen zeigt das Feld groß an, verschieben korrigiert, loslassen zählt.
   */
  function input(onDart) {
    const { root, parts, labels } = draw();
    const marks = svg('g', { class: 'marks' });
    root.append(marks);
    root.setAttribute('role', 'img');
    root.setAttribute('aria-label', 'Dartscheibe. Feld antippen. Mit der Tastatur geht die Eingabe über das Zahlenfeld.');
    const lens = document.createElement('div');
    lens.className = 'lens';
    lens.hidden = true;
    const box = document.createElement('div');
    box.className = 'board-box';
    box.append(root, lens);
    let active = null, seg = null, point = null;

    const show = ev => {
      const b = root.getBoundingClientRect(), scale = 236 / b.width;
      point = [(ev.clientX - b.left) * scale - 118, (ev.clientY - b.top) * scale - 118];
      seg = locate(...point);
      for (const p of parts) p.classList.toggle('hot', p.dataset.seg === seg);
      lens.textContent = speak(seg);
      lens.hidden = false;
      const x = ev.clientX - b.left, y = ev.clientY - b.top;
      lens.style.left = Math.max(60, Math.min(b.width - 60, x)) + 'px';
      lens.style.top = (y < 110 ? y + 56 : y - 88) + 'px';
    };
    const stop = () => {
      active = null;
      lens.hidden = true;
      for (const p of parts) p.classList.remove('hot');
    };
    root.addEventListener('pointerdown', ev => {
      if (active !== null || ev.button) return;
      active = ev.pointerId;
      root.setPointerCapture(active);
      show(ev);
    });
    root.addEventListener('pointermove', ev => { if (ev.pointerId === active) show(ev); });
    root.addEventListener('pointerup', ev => {
      if (ev.pointerId !== active) return;
      show(ev);
      const hit = seg, where = point;
      stop();
      onDart(hit, where);
    });
    root.addEventListener('pointercancel', stop);
    root.addEventListener('contextmenu', ev => ev.preventDefault());

    return {
      el: box,
      /** targets: Zahlen, die gerade zählen (null = alle). darts: [{e, at}] der laufenden Aufnahme, mit "old" der vorigen. */
      update(targets, darts, old) {
        for (const p of [...parts, ...labels]) p.classList.toggle('off', !!targets && !targets.has(+p.dataset.n));
        marks.replaceChildren(...darts.map((d, i) => {
          const [cx, cy] = d.at || centre(d.e, i);
          return svg('circle', { cx, cy, r: 4, class: old ? 'pin old' : 'pin' });
        }));
      },
    };
  }

  /** Scheibe als Trefferbild: je dunkler, desto öfter getroffen. counts: {"T20": 12, ...} */
  function heat(counts) {
    const { root, parts } = draw();
    root.classList.add('heat');
    const most = Math.max(1, ...Object.entries(counts).filter(([k]) => k !== 'M').map(([, v]) => v));
    for (const p of parts) {
      const c = counts[p.dataset.seg] || 0;
      p.dataset.step = c ? Math.max(1, Math.ceil(Math.sqrt(c / most) * 6)) : 0;
      p.append(svg('title', {}, `${speak(p.dataset.seg)}: ${c}`));
    }
    root.setAttribute('role', 'img');
    root.setAttribute('aria-label', 'Trefferbild auf der Dartscheibe, die Zahlen stehen in der Liste daneben');
    return root;
  }

  return { svg, draw, input, heat, speak };
})();
