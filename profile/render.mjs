// Draws every card twice (light and dark) into profile/cards/ and writes README.md.
// Output depends only on config.json, the photo and data/github.json, so an
// unchanged input gives byte-identical files and the workflow has nothing to commit.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (p) => new URL(p, import.meta.url);
const require = createRequire(import.meta.url);
const config = JSON.parse(await readFile(here('config.json'), 'utf8'));

const fontFile = (weight) =>
  readFile(require.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff2`));
const FONTS = { 400: await fontFile(400), 700: await fontFile(700) };

const FULL = 1280;
const HALF = 630;
const PHONE = 630; // full-width cards are redrawn this wide for small screens
const BUTTON = 294;
const PAD = 40;
const frame = (theme) => (theme.phone ? { W: PHONE, pad: 32 } : { W: FULL, pad: PAD });

/* ------------------------------------------------------------- helpers */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n) => +n.toFixed(2);
const fmt = (n) => n.toLocaleString('en-US');
const range = (n) => Array.from({ length: n }, (_, i) => i);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const textWidth = (s, size) => [...s].length * size * 0.6; // JetBrains Mono is 0.6em wide

function random(seed) {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function fit(s, size, width) {
  const max = Math.floor(width / (size * 0.6));
  const chars = [...s];
  if (chars.length <= max) return s;
  console.warn(`Shortened to fit: "${s}"`);
  return chars.slice(0, max - 3).join('').trimEnd() + '...';
}

function wrap(s, size, width, maxLines) {
  const max = Math.floor(width / (size * 0.6));
  const lines = [''];
  for (const word of s.split(/\s+/)) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if ([...next].length <= max || !lines.at(-1)) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  if (lines.length > maxLines) lines.splice(maxLines - 1, Infinity, lines.slice(maxLines - 1).join(' '));
  return lines.map((l) => fit(l, size, width));
}

function mix(a, b, t) {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

/* ---------------------------------------------------------------- card */

// Hidden states. The finished card is what the markup says without any animation.
const ENTER = {
  pop: { from: 'opacity:0;transform:scale(.2)', over: 'opacity:1;transform:scale(1.14)', to: 'opacity:1;transform:scale(1)' },
  fade: { from: 'opacity:0', to: 'opacity:1' },
  drop: { from: 'opacity:0;transform:translateY(-70px)', over: 'opacity:1;transform:translateY(3px)', to: 'opacity:1;transform:translateY(0)' },
  flip: { from: 'opacity:0;transform:scaleX(0)', over: 'opacity:1;transform:scaleX(1.06)', to: 'opacity:1;transform:scaleX(1)' },
};

class Card {
  constructor(theme, { width, height, period, title }) {
    Object.assign(this, { theme, width, height, period, title });
    this.body = [];
    this.defs = [];
    this.keyframes = new Map();
    this.chars = { 400: new Set(), 700: new Set() };
  }

  add(...parts) {
    this.body.push(...parts);
    return this;
  }

  pct(seconds) {
    return `${num((clamp(seconds, 0, this.period) / this.period) * 100)}%`;
  }

  // Every element shares one loop length, and its start time lives inside the
  // keyframes. That way the card builds as a ripple but clears all at once.
  enter(type, at, duration = 0.4) {
    const start = Math.round(at * 25) / 25;
    const name = `${type}${Math.round(start * 100)}`;
    if (!this.keyframes.has(name)) {
      const { from, over, to } = ENTER[type];
      const end = start + duration;
      this.keyframes.set(
        name,
        `0%,${this.pct(start)}{${from}}` +
          (over ? `${this.pct(start + duration * 0.65)}{${over}}` : '') +
          `${this.pct(end)},${this.pct(this.period - 0.8)}{${to}}` +
          `${this.pct(this.period - 0.35)},100%{${type === 'fade' ? from : to.replace('opacity:1', 'opacity:0')}}`,
      );
    }
    return name;
  }

  custom(name, frames) {
    this.keyframes.set(name, frames.map(([t, css]) => `${this.pct(t)}{${css}}`).join(''));
    return name;
  }

  text(x, y, value, { size = 20, weight = 400, fill = this.theme.text, anchor, cls } = {}) {
    for (const c of value) this.chars[weight].add(c);
    return (
      `<text x="${num(x)}" y="${num(y)}" font-size="${size}" fill="${fill}"` +
      (weight === 700 ? ' font-weight="700"' : '') +
      (anchor ? ` text-anchor="${anchor}"` : '') +
      (cls ? ` class="${cls}"` : '') +
      `>${esc(value)}</text>`
    );
  }

  square(x, y, size, fill, { cls, extra = '', r = size * 0.2 } = {}) {
    return (
      `<rect x="${num(x)}" y="${num(y)}" width="${num(size)}" height="${num(size)}" rx="${num(r)}" fill="${fill}"` +
      (cls ? ` class="${cls}"` : '') +
      `${extra}/>`
    );
  }

  // Many same-coloured squares as one path. The stroke rounds the corners.
  squares(cells, size, fill, { cls, extra = '' } = {}) {
    const s = num(size - 2);
    const d = cells.map(([x, y]) => `M${num(x + 1)} ${num(y + 1)}h${s}v${s}h-${s}z`).join('');
    return `<path d="${d}" fill="${fill}" stroke="${fill}" stroke-width="2" stroke-linejoin="round"${cls ? ` class="${cls}"` : ''}${extra}/>`;
  }

  heading(value, { x = frame(this.theme).pad, y = 54, note } = {}) {
    this.add(
      this.square(x, y - 16, 16, this.theme.squares[3]),
      this.text(x + 28, y, value, { size: 24, weight: 700 }),
    );
    if (note) this.add(this.text(this.width - x, y, note, { size: 18, fill: this.theme.muted, anchor: 'end' }));
  }

  icon(slug, x, y, size, color, cls) {
    const key = 'si' + slug[0].toUpperCase() + slug.slice(1);
    const at = `transform="translate(${num(x)} ${num(y)}) scale(${num(size / 24)})"`;
    const inner = simpleIcons[key]
      ? `<path d="${simpleIcons[key].path}" fill="${color}"/>`
      : `<path d="${LINE_ICONS[slug] ?? LINE_ICONS.code}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
    return `<g ${at}>${cls ? `<g class="${cls}">${inner}</g>` : inner}</g>`;
  }

  async render() {
    let css = '';
    for (const [weight, chars] of Object.entries(this.chars)) {
      if (!chars.size) continue;
      const font = await subsetFont(FONTS[weight], [...chars].sort().join(''), { targetFormat: 'woff2' });
      css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`;
    }
    css += 'text{font-family:JBM,ui-monospace,monospace;font-variant-ligatures:none;white-space:pre;text-rendering:geometricPrecision}';
    css += '@media (prefers-reduced-motion:no-preference){';
    for (const [name, frames] of this.keyframes) {
      css += `@keyframes ${name}{${frames}}.${name}{animation:${name} ${this.period}s ease-out infinite;transform-box:fill-box;transform-origin:center}`;
    }
    css += '}';
    const { width: w, height: h, theme } = this;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(this.title)}">` +
      `<title>${esc(this.title)}</title><style>${css}</style>` +
      (this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '') +
      `<rect x=".75" y=".75" width="${w - 1.5}" height="${h - 1.5}" rx="14" fill="${theme.card}" stroke="${theme.border}" stroke-width="1.5"/>` +
      this.body.join('') +
      '</svg>\n'
    );
  }
}

