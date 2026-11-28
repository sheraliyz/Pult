'use strict';
// Pult promo: the timeline and a renderer where every frame is a pure function
// of time. render.js calls boot(shots), then seek(t, id) once per frame.

const Q = new URLSearchParams(location.search);
const V = Q.get('v') === '1';
if (V) document.body.classList.add('v');
const FW = V ? 1080 : 1920;
const FH = V ? 1920 : 1080;
const DURATION = 64;
const SHOTS = Q.get('shots') || 'shots/light';
window.DURATION = DURATION;

// ------------------------------------------------------------------ helpers
const $ = (s) => document.querySelector(s);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, k) => a + (b - a) * k;
const prog = (t, a, b) => clamp((t - a) / (b - a));
const E = {
  lin: (x) => x,
  out2: (x) => 1 - (1 - x) * (1 - x),
  out3: (x) => 1 - Math.pow(1 - x, 3),
  out4: (x) => 1 - Math.pow(1 - x, 4),
  out5: (x) => 1 - Math.pow(1 - x, 5),
  in2: (x) => x * x,
  in3: (x) => x * x * x,
  io2: (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2),
  io3: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
  io4: (x) => (x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2),
  back: (x) => 1 + 2.4 * Math.pow(x - 1, 3) + 1.4 * Math.pow(x - 1, 2),
};
const hash = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
// Fades in over [a, a+fi] and out over [b-fo, b].
function env(t, a, b, fi = 0.3, fo = 0.3, ein = E.out3, eout = E.io2) {
  if (t < a || t > b) return 0;
  return Math.min(ein(prog(t, a, a + fi)), 1 - eout(prog(t, b - fo, b)));
}
function show(el, on, disp = 'block') {
  const d = on ? disp : 'none';
  if (el.style.display !== d) el.style.display = d;
  return on;
}
function setHTML(el, html) {
  if (el.__html !== html) {
    el.innerHTML = html;
    el.__html = html;
  }
}
const px = (n) => `${n.toFixed(2)}px`;
const mid = (r) => [r[0] + r[2] / 2, r[1] + r[3] / 2];
const grow = (r, p, q = p) => [r[0] - p, r[1] - q, r[2] + 2 * p, r[3] + 2 * q];
const union = (...rs) => {
  const x0 = Math.min(...rs.map((r) => r[0]));
  const y0 = Math.min(...rs.map((r) => r[1]));
  const x1 = Math.max(...rs.map((r) => r[0] + r[2]));
  const y1 = Math.max(...rs.map((r) => r[1] + r[3]));
  return [x0, y0, x1 - x0, y1 - y0];
};

// ------------------------------------------------------------------ sound cues
// Collected while the timeline is built; render.js hands them to sound.js.
const SFX = [];
const cue = (t, type, o = {}) => SFX.push({ t: Math.round(t * 1000) / 1000, type, ...o });
window.SFX = SFX;

// ------------------------------------------------------------------ captured app
let SH = {};
const IMG = {};
const el = (shot, k) => SH[shot].el[k];
function keyR(shot, re, nth = 0) {
  const hit = SH[shot].keys.filter((k) => re.test(k.t))[nth];
  if (!hit) throw new Error(`no key ${re} in ${shot}`);
  return hit.r;
}
function cardR(shot, re, fallback) {
  const hit = SH[shot].cards.find((k) => re.test(k.t));
  if (!hit && !fallback) throw new Error(`no card ${re} in ${shot}`);
  return hit ? hit.r : fallback;
}
function tabR(shot, re) {
  const hit = (SH[shot].tabs || []).find((k) => re.test(k.t));
  if (!hit) throw new Error(`no tab ${re} in ${shot}`);
  return hit.r;
}
let CW = 8.3966;
let CH = 21.6667;

function img(name, cls = 'shot') {
  const i = new Image();
  i.decoding = 'sync';
  i.className = cls;
  i.src = `${SHOTS}/${name}.png`;
  return i;
}

// ------------------------------------------------------------------ layout
// Boxes (frame px) the camera fits its target into: the whole window, or the
// area left free by a caption at the bottom ("up") or at the top ("down").
const BOX = V
  ? { full: [30, 560, 1020, 1100], up: [40, 520, 1000, 1080], down: [40, 520, 1000, 1080], all: [40, 520, 1000, 1120] }
  : { full: [110, 64, 1700, 952], up: [90, 44, 1740, 730], down: [90, 330, 1740, 706], all: [60, 40, 1800, 1000] };
const ZMAX = V ? 2.7 : 2.6;

function fit(r, box, zmax = ZMAX, zmin = 0.3) {
  const [bx, by, bw, bh] = BOX[box] || box;
  const z = clamp(Math.min(bw / r[2], bh / r[3]), zmin, zmax);
  return { cx: r[0] + r[2] / 2, cy: r[1] + r[3] / 2, fx: bx + bw / 2, fy: by + bh / 2, z };
}

// ------------------------------------------------------------------ timeline
let TRACK = []; // [start, shot, fade]
let CAMS = []; // camera keys
let CURS = []; // cursor segments
let RINGS = [];
let SHADES = [];
let CAPS = [];
let SPRITES = [];
let CLICKS = [];

const WIN_IN = 11.6; // the app window arrives
const WIN_OUT = 55.4; // and leaves for the end card

