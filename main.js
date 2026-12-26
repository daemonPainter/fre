'use strict';

/**
 * Frè - Obsidian plugin (v4.0)
 * Draws toothed cylinder keys as mechanical drawings: both faces and the front
 * view (blade cross-section), outlines only, dimensions in millimetres.
 * "Frè" is the Lombard dialect word for the smith, the one who makes keys.
 *
 * Each key blank is a pair of files in `assets/`: <id>.json (blade and cuts) and
 * <id>.svg (drawing). The format is described in blueprint/.
 *

 * Code block: the blank goes next to the language, the teeth code inside.
 *
 *   ```key CS206
 *   12345
 *   ```
 *
 * Without a blank (plain ```key) the generic one is used.
 * The code has one digit per pin, from head to tip. Optional lines:
 *   name: caption above the drawing
 *   view: one or more of primary, secondary, front (e.g. "primary, front");
 *         without this line all three are drawn, always in that order
 *
 * The drawing is 1:1 scale (SVG dimensions in millimetres).
 */

const { Plugin } = require('obsidian');

const BLOCK_LANGUAGE = 'key';
const ASSET_DIR = 'assets';
const DEFAULT_BLANK = 'generic';

const VIEW_ORDER = ['primary', 'secondary', 'front'];
const VIEWS = {
  primary: ['primary'],
  secondary: ['secondary'],
  front: ['front'],
  both: ['primary', 'secondary'],
  all: VIEW_ORDER,
};

const FIELDS = ['name', 'view'];

const f = (v) => (Math.round(v * 100) / 100).toString();
const same = (a, b, eps) => Math.abs(a[0] - b[0]) <= (eps || 1e-6) && Math.abs(a[1] - b[1]) <= (eps || 1e-6);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// SVG path: parsing of the allowed dialect, writing, reversing.
// ---------------------------------------------------------------------------
const TOKEN_RE = /[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function parsePath(d) {
  const toks = d.match(TOKEN_RE) || [];
  let i = 0;
  let x = 0, y = 0, sx = 0, sy = 0;
  let pcx = null, pcy = null, pqx = null, pqy = null;
  let cmd = null, start = null, moves = 0, closed = false;
  const segs = [];
  const num = () => {
    const v = parseFloat(toks[i++]);
    if (!isFinite(v)) throw new Error('Missing number in asset path.');
    return v;
  };
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    else if (!cmd) throw new Error('Asset path has no initial command.');
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'M') {
      const nx = (rel ? x : 0) + num(), ny = (rel ? y : 0) + num();
      if (++moves > 1) throw new Error('A path must have a single subpath: use more <path> elements for other strokes.');
      start = [nx, ny]; sx = nx; sy = ny; x = nx; y = ny;
      cmd = rel ? 'l' : 'L';
      pcx = pcy = pqx = pqy = null;
    } else if (C === 'L' || C === 'H' || C === 'V') {
      const from = [x, y];
      if (C === 'L') { x = (rel ? x : 0) + num(); y = (rel ? y : 0) + num(); }
      else if (C === 'H') { x = (rel ? x : 0) + num(); }
      else { y = (rel ? y : 0) + num(); }
      segs.push({ c: 'L', from, pts: [x, y] });
      pcx = pcy = pqx = pqy = null;
    } else if (C === 'C' || C === 'S') {
      const from = [x, y];
      let x1, y1;
      if (C === 'C') { x1 = (rel ? x : 0) + num(); y1 = (rel ? y : 0) + num(); }
      else { x1 = pcx === null ? x : 2 * x - pcx; y1 = pcy === null ? y : 2 * y - pcy; }
      const x2 = (rel ? x : 0) + num(), y2 = (rel ? y : 0) + num();
      x = (rel ? x : 0) + num(); y = (rel ? y : 0) + num();
      segs.push({ c: 'C', from, pts: [x1, y1, x2, y2, x, y] });
      pcx = x2; pcy = y2; pqx = pqy = null;
    } else if (C === 'Q' || C === 'T') {
      const from = [x, y];
      let x1, y1;
      if (C === 'Q') { x1 = (rel ? x : 0) + num(); y1 = (rel ? y : 0) + num(); }
      else { x1 = pqx === null ? x : 2 * x - pqx; y1 = pqy === null ? y : 2 * y - pqy; }
      x = (rel ? x : 0) + num(); y = (rel ? y : 0) + num();
      segs.push({ c: 'Q', from, pts: [x1, y1, x, y] });
      pqx = x1; pqy = y1; pcx = null; pcy = null;
    } else if (C === 'Z') {
      if (!same([x, y], [sx, sy])) segs.push({ c: 'L', from: [x, y], pts: [sx, sy] });
      x = sx; y = sy;
      closed = true;
      break;
    } else {
      throw new Error('Command "' + cmd + '" not allowed in asset path: use M L H V C S Q T Z.');
    }
  }
  if (!start || !segs.length) throw new Error('Asset path is empty or closed immediately.');
  return { start, segs, closed };
}

