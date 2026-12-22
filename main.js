'use strict';

/**
 * Frè - plugin per Obsidian (v3.0)
 * Disegna chiavi a dente di sega (warded) come disegno meccanico: solo contorni
 * a inchiostro su foglio bianco, misure in millimetri, due facce (vista
 * primaria e secondaria), nessun tratteggio e nessun riempimento.
 * Input: codice della dentatura (bitting), come l'app KeyCopier di Flipper Zero.
 * "Frè" nel dialetto lombardo è il fabbro, colui che crea le chiavi.
 *
 * v3.0: i grezzi sono ASSET, non più geometria parametrica. Per aggiungere una
 * chiave basta mettere in `assets/` una coppia di file e non toccare il codice:
 *
 *   assets/<id>.svg   contorno del grezzo (faccia primaria, senza denti),
 *                     in millimetri, un solo <path id="contorno">, dialetto
 *                     M L H V C S Q T Z (assoluto o relativo, niente archi).
 *                     X=0 sul bordo sinistro della testa, Y=0 sull'asse della
 *                     testa, Y negativo verso il bordo dei denti.
 *   assets/<id>.json  dizionario: qual è il bordo dei denti (segmento `taglio`),
 *                     dove sono i fori, passo/kerf/profondità ammessi, profili.
 *
 * Il plugin legge il dizionario, taglia il contorno sul segmento `taglio` e
 * ricuce la lama inserendo i tagli. Nessuna maschera, nessun riempimento: il
 * taglio è un vero cambio di bordo.
 *
 *   tipo: id di un grezzo in assets/ (LF6R, ABG3R)
 *   denti: codice della dentatura, primo dente = quello vicino alla punta
 *   scala: profondità massima (default = massimo dei valori)
 *   passo: passo dei tagli in mm (default del grezzo)
 *   nome: didascalia sopra il disegno
 *   vista: primaria | secondaria | entrambe (default)
 *
 * Profili dei denti: per ora solo `v`. Il dizionario dichiara in
 * `denti.profili` quali sono ammessi per quel grezzo.
 *
 * Blocchi supportati: ```key e ```chiave
 */

const { Plugin } = require('obsidian');

const BLOCK_LANGUAGES = ['key', 'chiave'];
const ASSET_DIR = 'assets';
const PROFILI = { v: 'dente a V' };
const TIPO_ALIAS = { clf6r: 'lf6r', agb3r: 'abg3r' };

const VIEWS = {
  primaria: 'primary', primario: 'primary', primary: 'primary',
  secondaria: 'secondary', secondario: 'secondary', secondary: 'secondary',
  entrambe: 'both', both: 'both',
};

const FIELD_ALIASES = {
  tipo: 'type', type: 'type',
  denti: 'depths', teeth: 'depths', codice: 'depths', code: 'depths', bitting: 'depths',
  scala: 'scala', scale: 'scala', max: 'scala',
  gole: 'grooves', grooves: 'grooves',
  passo: 'pitch', pitch: 'pitch', spacing: 'pitch',
  nome: 'name', name: 'name', label: 'name',
  vista: 'view', view: 'view',
};

const f = (v) => (Math.round(v * 100) / 100).toString();
const same = (a, b, eps) => Math.abs(a[0] - b[0]) <= (eps || 1e-6) && Math.abs(a[1] - b[1]) <= (eps || 1e-6);

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Percorso SVG: lettura nel dialetto ammesso, scrittura, inversione.
// Ogni segmento tiene il punto di partenza (`from`) e i punti di arrivo/controllo.
// ---------------------------------------------------------------------------
const TOKEN_RE = /[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function parsePath(d) {
  const toks = d.match(TOKEN_RE) || [];
  let i = 0;
  let x = 0, y = 0, sx = 0, sy = 0;
  let pcx = null, pcy = null, pqx = null, pqy = null;
  let cmd = null, start = null, mosse = 0;
  const segs = [];
  const num = () => {
    const v = parseFloat(toks[i++]);
    if (!isFinite(v)) throw new Error('Numero mancante nel path dell\'asset.');
    return v;
  };
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    else if (!cmd) throw new Error('Path dell\'asset senza comando iniziale.');
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'M') {
      const nx = (rel ? x : 0) + num(), ny = (rel ? y : 0) + num();
      if (++mosse > 1) throw new Error('L\'asset deve contenere un solo sottopercorso (il contorno): metti i fori nel dizionario.');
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
      break;
    } else {
      throw new Error('Comando "' + cmd + '" non ammesso nel path dell\'asset: usa M L H V C S Q T Z.');
    }
  }
  if (!start || !segs.length) throw new Error('Path dell\'asset vuoto o chiuso subito.');
  return { start, segs };
}