function build() {
  const W = (n) => SH[n];
  const xt = el('p-term', 'xterm');
  [CW, CH] = SH['p-term'].cell || [CW, CH];
  const row = (r, n = 1) => [xt[0], xt[1] + r * CH, xt[2], n * CH];

  // ---------------- what the window shows
  TRACK = [
    [0, 'p-term', 0],
    [15.0, 'p-drop', 0.12],
    [17.5, 'p-back', 0.16],
    [21.82, 'p-claude', 0],
    [23.4, 'p-ask', 0.16],
    [24.0, 'p-card-after', 0.1],
    [30.3, 'p-files', 0.12],
    [32.2, 'p-up1', 0],
    [32.7, 'p-up2', 0.06],
    [33.2, 'p-up3', 0.06],
    [33.7, 'p-up4', 0.06],
    [34.25, 'p-up5', 0.12],
    [35.05, 'p-editor', 0.14],
    [36.2, 'p-services', 0.12],
    [38.5, 'p-docker', 0.1],
    [40.5, 'p-logs1', 0.1],
    [40.85, 'p-logs2', 0.05],
    [41.2, 'p-logs3', 0.05],
    [41.55, 'p-logs4', 0.05],
    [41.95, 'p-logs-err', 0.12],
    [42.75, 'p-disk', 0.1],
    [43.85, 'p-disk2', 0.12],
    [45.0, 'p-sec', 0.1],
    [47.7, 'p-sec-confirm', 0.16],
    [48.4, 'p-sec-job', 0.12],
    [49.6, 'p-sec-after', 0.16],
    [50.5, 'p-upd', 0.1],
    [51.85, 'p-upd-confirm', 0.16],
    [52.5, 'p-upd-job1', 0.12],
    [53.4, 'p-upd-job2', 0.1],
    [54.3, 'p-upd-job3', 0.14],
  ];

  // ---------------- rects used below
  const banner = [620, 82, 256, 48];
  const tmuxR = el('p-term', 'status');
  const card = el('p-card', 'card');
  const yes = keyR('p-card', /^Ruxsat berish$/);
  const tab1 = tabR('p-claude', /^1$/);
  const agentChips = SH['p-card'].keys.filter((k) => /sb-agent/.test(k.c)).map((k) => k.r);
  const claudeChip = agentChips[0];
  const ping = keyR('p-up1', /^PING/);
  const filesKey = keyR('p-card-after', /^Fayllar$/);
  const tizimKey = keyR('p-editor', /^Tizim$/);
  const xf = el('p-up1', 'xf');
  const listR = [235, 150, 1025, 300];
  const newRow = [244, 388, 1000, 37];
  const tab = (re) => keyR('p-services', re);
  const workerRow = cardR('p-services', /^acme-worker/);
  const f2bCard = cardR('p-sec', /^Fail2ban/);
  const f2bKey = keyR('p-sec', /^O‘rnatish$/);
  const modalSec = el('p-sec-confirm', 'modal');
  const modalSecYes = keyR('p-sec-confirm', /^O‘rnatish$/, 1);
  const updSec = keyR('p-upd', /^Xavfsizliklarini/);
  const modalUpd = el('p-upd-confirm', 'modal');
  const modalUpdYes = keyR('p-upd-confirm', /^Yangilash$/);
  const syAll = [235, 90, 1027, 660];
  const tabsBar = el('p-services', 'syTabs');
  const varRow = cardR('p-disk', /^var\b/, [243, 446, 998, 22]);

  // ---------------- camera: [arrive, move time, target, box, zmax]
  // rv: a tighter target for the 9:16 cut (phones need the UI bigger).
  const K = (t, dur, r, box = 'up', zmax, drift = 0.012, rv = null) => ({ t, dur, r: V && rv ? rv : r, box, zmax, drift });
  const full = [0, 0, 1280, 800];
  const head = el('p-term', 'head');
  CAMS = [
    K(0, 0, full, 'full', 9, 0.004, [xt[0] - 20, head[1] - 10, 540, 7 * CH + 60]),
    K(15.0, 2.6, [xt[0] - 24, head[1] + 4, 640, 7 * CH + 50], 'up', 1.95, 0.012, [xt[0] - 16, head[1] + 4, 500, 7 * CH + 50]),
    K(15.55, 0.5, union(banner, [xt[0] - 24, head[1], 640, 6 * CH + 50]), 'up', 2.0, 0.012, [250, 70, 640, 230]),
    K(18.05, 0.55, [xt[0] - 24, head[1] + 4, 600, 10 * CH + 50], 'up', 2.1, 0.012, [xt[0] - 16, head[1] + 4, 500, 10 * CH + 50]),
    K(20.4, 0.9, full, 'full', 9, 0.006, [216, 0, 600, 300]),
    // Claude
    K(21.82, 0, [xt[0] - 24, head[1] + 4, 640, 22 * CH + 50], 'up', 1.7, 0.012, [xt[0] - 16, head[1] + 4, 500, 22 * CH + 50]),
    K(24.1, 0.45, grow(union(card, tab1), 30, 24), 'up', 2.2, 0.012, grow(card, 30, 40)),
    K(25.0, 0.6, grow(card, 40, 30), 'up', 2.45),
    K(26.9, 0.75, grow(union(...agentChips), 40, 30), 'down', 3.0),
    K(29.9, 0.6, [0, 300, 1280, 500], 'all', 1.1, 0.012, [0, 470, 560, 330]),
    // files
    K(30.9, 0.6, grow(listR, 20, 40), 'up', 1.6, 0.012, [235, 90, 520, 380]),
    K(32.3, 0.55, grow(xf, 70, 40), 'up', 2.2),
    K(33.35, 0.6, grow(union(ping, xf), 40, 30), 'down', 2.3),
    K(34.45, 0.55, grow(newRow, 60, 120), 'up', 1.9, 0.012, [240, 300, 520, 200]),
    K(35.25, 0.5, [216, 60, 1064, 520], 'up', 1.6, 0.012, [216, 40, 520, 420]),
    K(36.05, 0.5, [0, 300, 1280, 500], 'all', 1.1, 0.012, [0, 470, 560, 330]),
    // Tizim
    K(36.6, 0.5, grow(union(tabsBar, workerRow, cardR('p-services', /^fail2ban/)), 30, 20), 'up', 1.6, 0.012, [240, 92, 560, 380]),
    K(38.6, 0.35, grow(union(tabsBar, [243, 150, 998, 260]), 30, 20), 'up', 1.6, 0.012, [240, 92, 560, 330]),
    K(40.6, 0.35, [250, 132, 720, 330], 'up', 2.1, 0.012, [250, 92, 540, 420]),
    K(42.85, 0.35, grow(union(tabsBar, [243, 150, 998, 330]), 30, 20), 'up', 1.55, 0.012, [240, 92, 560, 400]),
    K(44.0, 0.45, grow([243, 150, 998, 360], 30, 20), 'up', 1.55, 0.012, [240, 92, 640, 420]),
    // Xavfsizlik
    K(45.15, 0.45, grow(union(tabsBar, cardR('p-sec', /^SSH: root/)), 30, 20), 'up', 1.6, 0.012, [245, 92, 560, 420]),
    K(46.9, 0.7, grow(union(cardR('p-sec', /^SSH: parol/), f2bCard), 30, 30), 'up', 1.75, 0.012, [245, 450, 560, 260]),
    K(47.95, 0.45, grow(modalSec, 70, 50), 'up', 2.2),
    K(48.75, 0.5, grow([243, 100, 998, 330], 20, 20), 'up', 1.6, 0.012, [243, 92, 740, 360]),
    // Yangilanishlar
    K(50.7, 0.45, grow([243, 95, 998, 260], 20, 20), 'up', 1.65, 0.012, [243, 95, 800, 300]),
    K(52.05, 0.45, grow(modalUpd, 70, 50), 'up', 2.2),
    K(52.75, 0.5, grow([243, 100, 998, 330], 20, 20), 'up', 1.6, 0.012, [243, 140, 560, 360]),
    K(55.0, 0.7, full, 'full', 9, 0),
  ].map((k) => ({ ...k, ...fit(k.r, k.box, k.zmax ?? ZMAX) }));

  // ---------------- cursor: segments of [t, x, y] with clicks
  const at = (r, dx = 0.5, dy = 0.5) => [r[0] + r[2] * dx, r[1] + r[3] * dy];
  CURS = [
    { pts: [[23.25, 640, 460], [23.85, ...at(tab1)]], clicks: [23.92], end: 24.25 },
    { pts: [[25.0, 1010, 470], [25.6, ...at(yes, 0.42, 0.55)]], clicks: [25.72], end: 26.35 },
    { pts: [[29.55, 520, 640], [30.15, ...at(filesKey, 0.4)]], clicks: [30.24] },
    {
      pts: [[30.3, ...at(filesKey, 0.4)], [30.62, 360, 690], [31.55, 690, 300]],
      clicks: [],
      drag: [30.62, 31.65],
      end: 32.1,
      hold: true,
    },
    { pts: [[35.55, 560, 520], [36.05, ...at(tizimKey, 0.4)]], clicks: [36.13], end: 36.6 },
    { pts: [[38.0, 420, 300], [38.38, ...at(tab(/^Docker$/))]], clicks: [38.45] },
    { pts: [[38.45, ...at(tab(/^Docker$/))], [40.35, ...at(tab(/^Loglar$/))]], clicks: [40.45], hold: true },
    { pts: [[40.45, ...at(tab(/^Loglar$/))], [42.6, ...at(tab(/^Disk$/))]], clicks: [42.7], hold: true },
    { pts: [[42.7, ...at(tab(/^Disk$/))], [43.65, ...at(varRow, 0.1)]], clicks: [43.78], hold: true },
    { pts: [[43.78, ...at(varRow, 0.1)], [44.85, ...at(tab(/^Xavfsizlik$/))]], clicks: [44.95], end: 45.5, hold: true },
    { pts: [[47.1, 720, 520], [47.55, ...at(f2bKey)]], clicks: [47.62] },
    { pts: [[47.62, ...at(f2bKey)], [48.22, ...at(modalSecYes)]], clicks: [48.3], end: 48.8, hold: true },
    { pts: [[50.0, 760, 300], [50.38, ...at(tab(/^Yangilanishlar$/))]], clicks: [50.45] },
    { pts: [[50.45, ...at(tab(/^Yangilanishlar$/))], [51.68, ...at(updSec)]], clicks: [51.78], hold: true },
    { pts: [[51.78, ...at(updSec)], [52.32, ...at(modalUpdYes)]], clicks: [52.4], end: 52.95, hold: true },
  ];
  // Consecutive segments share the cursor: a "hold" one starts where the last ended.
  for (const c of CURS) {
    c.t0 = c.pts[0][0];
    c.t1 = c.end ?? Math.max(c.pts[c.pts.length - 1][0] + 0.05, ...c.clicks.map((x) => x + 0.35));
  }
  for (let i = 0; i + 1 < CURS.length; i++) if (CURS[i + 1].hold) CURS[i].t1 = CURS[i + 1].t0;
  CLICKS = CURS.flatMap((c) => c.clicks).sort((a, b) => a - b);

  // ---------------- highlights
  RINGS = [
    { t0: 20.0, t1: 21.5, r: grow(tmuxR, 8, 5) },
    { t0: 27.15, t1: 29.6, r: grow(claudeChip, 5, 4) },
    { t0: 33.55, t1: 34.6, r: grow(ping, 5, 4) },
    { t0: 34.55, t1: 35.2, r: grow(newRow, 2, 0) },
    { t0: 36.75, t1: 38.3, r: grow(workerRow, -4, -4) },
    { t0: 47.0, t1: 47.75, r: grow(f2bCard, -2, -2) },
  ];
  SHADES = [
    { t0: 24.6, t1: 26.0, r: grow(card, 6, 6) },
    { t0: 27.15, t1: 29.6, r: grow(claudeChip, 5, 4) },
  ];
  SPRITES = [
    { shot: 'p-card', r: card, t0: 24.3, t1: 25.95, kind: 'drop' },
    { shot: 'p-up1', r: grow(xf, 0, 0), t0: 31.85, t1: 32.21, kind: 'rise', hard: true },
  ];

  // ---------------- captions (k1: the claim, k2: the detail)
  CAPS = [
    { t0: 12.9, t1: 14.85, k1: 'Xuddi shu ish — <em>Pult’da</em>.' },
    { t0: 15.2, t1: 17.35, k1: 'Internet uzildimi?', k2: 'Pult o‘zi qayta ulanadi.' },
    { t0: 17.7, t1: 21.55, k1: 'Ish <em>to‘xtamaydi</em>.', k2: 'Terminal serverda tmux’da yashaydi — qaytsangiz, <em>qolgan joyidan</em> davom etadi.' },
    { t0: 22.0, t1: 23.85, k1: 'Claude Code bilan ishlaysizmi?' },
    { t0: 24.3, t1: 26.5, k1: 'Ruxsat so‘rasa — <em>bir bosishda</em> javob.', k2: 'Boshqa terminalda bo‘lsangiz ham kartochka chiqadi.' },
    { t0: 26.95, t1: 29.7, k1: 'Limitlar <em>doim ko‘z oldingizda</em>.', k2: 'Claude Code va agy: 5 soatlik va haftalik limit.', pos: 'top' },
    { t0: 30.85, t1: 32.95, k1: 'Fayllarni <em>sudrab tashlang</em>.' },
    { t0: 33.15, t1: 35.0, k1: 'Yuklayotganda ham <em>ping past</em>.', k2: 'Pult tarmoqni sezib uzatadi — terminal qotmaydi.', pos: 'top' },
    { t0: 35.2, t1: 36.25, k1: 'Faylni <em>shu yerda</em> tahrirlang.' },
    { t0: 36.6, t1: 38.4, k1: 'Xizmatlar', k2: 'Holati, loglari, qayta ishga tushirish — terminalsiz.', tag: 'TIZIM' },
    { t0: 38.6, t1: 40.4, k1: 'Docker', k2: 'Konteynerlar, portlar, CPU va RAM.', tag: 'TIZIM' },
    { t0: 40.6, t1: 42.65, k1: 'Loglar — <em>jonli</em>', k2: 'Xatolar qizil rangda, filtr bilan.', tag: 'TIZIM' },
    { t0: 42.85, t1: 44.85, k1: 'Disk', k2: 'Joy nimaga ketganini ko‘rsatadi.', tag: 'TIZIM' },
    { t0: 45.15, t1: 47.55, k1: 'Xavfsizlik tekshiruvi', k2: 'SSH, ochiq portlar, firewall, kirishga urinishlar.' },
    { t0: 48.5, t1: 50.4, k1: 'Muammoni <em>bir bosishda</em> tuzatadi.', k2: 'fail2ban, SSH sozlamasi, avtomatik yangilanishlar.' },
    { t0: 50.6, t1: 52.3, k1: 'Yangilanishlar', k2: '12 ta paket, 7 tasi xavfsizlik uchun.' },
    { t0: 52.55, t1: 55.2, k1: 'Aloqa uzilsa ham <em>yarim yo‘lda qolmaydi</em>.', k2: 'Jarayon serverda ishlaydi — Pult qaytib ulanganda ko‘rsatadi.' },
  ];

  buildSfx();
}