const LINE_ICONS = {
  linkedin: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM7.5 10.5v6M7.5 7.4v.1M11.5 16.5v-6M11.5 13.2c0-1.700 1-2.700 2.500-2.700s2.500 1 2.500 2.700v3.300',
  email: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM3.500 6.500l8.500 6.500 8.500-6.500',
  java: 'M5 10h11v5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM16 11h1.500a2.500 2.500 0 0 1 0 5H16M4 22h14M8.500 7c-1-1.500 1-2.500 0-4M12.500 7c-1-1.500 1-2.500 0-4',
  website: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 2.500 3.800 5.800 3.800 9s-.8 6.500-3.800 9c-3-2.500-3.800-5.800-3.800-9s.8-6.500 3.800-9z',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14',
};

/* ---------------------------------------------------------- pixel name */

const PIXELS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01110', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111', 3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110',
  '-': '00000 00000 00000 11111 00000 00000 00000', '.': '0 0 0 0 0 0 1', ' ': '0 0 0 0 0 0 0',
};

function pixelName(name) {
  const chars = [...name.toUpperCase()];
  if (chars.length > 8) throw new Error(`config.name can be up to 8 characters, "${name}" has ${chars.length}`);
  const cells = [];
  let col = 0;
  for (const c of chars) {
    if (!PIXELS[c]) throw new Error(`config.name has a character without a pixel shape: "${c}"`);
    const rows = PIXELS[c].split(' ');
    rows.forEach((row, y) => [...row].forEach((bit, x) => bit === '1' && cells.push([col + x, y])));
    col += rows[0].length + 1;
  }
  return cells;
}

/* ------------------------------------------------------------ portrait */