function toD(start, segs) {
  let d = 'M ' + f(start[0]) + ' ' + f(start[1]);
  for (const s of segs) d += ' ' + s.c + ' ' + s.pts.map(f).join(' ');
  return d;
}

// Reverses the outline direction (cuts are always inserted from head to tip).
function reverseLoop(loop) {
  const out = [];
  for (let i = loop.segs.length - 1; i >= 0; i--) {
    const s = loop.segs[i];
    const end = s.pts.slice(-2);
    const to = s.from;
    if (s.c === 'L') out.push({ c: 'L', from: end, pts: to });
    else if (s.c === 'C') out.push({ c: 'C', from: end, pts: [s.pts[2], s.pts[3], s.pts[0], s.pts[1], to[0], to[1]] });
    else out.push({ c: 'Q', from: end, pts: [s.pts[0], s.pts[1], to[0], to[1]] });
  }
  return { start: loop.start, segs: out };
}

// ---------------------------------------------------------------------------
// Assets: SVG parsing, validation, loading from assets/
// ---------------------------------------------------------------------------
const ASSETS = Object.create(null);
const ASSET_ERRORS = [];
// filled by scripts/build.js for releases; null = read assets/ at startup
const BUNDLED_ASSETS = null;

// The SVG is never copied into the note: only its numbers are read and the
// drawing is written from scratch, so a third-party asset cannot inject code.
function parseSvg(text) {
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<metadata[\s>][\s\S]*?<\/metadata>/g, '').replace(/<\?[\s\S]*?\?>/g, '');
  const out = { outline: null, section: null, cut: null, circles: [], details: [] };
  for (const m of clean.matchAll(/<\s*([a-zA-Z][\w:-]*)([^>]*)>/g)) {
    const tag = m[1], attr = {};
    for (const a of m[2].matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) attr[a[1]] = a[2];
    if (['svg', 'title', 'desc'].indexOf(tag) >= 0) continue;
    if (['path', 'circle', 'line'].indexOf(tag) < 0) throw new Error('element <' + tag + '> not allowed: use path, circle, line.');
    if (attr.transform !== undefined) throw new Error('transform attribute not allowed: apply it to the coordinates.');
    const num = (k) => {
      const v = Number(attr[k]);
      if (attr[k] === undefined || !isFinite(v)) throw new Error('<' + tag + '>: missing number "' + k + '".');
      return v;
    };
    const classes = (attr.class || '').split(/\s+/);
    const face = classes.indexOf('primary') >= 0 ? 'primary' : classes.indexOf('secondary') >= 0 ? 'secondary' : null;
    if (tag === 'line') {
      if (attr.id !== 'cut') throw new Error('the only <line> allowed is id="cut".');
      out.cut = { from: [num('x1'), num('y1')], to: [num('x2'), num('y2')] };
    } else if (tag === 'circle') {
      out.circles.push({ cx: num('cx'), cy: num('cy'), r: num('r'), face });
    } else {
      const loop = parsePath(attr.d || '');
      if (attr.id === 'outline' || attr.id === 'section') {
        if (!loop.closed) throw new Error('path "' + attr.id + '" must end with Z.');
        out[attr.id] = loop;
      } else if (classes.indexOf('detail') >= 0) {
        out.details.push({ loop, face });
      } else {
        throw new Error('every <path> needs id="outline", id="section" or class="detail".');
      }
    }
  }
  for (const k of ['outline', 'section', 'cut']) if (!out[k]) throw new Error('the SVG has no id="' + k + '".');
  return out;
}