function toD(start, segs) {
  let d = 'M ' + f(start[0]) + ' ' + f(start[1]);
  for (const s of segs) d += ' ' + s.c + ' ' + s.pts.map(f).join(' ');
  return d;
}

// Inverte il verso del contorno (i tagli si inseriscono sempre da testa a punta).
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
// Asset: registro, validazione, caricamento da assets/
// ---------------------------------------------------------------------------
const ASSETS = {};
const ASSET_ERRORI = [];

function pointOnLoop(loop, p) {
  let cur = loop.start;
  for (const s of loop.segs) {
    if (same(cur, p, 1e-3)) return true;
    cur = s.pts.slice(-2);
  }
  return false;
}

function validaAsset(dict, loop) {
  const manca = (k) => { throw new Error('dizionario incompleto: manca "' + k + '".'); };
  if (!dict.id) manca('id');
  if (!dict.asset) manca('asset');
  const t = dict.taglio || manca('taglio');
  if (!Array.isArray(t.da) || !Array.isArray(t.a)) manca('taglio.da / taglio.a');
  if (!pointOnLoop(loop, t.da)) throw new Error('taglio.da non sta sul contorno dell\'asset.');
  if (!pointOnLoop(loop, t.a)) throw new Error('taglio.a non sta sul contorno dell\'asset.');
  if (Math.abs(t.da[1] - t.a[1]) > 1e-3) throw new Error('taglio: il bordo dei denti deve essere orizzontale.');
  if (Math.abs(t.a[0] - t.da[0]) < 5) throw new Error('taglio: bordo dei denti troppo corto.');
  const d = dict.denti || manca('denti');
  ['primo', 'passo', 'larghezza', 'fondo', 'maxProfondita', 'lama'].forEach((k) => {
    if (typeof d[k] !== 'number') manca('denti.' + k);
  });
  if (!Array.isArray(d.profili) || !d.profili.length) manca('denti.profili');
  if (d.profili.indexOf('v') < 0) throw new Error('il grezzo non dichiara il profilo "v" in denti.profili.');
  if (d.maxProfondita > d.lama / 2 + 1e-9) throw new Error('denti.maxProfondita supera metà lama.');
  if (d.primo < d.larghezza / 2 - 1e-9) throw new Error('denti.primo troppo piccolo: il primo taglio uscirebbe dal bordo dei denti.');
  if (!Array.isArray(dict.fori)) dict.fori = [];
  for (const foro of dict.fori) {
    if (typeof foro.cx !== 'number' || typeof foro.cy !== 'number' || typeof foro.r !== 'number') {
      manca('fori[i].cx/cy/r');
    }
  }
}

function registraAsset(dict, svgText) {
  const m = svgText.match(/<path[^>]*\bid="contorno"[^>]*\bd="([^"]+)"/)
    || svgText.match(/<path[^>]*\bd="([^"]+)"[^>]*\bid="contorno"/);
  if (!m) throw new Error('asset senza <path id="contorno" d="...">.');
  const loop = parsePath(m[1]);
  validaAsset(dict, loop);
  ASSETS[dict.id] = { dict, loop };
  return ASSETS[dict.id];
}