// Returns 40x40 brightness steps, 0 (darkest) to 6 (brightest), or null for background.
async function readPortrait() {
  const N = 40;
  const S = 8; // pixels sampled per square, each way
  const side = N * S;
  const file = await readFile(here(config.photo.file));
  let image = sharp(file).rotate();
  const crop = config.photo.crop;
  if (crop) image = image.extract({ left: crop.x, top: crop.y, width: crop.size, height: crop.size });
  const px = await image
    .resize(side, side, { fit: 'cover' })
    .flatten({ background: '#fff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer();
  const at = (i) => [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];

  // Flood in from the top and upper sides through pixels close to the starting colour.
  const background = new Uint8Array(side * side);
  const stack = [];
  const seed = (i) => stack.push([i, at(i)]);
  for (const k of range(side)) seed(k);
  for (const k of range(side / 2)) seed(k * side), seed(k * side + side - 1);
  while (stack.length) {
    const [i, from] = stack.pop();
    if (background[i]) continue;
    const c = at(i);
    if (Math.hypot(c[0] - from[0], c[1] - from[1], c[2] - from[2]) > 60) continue;
    background[i] = 1;
    const x = i % side;
    if (x > 0) stack.push([i - 1, from]);
    if (x < side - 1) stack.push([i + 1, from]);
    if (i >= side) stack.push([i - side, from]);
    if (i < side * (side - 1)) stack.push([i + side, from]);
  }

  const light = [];
  for (const cy of range(N)) {
    for (const cx of range(N)) {
      let sum = 0;
      let count = 0;
      for (const y of range(S)) {
        for (const x of range(S)) {
          const i = (cy * S + y) * side + cx * S + x;
          if (background[i]) continue;
          const [r, g, b] = at(i);
          sum += 0.299 * r + 0.587 * g + 0.114 * b;
          count++;
        }
      }
      light.push(count >= (S * S) / 2 ? sum / count : null);
    }
  }

  // Halfway between a plain contrast stretch and equal-sized steps: keeps the
  // photo's tones but still uses all seven shades.
  const sorted = light.filter((v) => v !== null).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)];
  const hi = sorted[Math.floor(sorted.length * 0.98)];
  return light.map((v) => {
    if (v === null) return null;
    const stretched = clamp((v - lo) / (hi - lo || 1), 0, 1);
    const rank = sorted.findIndex((s) => s >= v) / sorted.length;
    return clamp(Math.floor((stretched * 0.6 + rank * 0.4) * 7), 0, 6);
  });
}

// Seven accent shades from faintest to strongest against the card.
function accentShades(theme) {
  const [, a, b, c, d] = theme.squares;
  const stops = theme.name === 'light' ? [a, b, c, d, mix(d, '#000000', 0.45)] : [mix(a, theme.card, 0.25), b, c, d, mix(d, '#ffffff', 0.6)];
  return range(7).map((i) => {
    const t = (i / 6) * (stops.length - 1);
    const k = Math.min(Math.floor(t), stops.length - 2);
    return mix(stops[k], stops[k + 1], t - k);
  });
}

/* --------------------------------------------------------------- data */

async function loadData() {
  try {
    return { ...JSON.parse(await readFile(here('data/github.json'), 'utf8')), sample: false };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  console.log('No profile/data/github.json, so the data cards show labelled sample data.');
  const rand = random('sample');
  const first = Date.UTC(2025, 0, 5);
  const days = range(371).map((i) => {
    const level = rand() < 0.35 ? 0 : Math.ceil(rand() * 4);
    return { date: new Date(first + i * 864e5).toISOString().slice(0, 10), count: level * 2, level };
  });
  return {
    sample: true,
    stats: { commits: 420, pullRequests: 36, issues: 12, stars: 58, repos: 24, followers: 10 },
    languages: { JavaScript: 46, TypeScript: 28, CSS: 14, HTML: 8, Python: 4 },
    calendar: { total: days.reduce((n, d) => n + d.count, 0), days },
  };
}

function streaks(days) {
  let longest = [];
  let run = [];
  for (const day of days) {
    run = day.count > 0 ? [...run, day] : [];
    if (run.length > longest.length) longest = run;
  }
  // Today without a contribution yet doesn't break the streak.
  const done = days.at(-1)?.count === 0 ? days.slice(0, -1) : days;
  let start = done.length;
  while (start > 0 && done[start - 1].count > 0) start--;
  return { longest, current: done.slice(start) };
}

// Whole percentages that always add up to 100 (largest remainder).
function languageShares(sizes, max = 6) {
  let list = Object.entries(sizes).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const total = list.reduce((n, [, s]) => n + s, 0);
  if (!total) return [];
  // Languages too small for a square of their own are grouped as Other.
  const big = list.filter(([, s], i) => s / total >= 0.005 && i < max);
  const shown = big.length === list.length ? big : big.slice(0, max - 1);
  const rest = total - shown.reduce((n, [, s]) => n + s, 0);
  if (rest > 0) shown.push(['Other', rest]);
  const shares = shown.map(([name, s]) => ({ name, exact: (s / total) * 100, share: Math.floor((s / total) * 100) }));
  const missing = 100 - shares.reduce((n, l) => n + l.share, 0);
  [...shares].sort((a, b) => b.exact - b.share - (a.exact - a.share)).slice(0, missing).forEach((l) => l.share++);
  return shares.filter((l) => l.share > 0);
}

const date = (iso, year = true) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }), timeZone: 'UTC' });