// ------------------------------------------------------------------ act 1 text
const OLD = {
  typed: './deploy.sh',
  t0: 0.85,
  cps: 0.062,
};
OLD.enter = OLD.t0 + OLD.typed.length * OLD.cps + 0.12;
const DROP1 = 4.5;

function oldBar(p, n = 22) {
  return `<span class="bar" style="width:${n * 18}px"><i style="width:${(p * 100).toFixed(2)}%"></i></span>`;
}
const nb = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

function oldLines(t) {
  const L = [];
  L.push('<span class="m">PS C:\\Users\\Siz&gt; ssh root@203.0.113.10</span>');
  const n = clamp(Math.floor((t - OLD.t0) / OLD.cps), 0, OLD.typed.length);
  const cur = '<span class="cur"></span>';
  const typing = t < OLD.enter;
  L.push(`<span class="p">root@server:~#</span> ${OLD.typed.slice(0, n)}${typing && Math.floor(t * 2.2) % 2 === 0 ? cur : typing ? '<span class="cur" style="opacity:0"></span>' : ''}`);
  if (t >= OLD.enter + 0.25) L.push('<span class="m">[1/4]</span> git pull <span class="m">.....................</span> <span class="ok">ok</span>');
  if (t >= OLD.enter + 0.55) L.push('<span class="m">[2/4]</span> docker compose build <span class="m">.........</span> <span class="ok">ok</span>');
  if (t >= OLD.enter + 0.85) {
    L.push('<span class="m">[3/4]</span> migratsiya: 2 510 ta yozuv');
    const p = 0.64 * E.out2(prog(t, OLD.enter + 0.85, DROP1));
    L.push(`      ${oldBar(p)}  ${String(Math.round(p * 100)).padStart(3)}%  <span class="m">${nb(Math.round(p * 2510)).padStart(5)} / 2 510</span>`);
  }
  if (t >= DROP1 + 0.12) L.push('<span class="r">client_loop: send disconnect: Connection reset</span>');
  if (t >= DROP1 + 0.24) L.push('<span class="r">Connection to 203.0.113.10 closed.</span>');
  if (t >= DROP1 + 0.4) L.push(`PS C:\\Users\\Siz&gt; ${Math.floor((t - DROP1) * 2) % 2 === 0 ? cur : ''}`);
  return L.join('\n');
}