function points(loop) {
  const out = [loop.start];
  for (const s of loop.segs) for (let i = 0; i < s.pts.length; i += 2) out.push([s.pts[i], s.pts[i + 1]]);
  return out;
}

function bounds(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

function validateAsset(dict, svg) {
  const num = (obj, path) => {
    const v = path.split('.').reduce((o, k) => (o || {})[k], obj);
    if (typeof v !== 'number' || !isFinite(v)) throw new Error('missing number "' + path + '".');
    return v;
  };
  if (!/^[a-z0-9]+$/.test(dict.id || '')) throw new Error('missing "id": lowercase letters and digits only.');
  const L = num(dict, 'blade.length'), H = num(dict, 'blade.height'), T = num(dict, 'blade.thickness');
  const n = num(dict, 'pins.count'), angle = num(dict, 'pins.angle'), flat = num(dict, 'pins.flat');
  const p = dict.pins;
  if (!Number.isInteger(n) || n < 1) throw new Error('pins.count must be a positive integer.');
  if (!(angle > 0 && angle < 180) || flat < 0) throw new Error('pins.angle or pins.flat out of range.');
  if (!Array.isArray(p.positions) || p.positions.length !== n) throw new Error('pins.positions must have ' + n + ' values.');
  if (p.positions.some((x, i) => typeof x !== 'number' || (i && x <= p.positions[i - 1]))) {
    throw new Error('pins.positions must increase from head to tip.');
  }
  const codes = Object.keys(p.heights || {});
  if (!codes.length || codes.some((c) => !/^\d$/.test(c))) throw new Error('pins.heights: keys are digits from 0 to 9.');
  const heights = Object.values(p.heights);
  if (heights.some((h) => typeof h !== 'number' || h > H || h < H / 2)) {
    throw new Error('pins.heights: each value must be between half and full blade height.');
  }

  // consistency between JSON and drawing
  const cut = svg.cut;
  if (Math.abs(cut.from[1] - cut.to[1]) > 1e-3 || cut.to[0] <= cut.from[0]) {
    throw new Error('the "cut" line must be horizontal, from left to right.');
  }
  openAtTeeth(svg.outline, cut.from, cut.to);
  const o = bounds(points(svg.outline)), s = bounds(points(svg.section));
  const blade = bounds(points(svg.outline).filter((q) => q[0] > cut.from[0] + 1));
  const close = (a, b) => Math.abs(a - b) <= 0.15;
  if (o.x0 < -1e-6) throw new Error('the outline must have X >= 0.');
  if (!close(o.x1 - cut.from[0], L)) throw new Error('blade.length (' + L + ') differs from the drawing (' + f(o.x1 - cut.from[0]) + ').');
  if (!close(blade.y1 - cut.from[1], H)) throw new Error('blade.height (' + H + ') differs from the drawing (' + f(blade.y1 - cut.from[1]) + ').');
  if (!close(s.x1 - s.x0, T) || !close(s.y1 - s.y0, H)) {
    throw new Error('the section (' + f(s.x1 - s.x0) + ' x ' + f(s.y1 - s.y0) + ') does not match thickness x height.');
  }
  // even the deepest cut must stay within the cut line
  const half = (H - Math.min(...heights)) * Math.tan(angle * Math.PI / 360) + flat / 2;
  if (p.positions[0] - half < -1e-6 || p.positions[n - 1] + half > cut.to[0] - cut.from[0] + 1e-6) {
    throw new Error('pins.positions: a deep cut would go past the cut line.');
  }
}

function registerAsset(dict, svgText) {
  const svg = parseSvg(svgText);
  validateAsset(dict, svg);
  ASSETS[dict.id] = { dict, svg };
  return ASSETS[dict.id];
}

async function loadAssets(app, dir) {
  if (BUNDLED_ASSETS) {
    for (const [dict, svg] of BUNDLED_ASSETS) {
      try {
        registerAsset(dict, svg);
      } catch (e) {
        ASSET_ERRORS.push(dict.id + ': ' + e.message);
      }
    }
    return;
  }
  if (!dir) {
    ASSET_ERRORS.push('Unknown plugin folder: cannot read assets/.');
    return;
  }
  const base = dir + '/' + ASSET_DIR;
  const adapter = app.vault.adapter;
  let files = [];
  try {
    files = ((await adapter.list(base)) || {}).files || [];
  } catch (e) {
    ASSET_ERRORS.push('Cannot read assets/ folder (' + base + '): ' + e.message);
    return;
  }
  for (const path of files.filter((p) => p.endsWith('.json'))) {
    const file = path.split('/').pop();
    try {
      const dict = JSON.parse(await adapter.read(path));
      if (file !== dict.id + '.json') throw new Error('the file name must be <id>.json.');
      registerAsset(dict, await adapter.read(base + '/' + dict.id + '.svg'));
    } catch (e) {
      ASSET_ERRORS.push(file + ': ' + e.message);
      console.warn('Frè: asset ' + file + ' not loaded: ' + e.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Cut insertion
// ---------------------------------------------------------------------------
// Opens the outline on the toothed edge: starts at the tip end (`to`) and goes
// around the key to the head end (`from`), skipping the from-to segment.
function openAtTeeth(loop, from, to) {
  const isCutSide = (s) => s.c === 'L' && same(s.from, from) && same(s.pts, to);
  let oriented = loop;
  if (!oriented.segs.some(isCutSide)) {
    oriented = reverseLoop(loop);
    if (!oriented.segs.some(isCutSide)) throw new Error('cut: the line is not a straight side of the outline.');
  }
  const segs = oriented.segs;
  const k = segs.findIndex(isCutSide);
  const out = [];
  for (let i = 1; i < segs.length; i++) out.push(segs[(k + i) % segs.length]);
  return { start: to, segs: out };
}

// +1 if the inside of the key is at Y greater than the edge, -1 otherwise.
function inwardDirection(loop, yEdge) {
  // vertices only: start and end point of each segment (no control points)
  const ys = [loop.start[1]].concat(loop.segs.map((s) => s.pts[s.pts.length - 1]));
  const cy = ys.reduce((sum, y) => sum + y, 0) / ys.length;
  return cy > yEdge ? 1 : -1;
}

// Profile of the toothed edge: at each point the deepest of all the pin V-cuts
// wins. Returns the [x, depth] vertices from the shoulder to the tip.
function cutProfile(blade, pins, cut, teeth) {
  const x0 = cut.from[0], x1 = cut.to[0];
  const t = Math.tan(pins.angle * Math.PI / 360); // X advance per mm of depth
  const h = pins.flat / 2;
  const cuts = teeth.map((digit, i) => ({ c: x0 + pins.positions[i], d: blade.height - pins.heights[digit] }));
  const depthAt = (x) => cuts.reduce((max, k) => Math.max(max, k.d - Math.max(0, Math.abs(x - k.c) - h) / t), 0);
  // points where the profile may change slope
  const xs = [x0, x1];
  for (const k of cuts) {
    xs.push(k.c - h - k.d * t, k.c - h, k.c + h, k.c + h + k.d * t);
    for (const j of cuts) {
      xs.push((k.c + j.c + (k.d - j.d) * t) / 2); // two flanks meeting
      xs.push(k.c - h - (k.d - j.d) * t, k.c + h + (k.d - j.d) * t); // flank and flat
    }
  }
  const out = [];
  for (const x of xs.filter((v) => v >= x0 - 1e-9 && v <= x1 + 1e-9).sort((a, b) => a - b)) {
    const q = [x, depthAt(x)];
    if (out.length && x - out[out.length - 1][0] < 1e-6) continue;
    // drop collinear vertices
    while (out.length > 1) {
      const a = out[out.length - 2], b = out[out.length - 1];
      if (Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) > 1e-6) break;
      out.pop();
    }
    out.push(q);
  }
  return out;
}

function insertCuts(open, dict, cut, teeth) {
  const yEdge = cut.to[1];
  const dir = inwardDirection(open, yEdge);
  const segs = open.segs.slice();
  let cur = cut.from;
  for (const [x, depth] of cutProfile(dict.blade, dict.pins, cut, teeth).slice(1)) {
    const next = [x, yEdge + depth * dir];
    segs.push({ c: 'L', from: cur, pts: next });
    cur = next;
  }
  return { start: open.start, segs };
}

// ---------------------------------------------------------------------------
// Code block parsing
// ---------------------------------------------------------------------------
function parseTeeth(raw) {
  let tokens = raw.trim().split(/[\s,;.\-\u2013_|]+/).filter(Boolean);
  if (tokens.length === 1 && /^\d{2,}$/.test(tokens[0])) tokens = tokens[0].split('');
  if (!tokens.length || tokens.some((t) => !/^\d$/.test(t))) return null;
  return tokens.map(Number);
}

function blankList() {
  const ids = Object.keys(ASSETS).sort().map((k) => k.toUpperCase());
  const errors = ASSET_ERRORS.length ? ' (not loaded: ' + ASSET_ERRORS.join('; ') + ')' : '';
  return (ids.join(', ') || 'none') + errors;
}

// Obsidian passes only the block body to the processor, so the word after
// "key" has to be read from the Markdown text. Returns the blank types of all
// the key blocks in `markdown` whose body is `source` (callouts included).
function blockTypes(markdown, source) {
  const normalize = (lines) => lines.map((l) => l.trim()).join('\n').trim();
  const wanted = normalize(source.split(/\r?\n/));
  const lines = markdown.split(/\r?\n/).map((l) => l.replace(/^(\s*>)+ ?/, ''));
  const types = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^\s*(`{3,}|~{3,})\s*(.*)$/);
    if (!open) continue;
    const close = new RegExp('^\\s*' + open[1][0] + '{' + open[1].length + ',}\\s*$');
    let end = i + 1;
    while (end < lines.length && !close.test(lines[end])) end++;
    const [language, type] = open[2].trim().split(/\s+/);
    if ((language || '').toLowerCase() === BLOCK_LANGUAGE && normalize(lines.slice(i + 1, end)) === wanted) {
      types.push((type || '').toLowerCase());
    }
    i = end;
  }
  return Array.from(new Set(types));
}

function pickType(types) {
  if (types.length > 1) {
    throw new Error('Cannot tell which blank this block uses: identical codes with different types. Add a "name:" line.');
  }
  // no matching block found: do not guess, the note may name a blank
  if (!types.length) throw new Error('Cannot read the blank type of this block.');
  return types[0];
}

function parseSource(type, source) {
  const id = (type || DEFAULT_BLANK).toLowerCase();
  if (!ASSETS[id]) throw new Error('Blank not available: "' + id + '". Loaded: ' + blankList() + '.');
  const spec = { id, teeth: null, name: null, view: VIEW_ORDER };
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const kv = line.match(/^([A-Za-z0-9]+)\s*[:=]\s*(.+)$/);
    if (kv) {
      const field = kv[1].toLowerCase();
      const value = kv[2].trim();
      if (FIELDS.indexOf(field) < 0) throw new Error('Unknown field: "' + kv[1] + '". Use ' + FIELDS.join(', ') + '.');
      if (field === 'name') {
        spec.name = value;
      } else {
        // any combination; drawing order is always VIEW_ORDER
        const choices = value.toLowerCase().split(/[\s,;+]+/).filter((v) => v && v !== 'and');
        if (!choices.length || choices.some((v) => !has(VIEWS, v))) {
          throw new Error('Invalid view: "' + value + '". Use one or more of primary, secondary, front.');
        }
        const wanted = [].concat(...choices.map((v) => VIEWS[v]));
        spec.view = VIEW_ORDER.filter((v) => wanted.indexOf(v) >= 0);
      }
    } else if (/^[0-9][0-9\s,;.\-\u2013_|]*$/.test(line)) {
      spec.teeth = parseTeeth(line);
      if (!spec.teeth) throw new Error('Invalid teeth code: "' + line + '". Use digits 0-9.');
    } else {
      throw new Error('Cannot read line: "' + line + '".');
    }
  }
  const { dict } = ASSETS[spec.id];
  if (!spec.teeth) throw new Error('Missing teeth code, e.g. 12345.');
  const pins = dict.pins;
  if (spec.teeth.length !== pins.count) {
    throw new Error('Blank "' + spec.id.toUpperCase() + '" has ' + pins.count +
      ' pins: ' + pins.count + ' digits needed, not ' + spec.teeth.length + '.');
  }
  const unknown = spec.teeth.find((c) => !has(pins.heights, c));
  if (unknown !== undefined) {
    throw new Error('Digit ' + unknown + ' not available. Allowed: ' + Object.keys(pins.heights).join(' ') + '.');
  }
  spec.blankName = dict.name || spec.id.toUpperCase();
  return spec;
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const PAD = 3;
const GAP = 6;

const drawPath = (loop, cls) =>
  '<path d="' + toD(loop.start, loop.segs) + (loop.closed ? ' Z' : '') + '" class="' + cls + '"/>';

// One face (primary or secondary) with the cuts inserted.
function renderFace(spec, face) {
  const { dict, svg } = ASSETS[spec.id];
  const open = openAtTeeth(svg.outline, svg.cut.from, svg.cut.to);
  const c = insertCuts(open, dict, svg.cut, spec.teeth);
  let inner = '<path d="' + toD(c.start, c.segs) + ' Z" class="key-line"/>';
  const onFace = (e) => !e.face || e.face === face;
  for (const o of svg.circles.filter(onFace)) {
    inner += '<circle cx="' + f(o.cx) + '" cy="' + f(o.cy) + '" r="' + f(o.r) + '" class="key-line"/>';
  }
  for (const d of svg.details.filter(onFace)) inner += drawPath(d.loop, 'key-detail');
  return { inner, box: bounds(points(svg.outline)) };
}

// 1:1 scale: one viewBox unit is one millimetre, like width and height.
// All views share the same axis, so blade and section stay aligned.
function renderKey(spec) {
  const { svg } = ASSETS[spec.id];
  const axis = bounds(points(svg.outline));
  let x = PAD, body = '';
  for (const view of spec.view) {
    const y = f(PAD - axis.y0);
    if (view === 'front') {
      const b = bounds(points(svg.section));
      body += '<g transform="translate(' + f(x - b.x0) + ',' + y + ')">' + drawPath(svg.section, 'key-section') + '</g>';
      x += b.x1 - b.x0 + GAP;
    } else {
      const { inner, box } = renderFace(spec, view);
      // the secondary face is the key turned over: mirrored panel
      const mirrored = view === 'secondary';
      body += '<g transform="translate(' + f(mirrored ? x + box.x1 : x - box.x0) + ',' + y + ')' +
        (mirrored ? ' scale(-1,1)' : '') + '">' + inner + '</g>';
      x += box.x1 - box.x0 + GAP;
    }
  }
  const W = f(x - GAP + PAD), H = f(axis.y1 - axis.y0 + 2 * PAD);
  const label = 'Key ' + spec.blankName + ', code ' + spec.teeth.join('') + ', views: ' + spec.view.join(', ');
  const style = '<style>' +
    '.key-line{fill:none;stroke:#111;stroke-width:0.4;stroke-linejoin:round;stroke-linecap:round}' +
    '.key-detail{fill:none;stroke:#555;stroke-width:0.2;stroke-linejoin:round;stroke-linecap:round}' +
    '.key-section{fill:none;stroke:#111;stroke-width:0.3;stroke-linejoin:round}' +
    '</style>';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + 'mm" height="' + H + 'mm" viewBox="0 0 ' + W + ' ' + H +
    '" role="img" aria-label="' + escapeHtml(label) + '" class="key-svg">' + style + body + '</svg>';
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------
class FrePlugin extends Plugin {
  async onload() {
    await loadAssets(this.app, this.manifest.dir);
    this.registerMarkdownCodeBlockProcessor(BLOCK_LANGUAGE, (source, el, ctx) => {
      el.classList.add('fre');
      const showError = (err) => {
        el.innerHTML = '<div class="fre-error">' + escapeHtml(err.message) + '</div>';
      };
      const draw = (types) => {
        try {
          const spec = parseSource(pickType(types), source);
          el.innerHTML =
            (spec.name ? '<div class="fre-name">' + escapeHtml(spec.name) + '</div>' : '') +
            renderKey(spec);
        } catch (err) {
          showError(err);
        }
      };
      const info = ctx.getSectionInfo(el);
      if (info) {
        const section = info.text.split('\n').slice(info.lineStart, info.lineEnd + 1).join('\n');
        const types = blockTypes(section, source);
        if (types.length) return draw(types);
      }
      // no section info (e.g. PDF export, embeds): search the whole note
      const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
      if (!file) return draw([]);
      return this.app.vault.cachedRead(file).then((text) => draw(blockTypes(text, source)), showError);
    });
  }
}

module.exports = FrePlugin;
module.exports.default = FrePlugin;
// hooks for blueprint/validate.js
module.exports._registerAsset = registerAsset;
module.exports._parse = parseSource;
module.exports._blockTypes = blockTypes;
module.exports._render = renderKey;