function span(days) {
  if (!days.length) return 'No active streak';
  const [a, b] = [days[0].date, days.at(-1).date];
  if (a === b) return date(a);
  return `${date(a, a.slice(0, 4) !== b.slice(0, 4))} – ${date(b)}`;
}

/* --------------------------------------------------------------- cards */

const data = await loadData();
const portrait = await readPortrait();
const { longest, current } = streaks(data.calendar.days);
const shares = languageShares(data.languages);
const sampleNote = data.sample ? 'Sample data' : undefined;
const altNote = data.sample ? ' (sample data)' : '';

function header(theme) {
  const { W, pad } = frame(theme);
  const phone = theme.phone;
  // Phones stack the portrait above the name.
  const face = phone ? { x: 105, y: 32, pitch: 10.5, size: 8.8 } : { x: 30, y: 30, pitch: 9, size: 7.5 };
  const g = phone
    ? { x: pad, y: 480, pitch: 11.6, size: 9.4, cols: 49, rows: 11 }
    : { x: 440, y: 62, pitch: 15, size: 12, cols: 53, rows: 13 };
  const textY = g.y + g.rows * g.pitch + (phone ? 46 : 61);
  const roleLines = wrap(config.role, 30, W - pad - g.x, phone ? 3 : 1);
  const locationY = textY + roleLines.length * 38 + 2;
  const card = new Card(theme, { width: W, height: phone ? Math.round(locationY + 36) : 420, period: 14, title: alts.header });
  const shades = accentShades(theme);
  const rand = random('header');

  // Portrait: squares grouped by start time and shade keep the file small and smooth.
  const empty = [];
  const groups = new Map();
  portrait.forEach((tone, i) => {
    const [x, y] = [i % 40, Math.floor(i / 40)];
    const pos = [face.x + x * face.pitch, face.y + y * face.pitch];
    if (tone === null) return empty.push(pos);
    // Dark parts of the photo carry the most ink on light, bright parts on dark.
    const shade = theme.name === 'light' ? 6 - tone : tone;
    const step = Math.floor((x + y) / 2.4 + rand() * 9);
    const key = `${step}:${shade}`;
    if (!groups.has(key)) groups.set(key, { step, shade, cells: [] });
    groups.get(key).cells.push(pos);
  });
  card.add(card.squares(empty, face.size, theme.squares[0]));
  for (const { step, shade, cells } of groups.values()) {
    card.add(card.squares(cells, face.size, shades[shade], { cls: card.enter('fade', 0.15 + step * 0.06, 0.25) }));
  }

  // Name on a contribution grid.
  const cell = ([c, r]) => [g.x + c * g.pitch, g.y + r * g.pitch];
  const all = range(g.cols * g.rows).map((i) => [i % g.cols, Math.floor(i / g.cols)]);
  card.add(card.squares(all.map(cell), g.size, theme.squares[0]));

  const shape = pixelName(config.name);
  const left = Math.floor((g.cols - Math.max(...shape.map(([c]) => c)) - 1) / 2);
  const name = shape.map(([c, r]) => [c + left, r + (g.rows - 7) / 2]);
  const nameAt = (c) => 1.1 + (c / g.cols) * 2.2;

  // The random graph is only part of the build, so it is invisible at rest.
  for (const c of range(g.cols)) {
    for (const level of [1, 2, 3]) {
      const cells = range(g.rows).filter(() => rand() < 0.17).map((r) => cell([c, r]));
      if (!cells.length) continue;
      const cls = card.custom(`rnd${c}`, [
        [0, 'opacity:0'],
        [0.35, 'opacity:1'],
        [nameAt(c), 'opacity:1'],
        [nameAt(c) + 0.3, 'opacity:0'],
        [card.period, 'opacity:0'],
      ]);
      card.add(card.squares(cells, g.size, theme.squares[level], { cls, extra: ' opacity="0"' }));
    }
  }

  for (const pos of name) {
    const [x, y] = cell(pos);
    card.add(card.square(x, y, g.size, theme.squares[3], { cls: card.enter('pop', nameAt(pos[0]) + pos[1] * 0.015) }));
  }

  // Soft light sweeping across the lit squares, twice per loop.
  card.defs.push(
    `<clipPath id="name"><path d="${name.map(cell).map(([x, y]) => `M${num(x)} ${num(y)}h${g.size}v${g.size}h-${g.size}z`).join('')}"/></clipPath>`,
    `<linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".65"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
  );
  const off = 'opacity:0;transform:translateX(0)';
  const sweep = card.custom('sweep', [
    [0, off], [4, off], [4.05, 'opacity:1;transform:translateX(0)'], [5.7, 'opacity:1;transform:translateX(1000px)'],
    [5.75, 'opacity:0;transform:translateX(1000px)'], [5.8, off], [8.5, off], [8.55, 'opacity:1;transform:translateX(0)'],
    [10.2, 'opacity:1;transform:translateX(1000px)'], [10.25, 'opacity:0;transform:translateX(1000px)'], [card.period, 'opacity:0;transform:translateX(1000px)'],
  ]);
  card.add(`<g clip-path="url(#name)"><rect x="${g.x - 180}" y="${g.y}" width="170" height="${num(g.rows * g.pitch)}" fill="url(#light)" opacity="0" class="${sweep}"/></g>`);

  roleLines.forEach((line, i) => card.add(card.text(g.x, textY + i * 38, line, { size: 30, weight: 700 })));
  card.add(card.text(g.x, locationY, fit(config.location, 22, W - pad - g.x), { size: 22, fill: theme.muted }));
  return card;
}

function about(theme) {
  const { W, pad } = frame(theme);
  const size = 22;
  const accent = theme.squares[4];
  const textX = pad + 44;
  // On phones the message drops below the hash and wraps.
  const rows = config.about.map((entry) => {
    const lines = theme.phone ? wrap(entry.message, size, W - pad - textX, 3) : [];
    return { ...entry, lines, height: theme.phone ? 46 + lines.length * 30 : 54 };
  });
  const height = 110 + rows.reduce((n, row) => n + row.height, 0) + (theme.phone ? 6 : 0);
  const card = new Card(theme, { width: W, height, period: 13, title: alts.about });
  card.heading('git log --graph');
  let y = 104;
  rows.forEach((entry, i) => {
    const at = 0.2 + i * 0.5;
    card.add(card.square(pad, y, 20, theme.squares[i === 0 ? 3 : 2], { cls: card.enter('pop', at) }));
    // The branch is a run of small squares down to the next commit.
    if (i < rows.length - 1) {
      const count = Math.floor((entry.height - 24) / 7.5);
      for (const k of range(count)) {
        card.add(card.square(pad + 7, y + 24.5 + k * 7.5, 5, theme.squares[2], { r: 1, cls: card.enter('fade', at + 0.15 + (k / count) * 0.32, 0.15) }));
      }
    }
    const hash = createHash('sha1').update(`${entry.message}\n${entry.date}`).digest('hex').slice(0, 7);
    let x = textX;
    const base = y + 17;
    card.add(card.text(x, base, hash, { size, fill: accent }));
    x += textWidth(hash, size) + 22;
    if (i === 0) {
      const head = '(HEAD -> main)';
      card.add(card.text(x, base, head, { size, weight: 700, fill: accent }));
      x += textWidth(head, size) + 22;
    }
    card.add(card.text(W - pad, base, entry.date, { size: 20, fill: theme.muted, anchor: 'end' }));
    if (theme.phone) {
      entry.lines.forEach((line, k) => card.add(card.text(textX, base + 31 + k * 30, line, { size })));
    } else {
      const right = W - pad - textWidth(entry.date, 20);
      card.add(card.text(x, base, fit(entry.message, size, right - x - 24), { size }));
    }
    y += entry.height;
  });
  return card;
}

function stack(theme) {
  const { W, pad } = frame(theme);
  const tools = config.stack.slice(0, 16);
  const perRow = theme.phone ? 4 : 8;
  const gap = 12;
  const tile = (W - 2 * pad - (perRow - 1) * gap) / perRow;
  const rows = Math.ceil(tools.length / perRow);
  const card = new Card(theme, { width: W, height: Math.round(84 + rows * (tile + gap) - gap + pad), period: 12, title: alts.stack });
  card.heading('Stack');
  tools.forEach((tool, i) => {
    const x = pad + (i % perRow) * (tile + gap);
    const y = 84 + Math.floor(i / perRow) * (tile + gap);
    const labelSize = theme.phone ? 19 : 18;
    // The tile flips behind its name, so the name can always be read.
    card.add(
      `<g class="${card.enter('flip', 0.15 + i * 0.13, 0.5)}">`,
      card.square(x, y, tile, theme.squares[0], { r: 12 }),
      card.icon(tool.icon, x + tile / 2 - 25, y + 28, 50, theme.squares[theme.name === 'light' ? 3 : 4]),
      '</g>',
      card.text(x + tile / 2, y + tile - 22, fit(tool.name, labelSize, tile - 4), { size: labelSize, anchor: 'middle' }),
    );
  });
  return card;
}

const STATS = [
  ['Commits', data.stats.commits],
  ['PRs', data.stats.pullRequests],
  ['Issues', data.stats.issues],
  ['Stars', data.stats.stars],
  ['Repos', data.stats.repos],
];

function stats(theme) {
  const card = new Card(theme, { width: HALF, height: 400, period: 13, title: alts.stats });
  card.heading('GitHub stats', { x: 36, note: sampleNote ?? 'log scale' });
  const max = Math.max(...STATS.map(([, n]) => n), 1);
  const ROWS = 8;
  const pitch = 25;
  const column = (HALF - 72) / STATS.length;
  const floor = 338;
  STATS.forEach(([label, value], i) => {
    const center = 36 + column * (i + 0.5);
    const left = center - (3 * pitch - 3) / 2;
    const rows = value > 0 ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(max + 1)) * ROWS)) : 0;
    for (const r of range(rows)) {
      for (const c of range(3)) {
        const shade = theme.squares[clamp(1 + Math.floor((r / ROWS) * 4), 1, 4)];
        card.add(card.square(left + c * pitch, floor - (r + 1) * pitch + 3, 22, shade, { cls: card.enter('drop', 0.15 + i * 0.22 + r * 0.16 + c * 0.05) }));
      }
    }
    card.add(
      `<rect x="${num(left)}" y="${floor + 3}" width="${3 * pitch - 3}" height="3" rx="1" fill="${theme.border}"/>`,
      card.text(center, floor - rows * pitch - 10, fmt(value), { size: 24, weight: 700, anchor: 'middle' }),
      card.text(center, floor + 32, label, { size: 18, fill: theme.muted, anchor: 'middle' }),
    );
  });
  return card;
}

function languages(theme) {
  const card = new Card(theme, { width: HALF, height: 400, period: 13, title: alts.languages });
  card.heading('Languages', { x: 36, note: sampleNote ?? '1 square = 1%' });
  if (!shares.length) {
    card.add(card.text(36, 200, 'No public code yet', { size: 20, fill: theme.muted }));
    return card;
  }
  const s = theme.squares;
  const colors = [s[3], s[theme.name === 'light' ? 1 : 4], s[theme.name === 'light' ? 4 : 1], theme.muted, s[2], theme.text];
  const owner = shares.flatMap((l, i) => Array(l.share).fill(i));
  owner.forEach((l, i) => {
    const x = 36 + (i % 10) * 28.5;
    const y = 84 + Math.floor(i / 10) * 28.5;
    card.add(card.square(x, y, 25, colors[l], { cls: card.enter('pop', 0.15 + i * 0.028) }));
  });
  let seen = 0;
  shares.forEach((l, i) => {
    const y = 104 + i * 46;
    const cls = card.enter('pop', 0.15 + seen * 0.028);
    seen += l.share;
    card.add(
      card.square(350, y - 15, 18, colors[i], { cls }),
      card.text(380, y, fit(l.name, 19, 150), { size: 19 }),
      card.text(HALF - 36, y, `${l.share}%`, { size: 19, weight: 700, anchor: 'end' }),
    );
  });
  return card;
}

function streak(theme) {
  const { W, pad } = frame(theme);
  const phone = theme.phone;
  const card = new Card(theme, { width: W, height: phone ? 500 : 350, period: 14, title: alts.streak });
  card.heading('Past year', { note: sampleNote });
  const { days, total } = data.calendar;
  const g = phone ? { x: pad, y: 114, pitch: 10.7, size: 8.8 } : { x: pad, y: 140, pitch: 16.4, size: 13.4 };
  const offset = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const at = (i) => [Math.floor((i + offset) / 7), (i + offset) % 7];
  const pos = (i) => [g.x + at(i)[0] * g.pitch, g.y + at(i)[1] * g.pitch];

  let lastLabel = -9;
  days.forEach((d, i) => {
    const col = at(i)[0];
    if (d.date.endsWith('-01') && col - lastLabel > 2 && col < 51) {
      card.add(card.text(pos(i)[0], g.y - 12, date(d.date).slice(0, 3), { size: 16, fill: theme.muted }));
      lastLabel = col;
    }
  });

  const groups = new Map();
  days.forEach((d, i) => {
    const key = `${at(i)[0]}:${d.level}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pos(i));
  });
  card.add(card.squares(days.map((_, i) => pos(i)), g.size, theme.squares[0]));
  for (const [key, cells] of groups) {
    const [col, level] = key.split(':').map(Number);
    if (level) card.add(card.squares(cells, g.size, theme.squares[level], { cls: card.enter('fade', 0.1 + col * 0.022, 0.25) }));
  }

  // The longest streak gets an outline, one day after another.
  const first = days.indexOf(longest[0]);
  const step = Math.min(0.16, 2.4 / Math.max(longest.length, 1));
  longest.forEach((d, k) => {
    const [x, y] = pos(first + k);
    card.add(
      card.square(x - 0.4, y - 0.4, g.size + 0.8, theme.squares[d.level], {
        r: phone ? 2 : 3,
        cls: card.enter('pop', 1.6 + k * step),
        extra: ` stroke="${theme.text}" stroke-width="2"`,
      }),
    );
  });

  const key = 13.4;
  const legendY = g.y + 7 * g.pitch + 26;
  card.add(card.text(g.x, legendY + 13, 'Less', { size: 16, fill: theme.muted }));
  range(5).forEach((l) => card.add(card.square(g.x + 50 + l * 18, legendY, key, theme.squares[l])));
  card.add(
    card.text(g.x + 148, legendY + 13, 'More', { size: 16, fill: theme.muted }),
    card.square(g.x + 226, legendY, key, 'none', { r: 3, extra: ` stroke="${theme.text}" stroke-width="2"` }),
    card.text(g.x + 250, legendY + 13, 'Longest streak', { size: 16, fill: theme.muted }),
  );

  const unit = (n) => `${fmt(n)} ${n === 1 ? 'day' : 'days'}`;
  const facts = [
    ['Total contributions', fmt(total), span(days)],
    ['Current streak', unit(current.length), span(current)],
    ['Longest streak', unit(longest.length), longest.length ? span(longest) : 'No streak yet'],
  ];
  facts.forEach(([label, value, when], i) => {
    if (phone) {
      const y = 274 + i * 74;
      card.add(
        `<rect x="${pad}" y="${y - 12}" width="${W - 2 * pad}" height="1.5" fill="${theme.border}"/>`,
        card.text(pad, y + 21, label, { size: 21 }),
        card.text(pad, y + 47, when, { size: 18, fill: theme.muted }),
        card.text(W - pad, y + 36, value, { size: 32, weight: 700, anchor: 'end' }),
      );
      return;
    }
    const y = 84 + i * 88;
    card.add(
      card.text(950, y, label, { size: 17, fill: theme.muted }),
      card.text(950, y + 35, value, { size: 32, weight: 700 }),
      card.text(950, y + 58, when, { size: 16, fill: theme.muted }),
    );
  });
  return card;
}