// ------------------------------------------------------------------ the live terminal
const PROMPT = '<span class="vt-g">demo@acme-prod</span>:<span class="vt-b">~</span>$ ';
function bar(p, cells = 30) {
  return `<span class="bar" style="width:${(cells * CW).toFixed(2)}px"><i style="width:${(p * 100).toFixed(2)}%"></i></span>`;
}
const pct = (p) => `${String(Math.round(p * 100)).padStart(3)}%`;

// Rows to draw over the captured terminal: { rect, rows: [[row, html]] }.
function vtAt(t) {
  const xt = SH['p-term'].el.xterm;
  if (t < 21.82) {
    const done = t >= 17.5;
    const p = done ? 1 : 0.22 + 0.39 * E.io2(prog(t, WIN_IN, 15.0));
    const rows = [
      [0, `${PROMPT}./deploy.sh`],
      [1, '<span class="vt-d">[1/4]</span> git pull --ff-only <span class="vt-d">............</span> <span class="vt-ok">ok</span>'],
      [2, '<span class="vt-d">[2/4]</span> docker compose build api <span class="vt-d">.....</span> <span class="vt-ok">ok</span>'],
      [3, '<span class="vt-d">[3/4]</span> migratsiya: 2 510 ta yozuv'],
      [4, `      ${bar(p)}  ${pct(p)}  <span class="vt-d">${nb(Math.round(p * 2510)).padStart(5)} / 2 510</span>`],
    ];
    if (done) {
      rows.push([5, '<span class="vt-d">[4/4]</span> restart api <span class="vt-d">..................</span> <span class="vt-ok">ok</span>']);
      rows.push([7, '<span class="vt-ok">✓ Tayyor</span> <span class="vt-d">· 4 daqiqa 12 soniya</span>']);
      rows.push([8, `${PROMPT}<span class="vt-cur"></span>`]);
    }
    return { rect: xt, rows, dim: t >= 15.0 && t < 17.5 ? 0.45 : 0 };
  }
  if (t < 24.0) {
    // Terminal 2: Claude Code takes the request, then asks for permission.
    const typed = 'testlarni ishga tushir';
    const n = clamp(Math.floor((t - 22.05) / 0.035), 0, typed.length);
    const rows = [[0, `<span class="vt-w">&gt;</span> ${typed.slice(0, n)}${t < 22.95 ? '<span class="vt-cur"></span>' : ''}`]];
    if (t >= 23.0 && t < 23.4) rows.push([1, `<span style="color:#ff8a5c">✻</span> <span class="vt-d">Ishlayapman…</span>`]);
    if (t >= 23.4) {
      rows.push([1, '<span class="vt-ok">●</span> <span class="vt-w">Bash</span>(npm test)']);
      rows.push([2, '  <span class="vt-d">└ Run the test suite</span>']);
      rows.push([4, 'Do you want to proceed?']);
      rows.push([5, '<span style="color:#ff8a5c">❯ 1. Yes</span>   2. No']);
    }
    return { rect: [xt[0], xt[1] + 15 * CH, xt[2], 12 * CH], rows, dim: 0 };
  }
  return null;
}

// ------------------------------------------------------------------ sound cues
function buildSfx() {
  SFX.length = 0;
  // Act 1: typing, output, the drop.
  for (let i = 0; i < OLD.typed.length; i++) cue(OLD.t0 + i * OLD.cps, 'key', { v: 0.7 + 0.3 * hash(i) });
  cue(OLD.enter, 'enter');
  [0.25, 0.55, 0.85].forEach((d) => cue(OLD.enter + d, 'tick', { v: 0.5 }));
  cue(DROP1, 'glitch');
  cue(DROP1 + 0.12, 'err');
  cue(5.0, 'thud');
  cue(5.9, 'thud', { v: 1.1 });
  // Act 2: the signal dot, the reveal, the name printed dot by dot.
  cue(8.0, 'blip');
  cue(8.42, 'swell', { d: 0.6 });
  for (let i = 0; i < LOGO_STEPS; i++) cue(LOGO.t0 + (i / LOGO_STEPS) * (LOGO.t1 - LOGO.t0), 'print', { i });
  cue(LOGO.t1, 'chime');
  cue(10.25, 'air');
  cue(WIN_IN, 'whoosh', { d: 0.7 });
  // Act 3.
  cue(15.0, 'drop');
  [15.05, 15.8, 16.6].forEach((t, i) => cue(t, 'count', { i }));
  cue(17.5, 'connect');
  // Captions land like keys.
  for (const c of CAPS) cue(c.t0, 'cap', { v: c.tag ? 0.8 : 1 });
  // Clicks, drags, things that pop.
  for (const t of CLICKS) cue(t, 'click');
  cue(21.6, 'whip', { d: 0.35 });
  for (let i = 0; i < 22; i++) cue(22.05 + i * 0.035, 'key', { v: 0.5 + 0.2 * hash(i + 40) });
  cue(22.2 + 22 * 0.035 + 0.6, 'enter', { v: 0.6 });
  cue(23.4, 'pop', { m: 79 });
  cue(24.3, 'notify');
  cue(25.95, 'swish', { d: 0.25 });
  cue(30.6, 'grab');
  cue(31.65, 'drop-file');
  cue(31.85, 'pop', { m: 76 });
  [32.7, 33.2, 33.7].forEach((t) => cue(t, 'tick', { v: 0.35 }));
  cue(34.25, 'done');
  cue(47.7, 'pop', { m: 74 });
  cue(49.6, 'done');
  cue(51.85, 'pop', { m: 74 });
  cue(54.3, 'done');
  // Outro.
  cue(WIN_OUT, 'whoosh', { d: 0.8 });
  for (let i = 0; i < 16; i++) cue(57.25 + hash(i + 11) * 0.25, 'fall', { i });
  cue(LOGOS[1].pop, 'impact');
  cue(LOGOS[1].pop, 'blip', { v: 0.7 });
  for (let i = 0; i < LOGO_STEPS; i++) cue(LOGOS[1].p0 + (i / LOGO_STEPS) * (LOGOS[1].p1 - LOGOS[1].p0), 'print', { i, v: 0.8 });
  cue(LOGOS[1].p1, 'chime', { hi: 1 });
  CHIPS.forEach((_, i) => cue(CHIP0 + i * 0.22, 'keydown', { i }));
  cue(61.45, 'click');
  SFX.sort((a, b) => a.t - b.t);
}

// ------------------------------------------------------------------ logo
const LOGO = { t0: 9.25, t1: 10.0 };
const LOGO_STEPS = 18;
const CHIPS = ['Windows 10 / 11', 'Bepul', 'Ochiq kod', 'O‘zbek tilida'];
const CHIP0 = 59.4;
let LG = null; // measured logo geometry

function measureLogo() {
  const word = $('#logo .word');
  const fs = parseFloat(getComputedStyle(word).fontSize);
  const c = document.createElement('canvas').getContext('2d');
  c.font = `900 ${fs}px Doto`;
  const m = c.measureText('pult');
  const u = c.measureText('u');
  const w = m.width;
  const dot = fs * 0.13;
  const gap = fs * 0.07;
  const total = w + gap + dot;
  const left = FW / 2 - total / 2;
  const base = FH / 2 + (V ? 10 : 30); // baseline
  return { fs, w, dot, gap, left, base, xh: u.actualBoundingBoxAscent, asc: m.fontBoundingBoxAscent || fs * 0.8 };
}

