'use strict';
/**
 * Hell oder dunkel (je Gerät) und die Farben der Seite (vom Admin, für alle). Läuft vor dem ersten Zeichnen,
 * damit die Seite nicht erst in den falschen Farben aufblitzt. Die Grundwerte stehen in style.css; hier werden nur
 * die Farben überschrieben, die von der Vorgabe abweichen, samt Zwischentönen und lesbarer Schrift darauf.
 */
const Theme = (() => {
  // Vorgaben wie COLORS in server.py
  const DEFAULTS = { farbe: '#0b5d45', farbe_rot: '#f23c14', farbe_gruen: '#17d32b', hell_hintergrund: '#eef2f4', hell_text: '#14222b', dunkel_hintergrund: '#13212a', dunkel_text: '#edf3f5' };
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* gilt dann bis zum Neuladen */ } };

  const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  /** Mischt zwei Farben; share ist der Anteil von b. */
  const mix = (a, b, share) => { const y = rgb(b); return '#' + rgb(a).map((v, i) => Math.round(v + (y[i] - v) * share).toString(16).padStart(2, '0')).join(''); };
  const luminance = c => { const [r, g, b] = rgb(c).map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => m - n); return (y + 0.05) / (x + 0.05); };
  const textOn = c => ['#ffffff', '#14222b'].find(t => contrast(t, c) >= 4.5) || '#000000';
  /** Mischt so viel "ink" in die Farbe, bis sie auf allen Flächen lesbar ist. */
  function readable(color, ink, grounds) {
    for (let share = 0; share < 1; share += 0.05) { const c = mix(color, ink, share); if (grounds.every(g => contrast(c, g) >= 4.5)) return c; }
    return ink;
  }

  /** Abweichungen von style.css als { Variable: Farbe }. */
  function tones(colors, dark) {
    const c = { ...DEFAULTS, ...colors }, [bgKey, inkKey] = dark ? ['dunkel_hintergrund', 'dunkel_text'] : ['hell_hintergrund', 'hell_text'];
    const bg = c[bgKey], ink = c[inkKey], out = {}, own = key => c[key] !== DEFAULTS[key], ground = own(bgKey) || own(inkKey), deep = luminance(bg) < 0.3;
    const panel = deep ? mix(bg, '#ffffff', 0.05) : '#ffffff';
    if (ground) {
      const key = deep ? mix(bg, '#ffffff', 0.1) : '#ffffff', flat = [bg, panel];
      Object.assign(out, { ground: bg, panel, ink: readable(ink, textOn(panel), [bg, panel]), soft: readable(mix(ink, bg, 0.35), ink, flat), line: mix(bg, ink, 0.18), key, 'key-down': mix(key, ink, 0.18),
        red: ['#c3273a', '#ff8590'].sort((a, b) => contrast(b, bg) - contrast(a, bg))[0] });
    }
    if (ground || own('farbe')) {
      const on = textOn(c.farbe);
      Object.assign(out, { go: ['#5dff7f', '#0a5c1f'].sort((a, b) => contrast(b, c.farbe) - contrast(a, c.farbe))[0], field: c.farbe, 'on-field': on, shade: rgb(on).join(' '), 'field-soft': readable(mix(on, c.farbe, 0.25), on, [c.farbe]), link: readable(c.farbe, ink, [bg, panel]) });
    }
    if (own('farbe_rot')) out['board-red'] = c.farbe_rot;
    if (own('farbe_gruen')) out['board-green'] = c.farbe_gruen;
    return out;
  }
  const NAMES = ['ground', 'panel', 'ink', 'soft', 'line', 'key', 'key-down', 'red', 'field', 'on-field', 'go', 'shade', 'field-soft', 'link', 'board-red', 'board-green'];
  /** Auf ein Element anwenden: die ganze Seite oder eine Vorschau. */
  function paint(el, colors, dark) {
    const values = tones(colors, dark);
    el.dataset.theme = dark ? 'dark' : 'light';
    for (const n of NAMES) if (values[n]) el.style.setProperty('--' + n, values[n]); else el.style.removeProperty('--' + n);
    el.style.colorScheme = values.ground ? (luminance(values.ground) < 0.3 ? 'dark' : 'light') : '';
  }

  const system = matchMedia('(prefers-color-scheme: dark)');
  let mode = read('darts-theme', 'auto'), colors = read('darts-colors', {});
  function apply() {
    paint(document.documentElement, colors, mode === 'auto' ? system.matches : mode === 'dark');
    document.querySelector('meta[name=theme-color]').content = colors.farbe || DEFAULTS.farbe;
  }
  system.addEventListener('change', apply);
  apply();
  return {
    DEFAULTS, contrast, rgb, paint,
    get: () => mode,
    set(next) { mode = next; write('darts-theme', next); apply(); },
    colors(next) { colors = next; write('darts-colors', next); apply(); },
  };
})();