function projectsHeading(theme) {
  const { W, pad } = frame(theme);
  const card = new Card(theme, { width: W, height: 92, period: 12, title: alts.projects });
  card.heading('Projects', { y: 55 });
  const rand = random('projects');
  range(48).forEach((i) => {
    const [c, r] = [i % 16, Math.floor(i / 16)];
    const level = Math.floor(rand() * 5);
    card.add(card.square(W - pad - 16 * 18 + 4 + c * 18, 20 + r * 18, 14, theme.squares[level], { cls: card.enter('pop', 0.1 + c * 0.07 + r * 0.05) }));
  });
  return card;
}

const project = (p, index) => (theme) => {
  const card = new Card(theme, { width: HALF, height: 250, period: 12 + (index % 2), title: projectAlt(p) });
  const x = 36;

  // A mirrored 5x5 pattern made from the repo name, like GitHub's default avatars.
  const rand = random(p.name);
  range(5).forEach((r) => {
    const half = range(3).map(() => (rand() < 0.55 ? 2 + Math.floor(rand() * 3) : 0));
    [half[0], half[1], half[2], half[1], half[0]].forEach((level, c) => {
      card.add(card.square(HALF - x - 92 + c * 19, 34 + r * 19, 16, theme.squares[level], { cls: card.enter('pop', 0.15 + (r + c) * 0.12) }));
    });
  });

  const width = HALF - 2 * x - 92 - 28;
  card.add(card.text(x, 58, fit(p.name, 27, width), { size: 27, weight: 700 }));
  wrap(p.description, 19, width, 4).forEach((line, i) => {
    card.add(card.text(x, 94 + i * 27, line, { size: 19, fill: theme.muted }));
  });

  const y = 214;
  card.add(
    card.square(x, y - 14, 16, p.languageColor ?? theme.squares[3], { cls: card.enter('pop', 1.2) }),
    card.text(x + 25, y, p.language, { size: 17 }),
  );
  let tx = x + 25 + textWidth(p.language, 17) + 22;
  (p.tags ?? []).forEach((tag, i) => {
    const w = textWidth(tag, 16) + 22;
    if (tx + w > HALF - x) return console.warn(`No room for tag "${tag}" on ${p.name}`);
    card.add(
      `<rect x="${num(tx)}" y="${y - 21}" width="${num(w)}" height="30" rx="6" fill="${theme.squares[0]}"/>`,
      card.text(tx + 11, y - 0.5, tag, { size: 16 }),
    );
    tx += w + 8;
  });
  return card;
};