// ------------------------------------------------------------------ DOM
const D = {};
function setupDom() {
  for (const id of ['frame', 'bg', 'bgShade', 'stage', 'rig', 'win', 'shots', 'vt', 'sprites', 'banner', 'ghost', 'shade', 'rings', 'ripple', 'cursor', 'caps', 'wall', 'reveal', 'logo', 'dotL', 'tagline', 'subline', 'chips', 'cta', 'dark', 'oldwin', 'oldvt', 'big1', 'big2', 'fadeK', 'mbg']) D[id] = document.getElementById(id);
  D.word = $('#logo .word');
  // Two more copies of the old terminal's text for the tearing glitch.
  for (const k of ['oldvt2', 'oldvt3']) {
    const c = D.oldvt.cloneNode(false);
    c.id = k;
    c.style.display = 'none';
    D.oldwin.append(c);
    D[k] = c;
  }
  D.bannerTxt = $('#banner .txt');
  D.spin = $('#banner .spin');

  const names = [...new Set(TRACK.map((x) => x[1]).concat(SPRITES.map((s) => s.shot)))];
  for (const n of names) {
    IMG[n] = img(n);
    D.shots.append(IMG[n]);
  }
  for (const s of SPRITES) {
    const box = document.createElement('div');
    box.className = 'sprite';
    const i = img(s.shot, '');
    box.append(i);
    D.sprites.append(box);
    s.el = box;
    s.img = i;
  }
  D.vtMask = document.createElement('div');
  D.vtMask.className = 'vt-mask';
  D.win.append(D.vtMask);
  for (const r of RINGS) {
    r.el = document.createElement('div');
    r.el.className = 'ring';
    D.rings.append(r.el);
  }
  for (const c of CAPS) {
    const box = document.createElement('div');
    box.className = 'cap';
    const lines = [];
    if (c.tag) lines.push(`<div style="margin-bottom:16px"><div class="tag"><i></i>${c.tag}</div></div>`);
    lines.push(`<div class="k1"><span class="line"><span>${c.k1}</span></span></div>`);
    if (c.k2) lines.push(`<br><div class="k2"><span class="line"><span>${c.k2}</span></span></div>`);
    box.innerHTML = lines.join('');
    D.caps.append(box);
    c.el = box;
    c.k1el = box.querySelector('.k1');
    c.k2el = box.querySelector('.k2');
    c.tagel = box.querySelector('.tag');
  }
  // End card: a wall of real screens.
  const wallShots = ['p-claude', 'p-sec', 'p-logs3', 'p-files', 'p-docker', 'p-upd-job3', 'p-disk', 'p-split', 'p-services', 'p-card', 'p-editor', 'p-stats', 'p-home', 'p-up3', 'p-logs-err', 'p-sec-after'];
  D.tiles = wallShots.map((n, i) => {
    const tdiv = document.createElement('div');
    tdiv.className = 'tile';
    const theme = i !== WALL_SELF && i % 3 === 1 ? 'dark' : 'light';
    const im = new Image();
    im.decoding = 'sync';
    im.src = `${SHOTS.replace(/light$/, theme)}/small/${n}.png`;
    tdiv.append(im);
    D.wall.append(tdiv);
    return tdiv;
  });
  D.chipEls = CHIPS.map((txt) => {
    const c = document.createElement('div');
    c.className = 'chip';
    c.textContent = txt;
    D.chips.append(c);
    return c;
  });
}

// ------------------------------------------------------------------ camera
function camAt(t) {
  let i = 0;
  while (i + 1 < CAMS.length && t >= CAMS[i + 1].t - CAMS[i + 1].dur) i++;
  const k = CAMS[i];
  const held = (kk, tt) => ({ ...kk, z: kk.z * (1 + kk.drift * Math.max(0, tt - kk.t)) });
  if (t >= k.t || i === 0) return held(k, t);
  const a = held(CAMS[i - 1], k.t - k.dur);
  const e = E.io3(prog(t, k.t - k.dur, k.t));
  return {
    cx: lerp(a.cx, k.cx, e),
    cy: lerp(a.cy, k.cy, e),
    fx: lerp(a.fx, k.fx, e),
    fy: lerp(a.fy, k.fy, e),
    z: a.z * Math.pow(k.z / a.z, e),
  };
}
let CAM = null;
const toFrame = (x, y) => [(x - CAM.cx) * CAM.z + CAM.fx, (y - CAM.cy) * CAM.z + CAM.fy];
function rectToFrame(r) {
  const [x0, y0] = toFrame(r[0], r[1]);
  const [x1, y1] = toFrame(r[0] + r[2], r[1] + r[3]);
  return [x0, y0, x1 - x0, y1 - y0];
}

// ------------------------------------------------------------------ scenes
function renderDark(t) {
  if (!show(D.dark, t < 8.0)) return;
  // The window settles in, the deploy runs, the link dies.
  const a = env(t, 0.12, 8.0, 0.7, 0.4);
  const push = 1 + 0.06 * E.io2(prog(t, 0.3, DROP1));
  let sx = 0;
  let sy = 0;
  if (t >= DROP1 && t < DROP1 + 0.5) {
    const k = 1 - prog(t, DROP1, DROP1 + 0.5);
    sx = (hash(Math.floor(t * 60)) - 0.5) * 34 * k;
    sy = (hash(Math.floor(t * 60) + 9) - 0.5) * 16 * k;
  }
  const dim = E.io2(prog(t, 5.0, 5.6));
  D.oldwin.style.opacity = a;
  D.oldwin.style.transform = `translate(${px(sx)}, ${px(sy)}) scale(${(0.965 + 0.035 * E.out3(prog(t, 0.12, 0.9))) * push})`;
  D.oldwin.style.filter = dim > 0 ? `brightness(${1 - 0.62 * dim}) blur(${(dim * 5).toFixed(2)}px)` : 'none';
  setHTML(D.oldvt, oldLines(t));
  const g = t >= DROP1 && t < DROP1 + 0.45 ? 1 - prog(t, DROP1, DROP1 + 0.45) : 0;
  D.oldvt.style.textShadow = g > 0 ? `${px(-6 * g)} 0 rgba(255,40,60,0.75), ${px(6 * g)} 0 rgba(40,220,255,0.7)` : 'none';
  // Tearing: the picture jumps sideways in bands, like a dying video link.
  if (g > 0.2) {
    const f = Math.floor(t * 60);
    const y0 = (hash(f + 3) * 70).toFixed(1);
    const y1 = Math.min(100, Number(y0) + 8 + hash(f + 4) * 22).toFixed(1);
    D.oldvt.style.clipPath = `polygon(0 0, 100% 0, 100% ${y0}%, 0 ${y0}%)`;
    D.oldvt2.style.display = 'block';
    setHTML(D.oldvt2, oldLines(t));
    D.oldvt2.style.clipPath = `polygon(0 ${y0}%, 100% ${y0}%, 100% ${y1}%, 0 ${y1}%)`;
    D.oldvt2.style.transform = `translateX(${px((hash(f + 6) - 0.5) * 90 * g)})`;
    D.oldvt3.style.display = 'block';
    setHTML(D.oldvt3, oldLines(t));
    D.oldvt3.style.clipPath = `polygon(0 ${y1}%, 100% ${y1}%, 100% 100%, 0 100%)`;
    D.oldvt3.style.transform = `translateX(${px((hash(f + 8) - 0.5) * 40 * g)})`;
    D.oldwin.style.filter = `brightness(${1 + 0.6 * g * hash(f + 9)}) contrast(${1 + 0.4 * g})`;
  } else {
    D.oldvt.style.clipPath = 'none';
    D.oldvt2.style.display = 'none';
    D.oldvt3.style.display = 'none';
  }
  // The two lines.
  const big = (elx, a0, yy) => {
    const k = env(t, a0, 7.65, 0.55, 0.35);
    show(elx, k > 0);
    elx.style.opacity = k;
    elx.style.top = px(yy + (1 - E.out3(prog(t, a0, a0 + 0.55))) * 34);
    elx.style.filter = k < 1 && t > 7.2 ? `blur(${((1 - k) * 8).toFixed(1)}px)` : 'none';
  };
  big(D.big1, 5.0, FH / 2 - (V ? 150 : 128));
  big(D.big2, 5.9, FH / 2 + (V ? 0 : 12));
  D.dark.style.opacity = 1 - E.io2(prog(t, 7.7, 8.0));
}