async function caricaAsset(app, dir) {
  if (!dir) {
    ASSET_ERRORI.push('Cartella della plugin sconosciuta: impossibile leggere assets/.');
    return;
  }
  const base = dir + '/' + ASSET_DIR;
  const adapter = app.vault.adapter;
  let files = [];
  try {
    files = ((await adapter.list(base)) || {}).files || [];
  } catch (e) {
    ASSET_ERRORI.push('Cartella assets/ non leggibile (' + base + '): ' + e.message);
    return;
  }
  for (const path of files.filter((p) => p.endsWith('.json'))) {
    try {
      const dict = JSON.parse(await adapter.read(path));
      const svgText = await adapter.read(base + '/' + dict.asset);
      registraAsset(dict, svgText);
    } catch (e) {
      ASSET_ERRORI.push(path.split('/').pop() + ': ' + e.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Inserimento dei tagli
// ---------------------------------------------------------------------------
// Apre il contorno sul bordo dei denti: si parte dalla punta (`a`) e si gira
// attorno alla chiave fino alla testa (`da`), saltando il segmento da-a.
function openAtTeeth(loop, da, a) {
  let L = loop;
  const dirOf = (lp) => lp.segs.find((s) => s.c === 'L' && same(s.from, da) && same(s.pts, a));
  if (!dirOf(L)) {
    L = reverseLoop(L);
    if (!dirOf(L)) throw new Error('taglio: il segmento dichiarato non è un lato dritto del contorno.');
  }
  const segs = L.segs;
  const k = segs.findIndex((s) => s.c === 'L' && same(s.from, da) && same(s.pts, a));
  const out = [];
  for (let i = 1; i < segs.length; i++) out.push(segs[(k + i) % segs.length]);
  return { start: a, segs: out };
}

function versoInterno(loop, yEdge) {
  let sy = 0;
  for (const p of [loop.start].concat(loop.segs.map((s) => s.pts))) sy += p[1];
  const cy = sy / (1 + loop.segs.reduce((n, s) => n + s.pts.length / 2, 0));
  return cy > yEdge ? 1 : -1;
}

// Un taglio a V: ingresso a c-cw, fondo raccordato, uscita a c+cw (da testa a punta).
function cutSegs(cx, yEdge, depth, denti, dirY) {
  const cw = denti.larghezza / 2;
  const r = denti.fondo;
  const kr = Math.min(cw, r * 1.2);
  const yy = yEdge + depth * dirY;
  return [
    { c: 'L', pts: [cx - cw, yEdge] },
    { c: 'L', pts: [cx - kr, yy - r * dirY] },
    { c: 'Q', pts: [cx, yy, cx + kr, yy - r * dirY] },
    { c: 'L', pts: [cx + cw, yEdge] },
  ];
}

function insertCuts(open, dict, spec) {
  const denti = dict.denti;
  const da = dict.taglio.da, a = dict.taglio.a;
  const yEdge = a[1];
  const dirY = versoInterno({ start: open.start, segs: open.segs }, yEdge);
  const unit = spec.maxDepth / spec.scala;
  const segs = open.segs.map((s) => ({ c: s.c, from: s.from, pts: s.pts.slice() }));
  let cur = open.start;
  // dal dente più vicino alla punta a quello verso la testa (X decrescente)
  for (let i = spec.depths.length - 1; i >= 0; i--) {
    const depth = spec.depths[i] * unit;
    if (depth <= 0) continue;
    const cx = a[0] - denti.primo - i * spec.pitch;
    for (const s of cutSegs(cx, yEdge, depth, denti, dirY)) {
      segs.push({ c: s.c, from: cur, pts: s.pts });
      cur = s.pts.slice(-2);
    }
  }
  return { start: open.start, segs, closed: true };
}

// ---------------------------------------------------------------------------
// Lettura del blocco
// ---------------------------------------------------------------------------
function parseDepths(raw) {
  let tokens = raw.trim().split(/[\s,;.\-\u2013_|]+/).filter(Boolean);
  if (tokens.length === 1 && /^\d{2,}$/.test(tokens[0])) tokens = tokens[0].split('');
  if (!tokens.length) return null;
  const depths = [];
  for (const t of tokens) {
    if (!/^\d$/.test(t)) return null;
    depths.push(parseInt(t, 10));
  }
  return depths;
}

function idGrezzo(value) {
  const v = String(value).toLowerCase();
  if (ASSETS[v]) return v;
  if (TIPO_ALIAS[v] && ASSETS[TIPO_ALIAS[v]]) return TIPO_ALIAS[v];
  return null;
}

function elencoGrezzi() {
  const ids = Object.keys(ASSETS).map((k) => ASSETS[k].dict.id.toUpperCase());
  if (ids.length) return ids.join(', ');
  return 'nessun asset caricato' + (ASSET_ERRORI.length ? ' (' + ASSET_ERRORI.join('; ') + ')' : '');
}

function parseSource(source) {
  const spec = {
    id: null, depths: null, scala: null, pitch: null, name: null, view: 'both',
  };
  let bare = null;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const kv = line.match(/^([A-Za-z0-9]+)\s*[:=]\s*(.+)$/);
    if (kv) {
      const field = FIELD_ALIASES[kv[1].toLowerCase()];
      const value = kv[2].trim();
      if (!field) throw new Error('Campo non riconosciuto: "' + kv[1] + '".');
      if (field === 'type') {
        const id = idGrezzo(value);
        if (!id) throw new Error('Grezzo non disponibile: "' + value + '". Caricati: ' + elencoGrezzi() + '.');
        spec.id = id;
      } else if (field === 'depths') {
        const d = parseDepths(value);
        if (!d) throw new Error('Codice denti non valido: "' + value + '". Usa cifre 0-9 separate da spazi.');
        spec.depths = d;
      } else if (field === 'scala') {
        const s = parseInt(value, 10);
        if (!Number.isInteger(s) || s < 1 || s > 9) {
          throw new Error('Scala non valida: "' + value + '". Usa un numero da 1 a 9.');
        }
        spec.scala = s;
      } else if (field === 'grooves') {
        // accettato per compatibilita': le gole non si disegnano piu' (v2.12)
        const g = parseInt(value, 10);
        if (!Number.isInteger(g) || g < 0 || g > 4) {
          throw new Error('Gole non valide: "' + value + '". Usa un numero da 0 a 4.');
        }
      } else if (field === 'pitch') {
        const p = parseFloat(value.replace(',', '.'));
        if (!Number.isFinite(p) || p < 0.5 || p > 20) {
          throw new Error('Passo non valido: "' + value + '". Usa un numero in mm (0.5-20).');
        }
        spec.pitch = p;
      } else if (field === 'name') {
        spec.name = value;
      } else if (field === 'view') {
        const v = VIEWS[value.toLowerCase()];
        if (!v) throw new Error('Vista non valida: "' + value + '". Usa "primaria", "secondaria" o "entrambe".');
        spec.view = v;
      }
    } else if (/^[0-9][0-9\s,;.\-\u2013_|]*$/.test(line)) {
      bare = parseDepths(line);
    } else {
      throw new Error('Riga non interpretabile: "' + line + '".');
    }
  }
  if (!spec.id) throw new Error('Manca il tipo di grezzo. Es.: "tipo: LF6R". Caricati: ' + elencoGrezzi() + '.');
  const asset = ASSETS[spec.id];
  if (!spec.depths && bare) spec.depths = bare;
  if (!spec.depths) throw new Error('Manca il codice dei denti. Es.: "denti: 1 2 3 4 5".');
  const denti = asset.dict.denti;
  let scala = spec.scala || Math.max(...spec.depths);
  if (scala < 1) scala = 1;
  if (spec.depths.some((d) => d > scala)) throw new Error('Una profondità supera la scala ' + scala + '.');
  spec.scala = scala;
  spec.pitch = spec.pitch || denti.passo;
  // REGOLA: il taglio non supera mai metà lama (il dizionario la dichiara)
  spec.maxDepth = Math.min(denti.maxProfondita, denti.lama / 2);
  const cw = denti.larghezza / 2;
  // centro del primo dente = punta - primo; il taglio più arretrato deve stare
  // dentro il bordo dei denti (da + mezza larghezza)
  const spazio = (asset.dict.taglio.a[0] - denti.primo) - (asset.dict.taglio.da[0] + cw);
  const maxN = Math.floor(spazio / spec.pitch) + 1;
  if (spec.depths.length > maxN) {
    throw new Error('Troppi denti (' + spec.depths.length + ') per il grezzo "' + asset.dict.id.toUpperCase() +
      '" con passo ' + spec.pitch + 'mm: al massimo ' + maxN + '.');
  }
  spec.lama = denti.lama;
  spec.nomeGrezzo = asset.dict.nome || asset.dict.id.toUpperCase();
  return spec;
}

// ---------------------------------------------------------------------------
// Disegno
// ---------------------------------------------------------------------------
const PAD = 3;

function renderFace(spec, face) {
  const asset = ASSETS[spec.id];
  const loop = asset.loop;
  const open = openAtTeeth(loop, asset.dict.taglio.da, asset.dict.taglio.a);
  const c = insertCuts(open, asset.dict, spec);
  let inner = '<path d="' + toD(c.start, c.segs) + ' Z" class="key-line"/>';
  for (const foro of asset.dict.fori) {
    inner += '<circle cx="' + f(foro.cx) + '" cy="' + f(foro.cy) + '" r="' + f(foro.r) + '" class="key-line"/>';
    if (foro.anello) {
      inner += '<circle cx="' + f(foro.cx) + '" cy="' + f(foro.cy) + '" r="' + f(foro.anello) + '" class="key-line"/>';
    }
  }
  let minY = 0, maxY = 0, maxX = 0;
  const pts = [loop.start].concat(...loop.segs.map((s) => [s.from, s.pts.slice(-2)]));
  for (const p of pts) {
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); maxX = Math.max(maxX, p[0]);
  }
  return { inner, w: maxX + PAD * 2, hTop: -minY + PAD, hBot: maxY + PAD, yZero: -minY + PAD };
}

function renderKey(spec) {
  let panels;
  if (spec.view === 'primary') panels = [['primary', renderFace(spec, 'primary')]];
  else if (spec.view === 'secondary') panels = [['secondary', renderFace(spec, 'secondary')]];
  else panels = [['primary', renderFace(spec, 'primary')], ['secondary', renderFace(spec, 'secondary')]];

  const gap = 10;
  const pad = PAD;
  let W = pad, H = 0;
  for (const [, p] of panels) { W += p.w + (panels.length > 1 ? gap : 0); H = Math.max(H, p.hTop + p.hBot); }
  W += pad - (panels.length > 1 ? gap : 0);

  let body = '';
  let x = pad;
  for (const [face, p] of panels) {
    if (face === 'secondary') {
      // la secondaria e' la chiave girata: riflesso del pannello, non rotazione
      body += '<g transform="translate(' + f(x + p.w) + ',' + f(p.yZero) + ') scale(-1,1)">' + p.inner + '</g>';
    } else {
      body += '<g transform="translate(' + f(x) + ',' + f(p.yZero) + ')">' + p.inner + '</g>';
    }
    x += p.w + gap;
  }

  const label = 'Chiave ' + spec.nomeGrezzo + ' ' + PROFILI.v + ', ' + spec.depths.length + ' denti, vista ' +
    (spec.view === 'both' ? 'primaria + secondaria' : spec.view);
  const style = '<style>' +
    '.key-line{fill:none;stroke:#111;stroke-width:0.4;stroke-linejoin:round;stroke-linecap:round}' +
    '</style>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + f(W) + ' ' + f(H) +
    '" role="img" aria-label="' + escapeHtml(label) + '" class="key-svg">' + style + body + '</svg>';
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------
class FrePlugin extends Plugin {
  async onload() {
    await caricaAsset(this.app, this.manifest.dir);
    const render = (source, el) => {
      el.classList.add('fre');
      try {
        const spec = parseSource(source);
        el.innerHTML =
          (spec.name ? '<div class="fre-name">' + escapeHtml(spec.name) + '</div>' : '') +
          renderKey(spec);
      } catch (err) {
        el.innerHTML = '<div class="fre-error">' + escapeHtml(err.message) + '</div>';
      }
    };
    for (const lang of BLOCK_LANGUAGES) {
      this.registerMarkdownCodeBlockProcessor(lang, render);
    }
  }
}

module.exports = FrePlugin;
module.exports.default = FrePlugin;
// hook per i test (Node) e per il tooling di authoring
module.exports._registraAsset = registraAsset;
module.exports._assets = ASSETS;
module.exports._errori = ASSET_ERRORI;
module.exports._parse = parseSource;
module.exports._render = renderKey;
module.exports._face = renderFace;
module.exports._parsePath = parsePath;
module.exports._toD = toD;