const link = (l, index) => (theme) => {
  const card = new Card(theme, { width: BUTTON, height: 88, period: 12, title: l.label });
  const start = 0.1 + index * 0.25;
  const accent = theme.squares[theme.name === 'light' ? 3 : 4];
  card.add(
    card.square(20, 20, 48, theme.squares[0], { r: 9 }),
    card.icon(l.icon, 31, 31, 26, accent, card.enter('pop', start)),
    card.text(86, 47, fit(l.label, 22, 190), { size: 22, weight: 700 }),
  );
  range(17).forEach((i) => {
    card.add(card.square(86 + i * 11, 59, 8, theme.squares[1 + Math.floor((i / 17) * 4)], { r: 2, cls: card.enter('pop', start + 0.2 + i * 0.06) }));
  });
  return card;
};

function footer(theme) {
  const { W, pad } = frame(theme);
  const card = new Card(theme, { width: W, height: 168, period: 12, title: alts.footer });
  card.add(
    card.text(pad, 54, '$', { size: 22, weight: 700, fill: theme.squares[4] }),
    card.text(pad + 27, 54, 'git push origin main', { size: 22 }),
  );
  const count = theme.phone ? 28 : 60;
  const pitch = (W - 2 * pad + 3.6) / count;
  range(count).forEach((i) => {
    const x = pad + i * pitch;
    card.add(
      card.square(x, 76, 16.4, theme.squares[0]),
      card.square(x, 76, 16.4, theme.squares[1 + Math.floor((i / count) * 4)], { cls: card.enter('pop', 0.3 + (i / count) * 2.7) }),
    );
  });
  card.add(card.text(pad, 130, 'Everything up-to-date', { size: 22, fill: theme.muted }));
  return card;
}