// The dot appears, the light world grows out of it (intro only), then the dot
// prints the name and lands after "t".
const LOGOS = [
  { pop: 8.0, move: 9.0, p0: LOGO.t0, p1: LOGO.t1, tag: 10.2, sub: 10.55, leave: 11.3, end: 12.0 },
  { pop: 57.62, move: 57.74, p0: 57.9, p1: 58.4, tag: 58.55, sub: 58.85, leave: null, end: 99 },
];
function renderLogo(t) {
  if (!LG) LG = measureLogo();
  show(D.reveal, false);
  const cx = FW / 2;
  const cy = FH / 2;
  const rr = t < 9.05 ? 2300 * E.in3(prog(t, 8.42, 9.05)) + (t >= 8.42 ? 8 : 0) : 0;
  const clip = t >= 8.42 && t < 9.05 ? `circle(${rr.toFixed(1)}px at ${cx}px ${cy}px)` : 'none';
  D.bg.style.clipPath = clip;
  D.bgShade.style.clipPath = clip;

  const L = LOGOS.find((l) => t >= l.pop - 0.02 && t < l.end);
  show(D.dotL, !!L);
  show(D.logo, !!L && t >= L.p0);
  show(D.tagline, false);
  show(D.subline, false);
  if (!L) return;
  const outro = L === LOGOS[1];
  const dotY = LG.base - LG.xh * 0.5;
  const startX = LG.left - LG.dot * 1.4;
  const endX = LG.left + LG.w + LG.gap + LG.dot / 2;
  const pop = E.back(prog(t, L.pop, L.pop + 0.28));
  let dr = (LG.dot / 2) * pop * (outro ? 1 : 1 + 0.25 * Math.sin(prog(t, 8.3, 9.0) * Math.PI));
  let dx = cx;
  let dy = cy;
  let reveal = 0;
  if (t >= L.move) {
    const m = E.io3(prog(t, L.move, L.p0));
    dx = lerp(cx, startX, m);
    dy = lerp(cy, dotY, m);
  }
  if (t >= L.p0) {
    const k = prog(t, L.p0, L.p1);
    const step = Math.floor(k * LOGO_STEPS) / LOGO_STEPS;
    dx = lerp(startX, endX, step === 1 ? 1 : step + (0.5 / LOGO_STEPS) * E.out2((k * LOGO_STEPS) % 1));
    dy = dotY;
    reveal = step;
    if (t >= L.p1) {
      dx = endX;
      const b = prog(t, L.p1, L.p1 + 0.35);
      dy = dotY - Math.sin(b * Math.PI) * LG.dot * 0.9 * (1 - b);
      reveal = 1;
    }
  }
  // Intro: the logo lifts and shrinks away while the window rises.
  let lift = 0;
  let sc = 1;
  let alpha = 1;
  if (L.leave != null && t >= L.leave) {
    const k = E.io3(prog(t, L.leave, L.end));
    lift = k * (V ? 420 : 300);
    sc = 1 - 0.35 * k;
    alpha = 1 - E.in2(prog(t, L.leave + 0.15, L.end - 0.05));
  }
  const up = outro ? (V ? 150 : 120) : 0;
  const tf = (x, y) => [cx + (x - cx) * sc, cy + (y - cy) * sc - lift - up];
  const [ox, oy] = tf(dx, dy);
  D.dotL.style.left = px(ox - dr * sc);
  D.dotL.style.top = px(oy - dr * sc);
  D.dotL.style.width = D.dotL.style.height = px(dr * 2 * sc);
  D.dotL.style.opacity = alpha;
  const [wx, wy] = tf(LG.left, LG.base - LG.asc);
  D.logo.style.left = px(wx);
  D.logo.style.top = px(wy);
  D.logo.style.transform = `scale(${sc})`;
  D.logo.style.transformOrigin = '0 0';
  D.logo.style.opacity = alpha;
  D.word.style.clipPath = `inset(-10% ${((1 - reveal) * 100).toFixed(2)}% -10% 0)`;
  const tagK = env(t, L.tag, L.end - 0.25, 0.55, 0.35);
  const subK = env(t, L.sub, L.end - 0.3, 0.55, 0.3);
  const tagY = LG.base + (V ? 120 : 110) - up - lift;
  show(D.tagline, tagK > 0);
  D.tagline.style.opacity = tagK * (outro ? 1 : alpha);
  D.tagline.style.top = px(tagY + (1 - tagK) * 26);
  show(D.subline, subK > 0);
  D.subline.style.opacity = subK * 0.95 * (outro ? 1 : alpha);
  D.subline.style.top = px(tagY + (V ? 86 : 96) + (1 - subK) * 20);
  D.tagline.innerHTML = outro ? 'Butun server — <em>bitta pult</em>da.' : 'Serveringiz — <em>bitta pult</em>da.';
}

function renderWindow(t) {
  const on = t >= WIN_IN && t < WALL_HAND;
  show(D.stage, on);
  show(D.bg, t >= 8.42);
  show(D.bgShade, t >= 8.42);
  if (!on) {
    show(D.shade, false);
    show(D.cursor, false);
    show(D.ripple, false);
    for (const r of RINGS) show(r.el, false);
    for (const c of CAPS) show(c.el, false);
    return;
  }
  CAM = camAt(t);
  D.win.style.transform = `translate(${px(CAM.fx - CAM.cx * CAM.z)}, ${px(CAM.fy - CAM.cy * CAM.z)}) scale(${CAM.z.toFixed(5)})`;

  // Entrance, whip and exit on the rig around the frame centre.
  let rig = '';
  let blur = 0;
  if (t < WIN_IN + 1.1) {
    const k = E.out4(prog(t, WIN_IN, WIN_IN + 1.1));
    rig = `translateY(${px((1 - k) * (V ? 1300 : 820))}) rotateX(${((1 - k) * 32).toFixed(3)}deg) scale(${(0.86 + 0.14 * k).toFixed(4)})`;
  } else if (t >= 21.6 && t < 22.04) {
    const k = prog(t, 21.6, 22.04);
    const e = k < 0.5 ? E.in3(k * 2) * -1 : 1 - E.out3((k - 0.5) * 2);
    rig = `translateX(${px(e * FW * 0.9)})`;
    blur = Math.sin(k * Math.PI) * 60;
  } else if (t >= WIN_OUT) {
    // Into its place in the wall of screens.
    const k = E.io3(prog(t, WIN_OUT, WALL_HAND));
    const tr = tileRect(WALL_SELF, t);
    const s = tr[2] / (1280 * CAM.z);
    const wc = [CAM.fx + (640 - CAM.cx) * CAM.z, CAM.fy + (400 - CAM.cy) * CAM.z];
    const tc = [tr[0] + tr[2] / 2, tr[1] + tr[3] / 2];
    const sc = lerp(1, s, k);
    const tx = lerp(0, tc[0] - FW / 2 - s * (wc[0] - FW / 2), k);
    const ty = lerp(0, tc[1] - FH / 2 - s * (wc[1] - FH / 2), k);
    rig = `translate(${px(tx)}, ${px(ty)}) scale(${sc.toFixed(5)})`;
  }
  D.rig.style.opacity = 1;
  D.rig.style.transform = rig;
  if (blur > 0.5) {
    D.mbg.setAttribute('stdDeviation', `${blur.toFixed(1)} 0`);
    D.rig.style.filter = 'url(#mb)';
  } else D.rig.style.filter = 'none';

  // Captured screens, cross-faded.
  let i = 0;
  while (i + 1 < TRACK.length && t >= TRACK[i + 1][0]) i++;
  const [s0, name, fade] = TRACK[i];
  const prev = i > 0 ? TRACK[i - 1][1] : null;
  const k = fade > 0 ? prog(t, s0, s0 + fade) : 1;
  for (const [n, im] of Object.entries(IMG)) {
    const top = n === name;
    const under = n === prev && k < 1;
    show(im, top || under);
    if (top) {
      im.style.opacity = k;
      im.style.zIndex = 2;
    } else if (under) {
      im.style.opacity = 1;
      im.style.zIndex = 1;
    }
  }

  renderVt(t);
  renderSprites(t);
  renderBanner(t);
  renderGhost(t);
  renderOverlays(t);
  renderCaptions(t);
}

