'use strict';
/**
 * QR-Code für einen Text (Byte-Modus, Fehlerkorrektur M, Version 1 bis 15, also bis 412 Bytes).
 * Liefert ein Feld aus Zeilen, true = dunkel. Der weiße Rand (4 Felder) kommt beim Zeichnen dazu.
 */
function qrCode(text) {
  // Je Version: Prüfbytes pro Block, Zahl der Blöcke
  const CHECK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
  const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];
  const data = new TextEncoder().encode(text);
  const total = v => { // Bytes, die in Version v passen
    let bits = (16 * v + 128) * v + 64;
    if (v > 1) {
      const n = Math.floor(v / 7) + 2;
      bits -= (25 * n - 10) * n - 55;
      if (v > 6) bits -= 36;
    }
    return bits >> 3;
  };
  const room = v => total(v) - CHECK[v] * BLOCKS[v];
  const lengthBits = v => (v < 10 ? 8 : 16);
  let version = 1;
  while (version < 16 && 4 + lengthBits(version) + data.length * 8 > room(version) * 8) version++;
  if (version > 15) throw new Error('Der Text ist zu lang für den QR-Code.');

  // Inhalt mit Kennung, Länge und Füllbytes
  const bits = [];
  const put = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push(value >> i & 1); };
  put(4, 4);
  put(data.length, lengthBits(version));
  data.forEach(byte => put(byte, 8));
  put(0, Math.min(4, room(version) * 8 - bits.length));
  put(0, (8 - bits.length % 8) % 8);
  for (let fill = 0xEC; bits.length < room(version) * 8; fill ^= 0xEC ^ 0x11) put(fill, 8);
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // Prüfbytes (Reed-Solomon)
  const times = (a, b) => {
    let z = 0;
    for (let i = 7; i >= 0; i--) z = z << 1 ^ (z >> 7) * 0x11D ^ (b >> i & 1) * a;
    return z;
  };
  const degree = CHECK[version], divisor = Array(degree).fill(0);
  divisor[degree - 1] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = times(root, 2)) {
    for (let j = 0; j < degree; j++) divisor[j] = times(divisor[j], root) ^ (divisor[j + 1] || 0);
  }
  const checkBytes = block => {
    const rest = Array(degree).fill(0);
    for (const byte of block) {
      const factor = byte ^ rest.shift();
      rest.push(0);
      divisor.forEach((d, i) => { rest[i] ^= times(d, factor); });
    }
    return rest;
  };
  const count = BLOCKS[version], short = Math.floor(room(version) / count), long = room(version) % count;
  const blocks = [];
  for (let i = 0, at = 0; i < count; i++) {
    const size = short + (i >= count - long ? 1 : 0);
    blocks.push(bytes.slice(at, at += size));
  }
  const checks = blocks.map(checkBytes), stream = [];
  for (let i = 0; i <= short; i++) blocks.forEach(b => { if (i < b.length) stream.push(b[i]); });
  for (let i = 0; i < degree; i++) checks.forEach(c => stream.push(c[i]));

  // Feste Muster
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array(size).fill(false));
  const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { grid[y][x] = !!dark; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
    }
  }
  if (version > 1) {
    const n = Math.floor(version / 7) + 2, step = Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2, places = [6];
    for (let at = size - 7; places.length < n; at -= step) places.splice(1, 0, at);
    places.forEach((cx, i) => places.forEach((cy, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
  }
  if (version > 6) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = rest << 1 ^ (rest >> 11) * 0x1F25;
    const info = version << 12 | rest;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + i % 3, b = Math.floor(i / 3);
      set(a, b, info >> i & 1);
      set(b, a, info >> i & 1);
    }
  }
  const format = mask => { // Fehlerkorrektur M hat die Kennung 0
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = rest << 1 ^ (rest >> 9) * 0x537;
    const info = (mask << 10 | rest) ^ 0x5412, bit = i => info >> i & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);

  // Daten im Zickzack von rechts unten
  let at = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = (right + 1 & 2) === 0 ? size - 1 - i : i;
      if (!fixed[y][x] && at < stream.length * 8) { grid[y][x] = !!(stream[at >> 3] >> 7 - (at & 7) & 1); at++; }
    }
  }

  // Maske mit dem gleichmäßigsten Bild wählen
  const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => x * y % 2 + x * y % 3,
    (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];
  const flip = mask => grid.forEach((row, y) => row.forEach((dark, x) => { if (!fixed[y][x] && MASKS[mask](x, y) === 0) row[x] = !dark; }));
  const penalty = () => {
    let sum = 0;
    for (const lines of [grid, grid.map((_, i) => grid.map(row => row[i]))]) for (const line of lines) {
      const marks = line.map(Number).join('');
      for (const run of marks.match(/0{5,}|1{5,}/g) || []) sum += run.length - 2;
      sum += 40 * ((marks.match(/(?=10111010000)/g) || []).length + (marks.match(/(?=00001011101)/g) || []).length);
    }
    for (let y = 1; y < size; y++) for (let x = 1; x < size; x++) {
      if (grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y - 1][x - 1]) sum += 3;
    }
    const dark = grid.flat().filter(Boolean).length / size / size;
    return sum + 10 * Math.floor(Math.abs(dark - .5) * 20);
  };
  let best = 0, least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    format(mask);
    flip(mask);
    const value = penalty();
    if (value < least) { least = value; best = mask; }
    flip(mask);
  }
  format(best);
  flip(best);
  return grid;
}