/* -------------------------------------------------------------- output */

const projectAlt = (p) => `${p.name}: ${p.description} ${[p.language, ...(p.tags ?? [])].join(', ')}.`;
const alts = {
  header: `${config.name}. ${config.role.replace(/\.?$/, '.')} ${config.location}.`,
  about: `About, as a git log. ${config.about.map((a) => `${a.message} (${a.date})`).join('. ')}.`,
  stack: `Stack: ${config.stack.slice(0, 16).map((t) => t.name).join(', ')}.`,
  stats: `GitHub stats${altNote}: ${STATS.map(([l, n]) => `${fmt(n)} ${l === 'PRs' ? l : l.toLowerCase()}`).join(', ')}.`,
  languages: `Languages${altNote}: ${shares.map((l) => `${l.name} ${l.share}%`).join(', ') || 'no public code yet'}.`,
  streak: `Past year${altNote}: ${fmt(data.calendar.total)} contributions. Current streak: ${current.length} days. Longest streak: ${longest.length} days.`,
  projects: 'Projects',
  footer: 'git push origin main. Everything up-to-date.',
};

const cards = {
  header, about, stack, stats, languages, streak, projects: projectsHeading, footer,
  ...Object.fromEntries(config.projects.map((p, i) => [`project-${i + 1}`, project(p, i)])),
  ...Object.fromEntries(config.links.map((l, i) => [`link-${i + 1}`, link(l, i)])),
};