function renderVt(t) {
  const v = vtAt(t);
  show(D.vt, !!v);
  show(D.vtMask, false);
  if (!v) return;
  const [x, y, w, h] = v.rect;
  D.vt.style.left = px(x - 2);
  D.vt.style.top = px(y);
  D.vt.style.width = px(w + 4);
  D.vt.style.height = px(h);
  setHTML(D.vt, v.rows.map(([r, html]) => `<div class="row" style="top:${(r * CH).toFixed(3)}px;left:2px">${html}</div>`).join(''));
  D.vt.style.opacity = 1;
  D.vt.style.color = v.dim ? '#9a9aa2' : '#e4e4e7';
  D.vt.style.filter = v.dim ? `saturate(${1 - v.dim}) brightness(${1 - v.dim * 0.4})` : 'none';
}

function renderSprites(t) {
  for (const s of SPRITES) {
    const on = t >= s.t0 && t < s.t1;
    show(s.el, on);
    if (!on) continue;
    const [x, y, w, h] = s.r;
    s.el.style.left = px(x);
    s.el.style.top = px(y);
    s.el.style.width = px(w);
    s.el.style.height = px(h);
    s.img.style.left = px(-x);
    s.img.style.top = px(-y);
    if (s.kind === 'drop') {
      const a = E.back(prog(t, s.t0, s.t0 + 0.32));
      const o = 1 - E.io2(prog(t, s.t1 - 0.22, s.t1));
      s.el.style.opacity = Math.min(prog(t, s.t0, s.t0 + 0.12), o);
      s.el.style.transform = `translateY(${px((1 - a) * -14 + (1 - o) * -6)}) scale(${(0.97 + 0.03 * a - 0.03 * (1 - o)).toFixed(4)})`;
    } else {
      const a = E.out3(prog(t, s.t0, s.t0 + 0.3));
      s.el.style.opacity = a;
      s.el.style.transform = `translateY(${px((1 - a) * 18)})`;
    }
  }
}

function renderBanner(t) {
  const on = t >= 15.05 && t < 17.65;
  show(D.banner, on, 'flex');
  if (!on) return;
  const secs = t < 15.8 ? 3 : t < 16.6 ? 2 : t < 17.2 ? 1 : 0;
  D.bannerTxt.textContent = secs ? `Aloqa uzildi · ${secs} soniyadan so‘ng qayta ulanadi` : 'Aloqa uzildi · qayta ulanmoqda…';
  const a = E.out3(prog(t, 15.05, 15.3));
  const o = 1 - E.io2(prog(t, 17.45, 17.65));
  D.banner.style.left = '748px';
  D.banner.style.top = '86px';
  D.banner.style.opacity = Math.min(a, o);
  D.banner.style.transform = `translateX(-50%) translateY(${px((1 - a) * -10)}) scale(${(0.97 + 0.03 * a) * (0.96 + 0.04 * o)})`;
  D.spin.style.transform = `rotate(${((t * 420) % 360).toFixed(1)}deg)`;
}

function renderGhost(t) {
  const c = CURS.find((x) => x.drag);
  const on = t >= c.drag[0] - 0.1 && t < c.drag[1] + 0.18;
  show(D.ghost, on, 'flex');
  if (!on) return;
  const [x, y] = cursorPos(c, t);
  const a = E.back(prog(t, c.drag[0] - 0.1, c.drag[0] + 0.15));
  const o = 1 - E.io2(prog(t, c.drag[1], c.drag[1] + 0.18));
  D.ghost.style.left = px(x + 14);
  D.ghost.style.top = px(y + 12);
  D.ghost.style.opacity = Math.min(1, a) * o;
  D.ghost.style.transform = `rotate(${(-3 * o).toFixed(2)}deg) scale(${(0.9 + 0.1 * a) * (0.7 + 0.3 * o)})`;
}

function cursorPos(c, t) {
  const p = c.pts;
  if (t <= p[0][0]) return [p[0][1], p[0][2]];
  for (let i = 0; i + 1 < p.length; i++) {
    const [ta, xa, ya] = p[i];
    const [tb, xb, yb] = p[i + 1];
    if (t <= tb) {
      const e = E.io3(prog(t, ta, tb));
      const dx = xb - xa;
      const dy = yb - ya;
      const len = Math.hypot(dx, dy) || 1;
      const arc = Math.sin(e * Math.PI) * Math.min(50, len * 0.12);
      return [lerp(xa, xb, e) + (-dy / len) * arc, lerp(ya, yb, e) + (dx / len) * arc];
    }
  }
  const l = p[p.length - 1];
  return [l[1], l[2]];
}

function renderOverlays(t) {
  // Spotlight.
  const sh = SHADES.find((s) => t >= s.t0 && t < s.t1);
  show(D.shade, !!sh);
  if (sh) {
    const k = env(t, sh.t0, sh.t1, 0.35, 0.3);
    const [x, y, w, h] = rectToFrame(sh.r);
    D.shade.style.left = px(x);
    D.shade.style.top = px(y);
    D.shade.style.width = px(w);
    D.shade.style.height = px(h);
    D.shade.style.boxShadow = `0 0 0 4000px rgba(18, 19, 20, ${(0.55 * k).toFixed(3)})`;
  }
  // Rings.
  for (const r of RINGS) {
    const k = env(t, r.t0, r.t1, 0.3, 0.25, E.back);
    show(r.el, k > 0);
    if (k <= 0) continue;
    const [x, y, w, h] = rectToFrame(r.r);
    const g = (1 - Math.min(1, k)) * 14;
    r.el.style.left = px(x - g);
    r.el.style.top = px(y - g);
    r.el.style.width = px(w + 2 * g);
    r.el.style.height = px(h + 2 * g);
    r.el.style.opacity = clamp(k);
    r.el.style.borderRadius = px(Math.min(14, 6 + CAM.z * 3));
  }
  // Cursor.
  const c = CURS.find((s) => t >= s.t0 - 0.15 && t < s.t1);
  show(D.cursor, !!c);
  show(D.ripple, false);
  if (!c) return;
  const [wx, wy] = cursorPos(c, t);
  const [fx, fy] = toFrame(wx, wy);
  const appear = c.hold ? 1 : E.out3(prog(t, c.t0 - 0.15, c.t0 + 0.1));
  const next = CURS[CURS.indexOf(c) + 1];
  const leave = next && next.hold && next.t0 <= c.t1 + 1e-6 ? 1 : 1 - E.io2(prog(t, c.t1 - 0.2, c.t1));
  let press = 0;
  for (const tc of CLICKS) press = Math.max(press, 1 - Math.abs(t - tc) / 0.09);
  const size = 30 * (0.62 + 0.38 * CAM.z);
  D.cursor.style.left = px(fx - 3);
  D.cursor.style.top = px(fy - 2);
  D.cursor.style.width = D.cursor.style.height = px(size);
  D.cursor.style.opacity = Math.min(appear, leave);
  D.cursor.style.transform = `scale(${(1 - 0.16 * clamp(press)).toFixed(3)})`;
  const last = CLICKS.filter((tc) => t >= tc && t < tc + 0.42).pop();
  if (last != null) {
    const k = prog(t, last, last + 0.42);
    const r = 10 + 34 * E.out3(k);
    show(D.ripple, true);
    D.ripple.style.left = px(fx - r);
    D.ripple.style.top = px(fy - r);
    D.ripple.style.width = D.ripple.style.height = px(r * 2);
    D.ripple.style.opacity = (1 - k) * 0.9;
  }
}