// These span the page, so phones get their own narrower drawing.
const FULL_CARDS = ['header', 'about', 'stack', 'streak', 'projects', 'footer'];

const files = new Map();
for (const [name, draw] of Object.entries(cards)) {
  for (const mode of ['light', 'dark']) {
    const theme = { ...config.themes[mode], name: mode };
    files.set(`${name}-${mode}.svg`, await draw(theme).render());
    if (FULL_CARDS.includes(name)) files.set(`${name}-phone-${mode}.svg`, await draw({ ...theme, phone: true }).render());
  }
}

await mkdir(here('cards/'), { recursive: true });
for (const old of await readdir(here('cards/'))) {
  if (old.endsWith('.svg') && !files.has(old)) await rm(here(`cards/${old}`));
}
await Promise.all([...files].map(([name, svg]) => writeFile(here(`cards/${name}`), svg)));

// GitHub rewrites every media query containing "prefers-color-scheme: dark" when a
// visitor pins a theme, which would drop the width check and show phone cards on
// desktop. Written without the space, the phone rules are left alone.
const PHONE_SCREEN = '(max-width: 767px)';
const picture = (name, width, alt, url) => {
  const small = FULL_CARDS.includes(name) ? `${name}-phone` : name;
  const smallWidth = width === '23%' ? '49%' : '100%';
  const pic =
    `<picture><source media="${PHONE_SCREEN} and (prefers-color-scheme:dark)" srcset="profile/cards/${small}-dark.svg" width="${smallWidth}">` +
    `<source media="${PHONE_SCREEN}" srcset="profile/cards/${small}-light.svg" width="${smallWidth}">` +
    `<source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg">` +
    `<img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return url ? `<a href="${esc(url)}">${pic}</a>` : pic;
};
const row = (...items) => `<p align="center">\n${items.join('\n')}\n</p>\n`;
const full = (name) => row(picture(name, '100%', alts[name]));

const projectPictures = config.projects.map((p, i) => picture(`project-${i + 1}`, '49%', projectAlt(p), p.url));

await writeFile(
  here('../README.md'),
  [
    '<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->\n',
    full('header'),
    full('about'),
    full('stack'),
    row(picture('stats', '49%', alts.stats), picture('languages', '49%', alts.languages)),
    full('streak'),
    full('projects'),
    ...range(Math.ceil(config.projects.length / 2)).map((k) =>
      row(...projectPictures.slice(k * 2, k * 2 + 2)),
    ),
    row(...config.links.map((l, i) => picture(`link-${i + 1}`, '23%', l.label, l.url))),
    full('footer'),
  ].join('\n'),
);

const bytes = [...files.values()].reduce((n, s) => n + s.length, 0);
console.log(`Wrote ${files.size} cards (${Math.round(bytes / 1024)} KB) and README.md`);