function renderCaptions(t) {
  for (const c of CAPS) {
    const a = env(t, c.t0, c.t1, 0.5, 0.28);
    show(c.el, a > 0);
    if (a <= 0) continue;
    const top = V || c.pos === 'top';
    const x = V ? 60 : 96;
    // Bottom-left by default; top-left when the subject sits low on screen.
    if (top) {
      c.el.style.top = px(V ? 250 : 70);
      c.el.style.bottom = 'auto';
    } else {
      c.el.style.top = 'auto';
      c.el.style.bottom = px(FH - (FH - 64));
    }
    c.el.style.left = px(x);
    const kin = prog(t, c.t0, c.t0 + 0.5);
    const out = prog(t, c.t1 - 0.28, c.t1);
    const k1 = E.back(clamp(kin * 1.15));
    c.el.style.opacity = Math.min(E.out2(prog(t, c.t0, c.t0 + 0.12)), 1 - E.io2(out));
    c.el.style.transform = `translateY(${px((1 - k1) * 26 - E.in2(out) * 12)})`;
    c.k1el.style.transform = `scale(${(0.92 + 0.08 * k1).toFixed(4)})`;
    c.k1el.style.transformOrigin = '0 100%';
    const l1 = c.k1el.querySelector('.line > span');
    l1.style.transform = `translateY(${(100 * (1 - E.out3(prog(t, c.t0 + 0.02, c.t0 + 0.32)))).toFixed(2)}%)`;
    if (c.k2el) {
      const k2 = E.out3(prog(t, c.t0 + 0.16, c.t0 + 0.6));
      c.k2el.style.opacity = k2;
      c.k2el.style.transform = `translateY(${px((1 - k2) * 16)})`;
    }
    if (c.tagel) c.tagel.style.opacity = E.out3(prog(t, c.t0, c.t0 + 0.3));
  }
}

// ------------------------------------------------------------------ end card
const WALL_HAND = 56.1; // the window becomes a tile
const WALL_SELF = 5;
const WALL_COLS = 4;
function wallZoom(t) {
  return (V ? 0.92 : 1.15) - (V ? 0.3 : 0.4) * E.io2(prog(t, WIN_OUT, 57.5));
}
function tileRect(i, t) {
  const tw = V ? 520 : 640;
  const th = tw * 0.625;
  const gap = V ? 26 : 34;
  const rows = Math.ceil(16 / WALL_COLS);
  const gw = WALL_COLS * tw + (WALL_COLS - 1) * gap;
  const gh = rows * th + (rows - 1) * gap;
  const z = wallZoom(t);
  const pan = (Math.floor(i / WALL_COLS) % 2 ? -1 : 1) * 50 * E.io2(prog(t, WIN_OUT, 57.5));
  const cx = (i % WALL_COLS) * (tw + gap) - gw / 2 + tw / 2 + pan;
  const cy = Math.floor(i / WALL_COLS) * (th + gap) - gh / 2 + th / 2;
  return [FW / 2 + cx * z - (tw * z) / 2, FH / 2 + cy * z - (th * z) / 2, tw * z, th * z];
}

function renderOutro(t) {
  const wallOn = t >= WIN_OUT && t < 57.95;
  show(D.wall, wallOn);
  if (wallOn) {
    const si = [WALL_SELF % WALL_COLS, Math.floor(WALL_SELF / WALL_COLS)];
    D.tiles.forEach((el, i) => {
      const [x, y, w, h] = tileRect(i, t);
      const d = Math.hypot((i % WALL_COLS) - si[0], Math.floor(i / WALL_COLS) - si[1]);
      const a0 = WIN_OUT + 0.15 + d * 0.09;
      const a = i === WALL_SELF ? (t >= WALL_HAND ? 1 : 0) : E.out3(prog(t, a0, a0 + 0.4));
      const f0 = 57.25 + hash(i + 11) * 0.25;
      const fall = E.in3(prog(t, f0, f0 + 0.45));
      el.style.left = px(x);
      el.style.top = px(y);
      el.style.width = px(w);
      el.style.height = px(h);
      el.style.opacity = (a * (1 - fall)).toFixed(3);
      el.style.transform = `translateY(${px(fall * (220 + 260 * hash(i + 3)) + (1 - a) * 40)}) rotate(${(fall * (hash(i + 5) - 0.5) * 16).toFixed(2)}deg) scale(${(0.94 + 0.06 * a).toFixed(4)})`;
    });
  }
  // Chips and the download line.
  const base = FH / 2 + (V ? 300 : 245) - (V ? 40 : 0);
  const chipsOn = t >= 59.3;
  show(D.chips, chipsOn, 'flex');
  if (chipsOn) {
    D.chips.style.top = px(base);
    D.chipEls.forEach((c, i) => {
      const c0 = CHIP0 + i * 0.22;
      const a = E.back(prog(t, c0, c0 + 0.35));
      const press = 1 - Math.abs(t - (c0 + 0.06)) / 0.08;
      c.style.opacity = clamp(prog(t, c0, c0 + 0.12));
      c.style.transform = `translateY(${px((1 - a) * 24 + clamp(press) * 3)})`;
      c.style.boxShadow = `0 ${(4 - 3 * clamp(press)).toFixed(1)}px 0 var(--ink)`;
    });
  }
  const ctaOn = t >= 60.65;
  show(D.cta, ctaOn, 'flex');
  if (ctaOn) {
    const a = E.out3(prog(t, 60.65, 61.15));
    D.cta.style.top = px(base + (V ? 250 : 118) + (1 - a) * 22);
    D.cta.style.opacity = a;
    const dl = D.cta.querySelector('.dl');
    const press = clamp(1 - Math.abs(t - 61.5) / 0.1);
    dl.style.transform = `translateY(${px(press * 4)})`;
    dl.style.boxShadow = `0 ${(5 - 4 * press).toFixed(1)}px 0 var(--ink)`;
  }
  const f = E.io2(prog(t, 63.1, 64.0));
  show(D.fadeK, f > 0);
  D.fadeK.style.opacity = f;
}

// ------------------------------------------------------------------ entry points
function seek(t, id = 0) {
  renderWindow(t);
  renderDark(t);
  renderLogo(t);
  renderOutro(t);
  const m = document.getElementById('marker');
  m.style.background = `rgb(${id & 255}, ${(id >> 8) & 255}, 0)`;
}
window.seek = seek;

window.boot = async (shots) => {
  SH = shots;
  build();
  setupDom();
  await document.fonts.ready;
  await Promise.all(['900 300px Doto', '700 58px "Geist Variable"', '14px "JetBrains Mono"', '700 14px "JetBrains Mono"'].map((f) => document.fonts.load(f, 'pult o‘ — ✓')));
  LG = measureLogo();
  seek(0);
  return { duration: DURATION, sfx: SFX, size: [FW, FH] };
};
