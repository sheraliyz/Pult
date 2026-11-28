'use strict';

// Original soundtrack + sound effects for the promo, synthesised from scratch
// (no samples, no third-party music). The music follows the scene plan below
// (120 BPM, F major); the effects come from the cues promo.js records while it
// builds its timeline, so every click and pop lands on its frame.
//   soundtrack(cues, duration, out.wav)      (render.js calls this)

const fs = require('fs');

const SR = 48000;
const BEAT = 0.5;

// ---------------------------------------------------------------- helpers

let seed = 0x5b1e7a3;
function rnd() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const noise = () => rnd() * 2 - 1;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (a, b, t) => {
  const x = clamp01((t - a) / (b - a));
  return x * x * (3 - 2 * x);
};
function keys(t, k) {
  if (t <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) {
    if (t <= k[i][0]) {
      const [t0, v0] = k[i - 1];
      const [t1, v1] = k[i];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
  }
  return k[k.length - 1][1];
}
function blep(t, dt) {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1;
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt;
    return t * t + t + t + 1;
  }
  return 0;
}
class SVF {
  constructor() {
    this.ic1 = this.ic2 = this.lp = this.bp = this.hp = 0;
  }
  step(x, fc, q) {
    const g = Math.tan((Math.PI * Math.min(fc, SR * 0.45)) / SR);
    const k = 1 / q;
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const v3 = x - this.ic2;
    const v1 = a1 * this.ic1 + a2 * v3;
    const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2;
    this.bp = v1;
    this.hp = x - k * v1 - v2;
    return v2;
  }
}

// ---------------------------------------------------------------- the score

// Chords: [start, end, pad notes, bass root].
const F = [[53, 57, 60, 64], 41];
const C = [[52, 55, 60, 62], 36];
const Dm = [[53, 57, 62, 64], 38];
const Bb = [[53, 58, 62, 65], 34];
const LOOP = [F, C, Dm, Bb];
const CHORDS = [
  [0, 4.5, [50, 53, 57, 60, 64], 38], // Dm9: a long task is running
  [10.0, 12.0, [53, 57, 60, 64, 67], 41], // Fmaj9: the name
  [12.0, 14.0, ...F],
  [14.0, 15.0, ...C],
  [15.0, 16.25, [55, 58, 62, 65, 69], 43], // Gm9: the link is gone
  [16.25, 18.0, [53, 55, 60, 65], 36], // Csus4: reconnecting
];
for (let k = 0, t = 18.0; t < 57.6 - 1e-6; k++, t += 2) CHORDS.push([t, Math.min(t + 2, 57.62), ...LOOP[k % 4]]);
CHORDS.push([57.62, 66, [53, 57, 60, 64, 67, 72], 41]); // Fmaj9: home
const chordAt = (t) => CHORDS.find(([a, b]) => t >= a - 1e-6 && t < b - 1e-6) || CHORDS[CHORDS.length - 1];

// Where the drums play: [from, to, style].
const GROOVE = [
  [12.0, 15.0, 'full'],
  [18.0, 28.0, 'full'],
  [28.0, 36.0, 'drive'],
  [36.0, 45.0, 'peak'],
  [45.0, 50.0, 'full'],
  [50.0, 52.0, 'half'],
  [52.0, 55.5, 'drive'],
];

// ---------------------------------------------------------------- engine

function soundtrack(cues, duration, file) {
  const DUR = duration + 2;
  const N = Math.ceil(SR * DUR);
  // Music and effects on separate buses: the music goes through a filter that
  // closes while the link is down.
  const mL = new Float32Array(N);
  const mR = new Float32Array(N);
  const fL = new Float32Array(N);
  const fR = new Float32Array(N);
  const sendL = new Float32Array(N);
  const sendR = new Float32Array(N);
  const duck = new Float32Array(N).fill(1);
  const stats = {};
  let group = '';
  let bus = 'm';

  function put(i, v, pan = 0, send = 0) {
    if (i < 0 || i >= N) return;
    const a = ((pan + 1) * Math.PI) / 4;
    const l = v * Math.cos(a);
    const r = v * Math.sin(a);
    if (bus === 'm') {
      mL[i] += l;
      mR[i] += r;
    } else {
      fL[i] += l;
      fR[i] += r;
    }
    if (send) {
      sendL[i] += l * send;
      sendR[i] += r * send;
    }
    (stats[group] ||= new Float32Array(N))[i] += v;
  }

  // ------------------------------------------------ instruments
  const PAD_CUT = [[0, 420], [4.4, 900], [4.5, 300], [10.0, 600], [11.9, 2600], [12.0, 2200], [15.0, 1400], [17.5, 2600], [36.0, 3200], [45.0, 2400], [55.4, 2000], [57.62, 3600], [64, 1200]];
  const PAD_LVL = [[0, 0], [1.0, 0.7], [4.45, 0.9], [4.5, 0], [10.0, 0], [10.3, 0.85], [12.0, 0.7], [15.0, 0.9], [17.5, 0.75], [36.0, 0.65], [45.0, 0.75], [57.62, 1.1], [64, 0.9]];

  function pad(notes, t0, t1) {
    const att = 0.35;
    const rel = 1.2;
    const i0 = Math.floor(t0 * SR);
    const i1 = Math.min(N, Math.floor((t1 + rel) * SR));
    notes.forEach((m, n) => {
      const f = mtof(m);
      const fr = [f * Math.pow(2, -8 / 1200), f, f * Math.pow(2, 8 / 1200)];
      const ph = fr.map(() => rnd());
      const flt = new SVF();
      const pan = ((n / Math.max(1, notes.length - 1)) * 2 - 1) * 0.55;
      for (let i = i0; i < i1; i++) {
        const t = i / SR;
        let s = 0;
        for (let v = 0; v < 3; v++) {
          const dt = fr[v] / SR;
          ph[v] += dt;
          if (ph[v] >= 1) ph[v] -= 1;
          s += 2 * ph[v] - 1 - blep(ph[v], dt);
        }
        let e = Math.min(1, (t - t0) / att) * (t > t1 ? Math.max(0, 1 - (t - t1) / rel) : 1);
        e = e * e * (3 - 2 * e);
        const y = flt.step(s, keys(t, PAD_CUT), 0.75);
        put(i, y * e * 0.026 * keys(t, PAD_LVL) * duck[i], pan, 0.5);
      }
    });
  }

  function bass(m, t0, len, vel, bright = 900) {
    const f = mtof(m);
    const flt = new SVF();
    let ph = 0;
    const i0 = Math.floor(t0 * SR);
    const n = Math.floor((len + 0.06) * SR);
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      const body = Math.exp(-Math.min(t, len) * 3) * 0.55 + 0.45;
      const gate = t < len ? 1 : Math.max(0, 1 - (t - len) / 0.06);
      const a = Math.min(1, t / 0.004) * body * gate;
      ph += f / SR;
      const s = Math.sin(2 * Math.PI * ph) + 0.4 * Math.sin(4 * Math.PI * ph) + 0.15 * Math.sin(6 * Math.PI * ph);
      put(i0 + k, flt.step(Math.tanh(s * 1.5), bright, 0.7) * a * vel * 0.15 * (0.55 + 0.45 * duck[i0 + k] || 1), 0, 0.03);
    }
  }

  function kick(t0, vel = 1) {
    const i0 = Math.floor(t0 * SR);
    let ph = 0;
    for (let k = 0; k < 0.7 * SR; k++) {
      const t = k / SR;
      ph += (46 + 110 * Math.exp(-t * 30)) / SR;
      const a = Math.exp(-t * 6.5) * Math.min(1, t / 0.0015);
      const click = t < 0.003 ? noise() * 0.25 * (1 - t / 0.003) : 0;
      put(i0 + k, (Math.tanh(Math.sin(2 * Math.PI * ph) * 1.6) * a + click) * 0.34 * vel);
    }
    for (let k = 0; k < 0.42 * SR; k++) {
      const i = i0 + k;
      if (i < N) duck[i] = Math.min(duck[i], 1 - 0.5 * vel * Math.exp((-k / SR) * 8));
    }
  }

  function clap(t0, vel = 1) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    for (let k = 0; k < 0.25 * SR; k++) {
      const t = k / SR;
      // Three quick bursts, then the tail.
      const bursts = t < 0.03 ? (Math.floor(t / 0.01) % 2 === 0 ? 1 : 0.3) : 1;
      f.step(noise(), 1500, 1.4);
      put(i0 + k, f.bp * Math.exp(-Math.max(0, t - 0.02) * 22) * bursts * 0.17 * vel, 0.05, 0.3);
    }
  }

  function hat(t0, vel = 1, pan = 0.25, open = false) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    const len = open ? 0.22 : 0.06;
    for (let k = 0; k < len * SR; k++) {
      f.step(noise(), 8000, 0.7);
      put(i0 + k, f.hp * Math.exp((-k / SR) * (open ? 16 : 75)) * 0.05 * vel, pan, 0.1);
    }
  }

  function rim(t0, vel = 1) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    for (let k = 0; k < 0.1 * SR; k++) {
      const t = k / SR;
      f.step(noise(), 2100, 2);
      const s = f.bp * Math.exp(-t * 45) + 0.5 * Math.sin(2 * Math.PI * 860 * t) * Math.exp(-t * 60);
      put(i0 + k, s * 0.07 * vel, -0.25, 0.2);
    }
  }

  function pluck(m, t0, vel, pan, len = 0.9) {
    const f = mtof(m);
    const flt = new SVF();
    const i0 = Math.floor(t0 * SR);
    let ph = rnd();
    const dt = f / SR;
    for (let k = 0; k < len * SR; k++) {
      const t = k / SR;
      ph += dt;
      if (ph >= 1) ph -= 1;
      const s = 2 * ph - 1 - blep(ph, dt);
      const y = flt.step(s, 280 + 4200 * Math.exp(-t * 18), 0.9);
      put(i0 + k, y * Math.exp(-t * 6) * Math.min(1, t / 0.002) * 0.12 * vel, pan, 0.42);
    }
  }

  function bell(m, t0, gain, decay = 2.4, pan = 0) {
    const f = mtof(m);
    const parts = [[1, 1, 1], [2, 0.42, 0.6], [2.76, 0.2, 0.45], [5.4, 0.07, 0.25], [8.93, 0.035, 0.15]];
    const i0 = Math.floor(t0 * SR);
    for (let k = 0; k < Math.min(decay * 6, 12) * SR; k++) {
      const t = k / SR;
      let s = 0;
      for (const [r, a, d] of parts) if (f * r < SR * 0.45) s += a * Math.sin(2 * Math.PI * f * r * t) * Math.exp(-t / (decay * d));
      put(i0 + k, s * Math.min(1, t / 0.002) * gain, pan, 0.55);
    }
  }

  function impact(t0, gain = 1, low = 38) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    let ph = 0;
    for (let k = 0; k < 3.0 * SR; k++) {
      const t = k / SR;
      ph += (low + 30 * Math.exp(-t * 6)) / SR;
      const thump = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 2.4) * Math.min(1, t / 0.003);
      const air = f.step(noise(), 1100, 0.7) * Math.exp(-t * 14);
      put(i0 + k, (thump + 0.45 * air) * 0.32 * gain, 0, 0.3);
    }
  }

  function whoosh(t0, dur, gain = 1, up = true) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    const n = Math.floor(dur * SR);
    for (let k = 0; k < n; k++) {
      const x = k / n;
      f.step(noise(), (up ? 300 * Math.pow(14, x) : 4000 * Math.pow(1 / 14, x)), 1.2);
      put(i0 + k, f.bp * Math.pow(Math.sin(Math.PI * x), 2) * 0.2 * gain, -0.7 + 1.4 * x, 0.35);
    }
  }

  // Rises to t1 and stops dead on it.
  function riser(t0, t1, gain = 1) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    const n = Math.floor((t1 - t0) * SR);
    let ph = 0;
    for (let k = 0; k < n; k++) {
      const x = k / n;
      f.step(noise(), 400 * Math.pow(18, x), 2);
      ph += (180 * Math.pow(4, x)) / SR;
      const tail = Math.min(1, (n - k) / (0.012 * SR));
      const s = f.bp * Math.pow(x, 2.2) + 0.22 * Math.sin(2 * Math.PI * ph) * Math.pow(x, 3);
      put(i0 + k, s * 0.15 * gain * tail, 0, 0.4);
    }
  }

  // Reverse-cymbal swell that ends at t0 + dur.
  function swell(t0, dur, gain = 1) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    const n = Math.floor(dur * SR);
    for (let k = 0; k < n; k++) {
      const x = k / n;
      f.step(noise(), 2000 + 7000 * x, 0.8);
      put(i0 + k, (f.hp * 0.7 + f.bp * 0.3) * Math.pow(x, 3) * 0.22 * gain * Math.min(1, (n - k) / (0.01 * SR)), 0, 0.5);
    }
  }

  function glitch(t0, len = 0.5, gain = 1) {
    const i0 = Math.floor(t0 * SR);
    let ph = 0;
    let f = 1200;
    let held = 0;
    for (let k = 0; k < len * SR; k++) {
      const t = k / SR;
      if (k % Math.floor(0.028 * SR) === 0) f = 80 + 1100 * Math.pow(1 - t / len, 2) * (0.6 + 0.4 * rnd());
      ph += f / SR;
      const s = (ph % 1 < 0.5 ? 0.6 : -0.6) + noise() * 0.25;
      if (k % 6 === 0) held = Math.round(s * 4) / 4;
      const block = Math.floor(t / 0.04);
      const gate = block % 3 !== 2 ? 1 : 0.15;
      const tail = Math.min(1, (len - t) / 0.03);
      put(i0 + k, held * Math.exp(-t * 3.5) * gate * tail * 0.12 * gain, block % 2 ? 0.35 : -0.35, 0.2);
    }
  }

  // A machine powering down: a falling tone with a thud.
  function powerDown(t0, gain = 1) {
    const i0 = Math.floor(t0 * SR);
    let ph = 0;
    for (let k = 0; k < 0.9 * SR; k++) {
      const t = k / SR;
      ph += (220 * Math.pow(0.12, t / 0.9)) / SR;
      const s = Math.sin(2 * Math.PI * ph) + 0.3 * Math.sin(4 * Math.PI * ph);
      put(i0 + k, s * Math.exp(-t * 3) * Math.min(1, t / 0.005) * 0.1 * gain, 0, 0.2);
    }
  }

  function errTone(t0) {
    const flt = new SVF();
    [64, 60].forEach((m, j) => {
      const f = mtof(m);
      const s0 = t0 + j * 0.14;
      const i0 = Math.floor(s0 * SR);
      for (let k = 0; k < 0.6 * SR; k++) {
        const t = k / SR;
        const ph = (f * t) % 1;
        const tri = 1 - 4 * Math.abs(ph - 0.5);
        const a = Math.min(1, t / 0.005) * Math.exp(-t * 9);
        put(i0 + k, flt.step(tri, 1400, 0.7) * a * 0.1, 0, 0.2);
      }
    });
  }

  function click(t0, gain = 1, pitch = 2400, pan = 0) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    for (let k = 0; k < 0.03 * SR; k++) {
      const t = k / SR;
      f.step(noise(), 5000, 0.7);
      const s = Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t * 160) + 0.3 * f.hp * Math.exp(-t * 400);
      put(i0 + k, s * 0.09 * gain, pan, 0.12);
    }
  }

  // A mechanical key: a bright tick and a low "thock" of the keycap.
  function keycap(t0, gain = 1, tone = 1) {
    const f = new SVF();
    const i0 = Math.floor(t0 * SR);
    const p = 170 * tone;
    for (let k = 0; k < 0.07 * SR; k++) {
      const t = k / SR;
      f.step(noise(), 3800 * tone, 1.1);
      const s = f.bp * Math.exp(-t * 260) * 0.9 + Math.sin(2 * Math.PI * p * t) * Math.exp(-t * 70) * 0.8;
      put(i0 + k, s * 0.1 * gain, 0.1 * (tone - 1), 0.1);
    }
  }

  function pop(m, t0, gain = 1, pan = 0) {
    const f = mtof(m);
    const i0 = Math.floor(t0 * SR);
    let ph = 0;
    for (let k = 0; k < 0.3 * SR; k++) {
      const t = k / SR;
      ph += (f * (1 + 0.8 * Math.exp(-t * 50))) / SR;
      put(i0 + k, Math.sin(2 * Math.PI * ph) * Math.exp(-t * 18) * Math.min(1, t / 0.0015) * 0.11 * gain, pan, 0.3);
    }
  }

  function beep(f, t0, len, gain = 1) {
    const i0 = Math.floor(t0 * SR);
    for (let k = 0; k < (len + 0.05) * SR; k++) {
      const t = k / SR;
      const a = Math.min(1, t / 0.004) * (t < len ? 1 : Math.max(0, 1 - (t - len) / 0.05));
      put(i0 + k, (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t)) * a * 0.06 * gain, 0, 0.25);
    }
  }

  function sub(t0, gain = 1) {
    const i0 = Math.floor(t0 * SR);
    let ph = 0;
    for (let k = 0; k < 0.9 * SR; k++) {
      const t = k / SR;
      ph += (52 + 40 * Math.exp(-t * 20)) / SR;
      put(i0 + k, Math.sin(2 * Math.PI * ph) * Math.exp(-t * 4) * Math.min(1, t / 0.003) * 0.3 * gain, 0, 0.05);
    }
  }

  function drone(t0, t1) {
    const i0 = Math.floor(t0 * SR);
    const i1 = Math.floor(t1 * SR);
    const flt = new SVF();
    const ph = [0, 0, 0];
    const fr = [mtof(26), mtof(33) * 1.002, mtof(38) * 0.998];
    for (let i = i0; i < i1; i++) {
      const t = i / SR;
      let s = 0;
      fr.forEach((f, j) => {
        ph[j] += f / SR;
        s += Math.sin(2 * Math.PI * ph[j]) * [0.45, 0.6, 0.5][j];
      });
      s += 0.25 * flt.step(noise(), 180, 0.8);
      const e = smooth(t0, t0 + 0.4, t) * (1 - smooth(t1 - 0.6, t1, t));
      put(i, s * e * 0.055, 0, 0.3);
    }
  }

  // ------------------------------------------------ compose the music
  bus = 'm';
  group = 'drums';
  // The task runs: a soft heartbeat and ticking.
  for (let t = 1.0; t < 4.45; t += 0.5) kick(t, 0.32 + 0.12 * smooth(1, 4.4, t));
  for (let t = 0.25; t < 4.45; t += 0.25) hat(t, 0.28 + 0.3 * smooth(0, 4.4, t), 0.3);
  for (const [a, b, style] of GROOVE) {
    for (let k = 0; ; k++) {
      const t = a + k * BEAT;
      if (t > b - 1e-6) break;
      const beat = Math.round((t / BEAT) % 4);
      if (style !== 'half' || beat === 0) kick(t, beat === 0 ? 1 : 0.85);
      if (beat === 1 || beat === 3) clap(t, style === 'half' ? 0.6 : 1);
      hat(t + 0.25, style === 'peak' ? 1 : 0.8, 0.3, style !== 'half' && beat === 3);
      if (style === 'drive' || style === 'peak') {
        hat(t, 0.45, -0.3);
        hat(t + 0.125, 0.3, 0.35);
        hat(t + 0.375, 0.35, -0.35);
      }
      if (style === 'peak' && (beat === 2 || k % 8 === 7)) rim(t + 0.375, 0.8);
    }
  }
  // While reconnecting: just a ticking hat.
  for (let t = 15.25; t < 17.5; t += 0.25) hat(t, 0.35 + 0.4 * smooth(15.25, 17.4, t), 0.2);
  // End card: a light pulse under the chips and the link.
  for (let t = 59.0; t < 62.9; t += 0.5) hat(t + 0.25, 0.45, 0.3);

  group = 'bass';
  for (let t = 0.0; t < 4.45; t += 1.0) bass(38, t, 0.9, 0.55, 500);
  for (const [a, b, style] of GROOVE) {
    for (let t = a; t < b - 1e-6; t += 0.5) {
      const r = chordAt(t)[3];
      if (style === 'half') {
        if (Math.round((t / BEAT) % 4) === 0) bass(r, t, 1.6, 0.9);
        continue;
      }
      bass(r, t, 0.2, 1);
      bass(r + (style === 'peak' && Math.round(t / 0.5) % 4 === 3 ? 12 : 0), t + 0.25, 0.16, 0.6);
    }
  }
  bass(43, 15.0, 1.2, 0.7, 500);
  bass(36, 16.25, 1.2, 0.7, 500);
  bass(41, 10.0, 1.9, 0.6, 600);
  bass(29, 57.62, 4.5, 0.9, 700);

  group = 'pads';
  for (const [a, b, notes] of CHORDS) pad(notes, a, b);

  group = 'plucks';
  const seq = [0, 2, 1, 3, 2, 1, 3, 2];
  const arp = (a, b, step, vel, oct = 12) => {
    for (let k = 0, t = a; t < b - 1e-6; k++, t += step) {
      const notes = chordAt(t)[2];
      pluck(notes[seq[k % 8] % notes.length] + oct, t, (k % 2 ? 0.6 : 1) * vel, k % 2 ? 0.35 : -0.35);
    }
  };
  arp(12.0, 15.0, 0.25, 0.8);
  arp(18.0, 36.0, 0.25, 0.85);
  arp(36.0, 45.0, 0.25, 1, 24);
  arp(45.0, 55.5, 0.25, 0.85);
  arp(58.6, 63.0, 0.25, 0.6);

  // Hook: a short bell phrase at the three big moments.
  group = 'bells';
  const hook = (t0, g = 1) => [[0, 77], [0.25, 81], [0.5, 84], [1.0, 88], [1.5, 86]].forEach(([d, m], i) => bell(m, t0 + d, 0.05 * g, 1.6, (i - 2) * 0.2));
  hook(10.0, 1);
  hook(18.0, 0.8);
  hook(57.62, 1.1);

  // ------------------------------------------------ effects from the cues
  bus = 'f';
  group = 'sfx';
  const PENTA = [65, 67, 69, 72, 74, 77, 79, 81, 84, 86, 89, 91, 93, 96, 98, 101, 103, 105];
  for (const c of cues) {
    const t = c.t;
    const v = c.v ?? 1;
    switch (c.type) {
      case 'key': keycap(t, 0.55 * v, 0.9 + 0.25 * (((t * 1000) | 0) % 7) / 7); break;
      case 'enter': keycap(t, 1.0 * v, 0.75); keycap(t + 0.012, 0.5 * v, 1.2); break;
      case 'tick': click(t, 0.45 * v, 3200); break;
      case 'glitch': glitch(t, 0.5, 1.2); powerDown(t + 0.05, 1); break;
      case 'err': errTone(t); break;
      case 'thud': impact(t, 0.55 * v, 34); break;
      case 'blip': pop(93, t, 0.9 * v); sub(t, 0.8 * v); break;
      case 'swell': swell(t, c.d || 0.6, 1); break;
      case 'print': pluck(PENTA[c.i % PENTA.length], t, 0.55 * v, -0.5 + (c.i / 18), 0.35); click(t, 0.25 * v, 4200); break;
      case 'chime': [77, 81, 84, 91].forEach((m, i) => bell(m + (c.hi ? 12 : 0), t + i * 0.035, 0.06, 2.2, (i - 1.5) * 0.25)); break;
      case 'air': whoosh(t, 0.7, 0.35); break;
      case 'whoosh': whoosh(t, c.d || 0.7, 0.8); break;
      case 'drop': glitch(t, 0.35, 0.7); powerDown(t, 0.7); break;
      case 'count': beep([880, 1047, 1175][c.i] || 880, t, 0.09, 0.9); break;
      case 'connect': impact(t, 0.55); riser(t - 0.9, t, 0.6); break;
      case 'cap': keycap(t, 0.55 * v, 0.6); break;
      case 'click': click(t, 1.0, 2600, 0.1); click(t + 0.075, 0.5, 3300, 0.1); break;
      case 'whip': whoosh(t, c.d || 0.35, 0.9); break;
      case 'pop': pop(c.m || 79, t, 0.9); break;
      case 'notify': bell(84, t, 0.05, 1.0, 0.2); bell(89, t + 0.1, 0.05, 1.2, 0.3); break;
      case 'swish': whoosh(t, c.d || 0.25, 0.45, false); break;
      case 'grab': keycap(t, 0.5, 0.7); break;
      case 'drop-file': sub(t, 0.35); pop(72, t, 0.6); break;
      case 'done': [81, 84, 89].forEach((m, i) => bell(m, t + i * 0.06, 0.045, 1.2, (i - 1) * 0.3)); break;
      case 'impact': impact(t, 1.1); break;
      case 'fall': whoosh(t, 0.3, 0.12, false); break;
      case 'keydown': keycap(t, 0.8, 0.8 + c.i * 0.08); pop(77 + [0, 4, 7, 12][c.i], t + 0.01, 0.35); break;
      default: break;
    }
  }
  // Build-ups into the drops.
  riser(10.8, 12.0, 0.9);
  riser(16.4, 17.5, 0.7);
  riser(56.2, 57.62, 0.9);
  drone(4.5, 7.95);

  // ------------------------------------------------ mix
  // Freeverb on the send bus.
  const scale = SR / 44100;
  const revL = new Float32Array(N);
  const revR = new Float32Array(N);
  for (const [out, spread] of [[revL, 0], [revR, 23]]) {
    const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((d) => ({ b: new Float32Array(Math.round((d + spread) * scale)), i: 0, z: 0 }));
    const aps = [556, 441, 341, 225].map((d) => ({ b: new Float32Array(Math.round((d + spread) * scale)), i: 0 }));
    for (let n = 0; n < N; n++) {
      const x = (sendL[n] + sendR[n]) * 0.015;
      let y = 0;
      for (const c of combs) {
        const o = c.b[c.i];
        c.z = o * 0.7 + c.z * 0.3;
        c.b[c.i] = x + c.z * 0.84;
        if (++c.i >= c.b.length) c.i = 0;
        y += o;
      }
      for (const a of aps) {
        const o = a.b[a.i];
        a.b[a.i] = y + o * 0.5;
        if (++a.i >= a.b.length) a.i = 0;
        y = o - y;
      }
      out[n] = y * 3;
    }
  }
  // The music closes up while the link is down and in the dark act.
  const CUT = [[0, 20000], [4.45, 20000], [4.6, 900], [8.2, 900], [9.0, 20000], [14.95, 20000], [15.15, 700], [17.2, 1400], [17.5, 20000], [64, 20000]];
  const lpL = new SVF();
  const lpR = new SVF();
  const L = new Float32Array(N);
  const R = new Float32Array(N);
  let peak = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const fc = keys(t, CUT);
    let ml = mL[i] + revL[i] * 0.28;
    let mr = mR[i] + revR[i] * 0.28;
    if (fc < 19000) {
      ml = lpL.step(ml, fc, 0.9);
      mr = lpR.step(mr, fc, 0.9);
    } else {
      lpL.step(ml, fc, 0.9);
      lpR.step(mr, fc, 0.9);
    }
    // Silence in the gap before the dot.
    const gap = 1 - smooth(7.4, 7.95, t) * (1 - smooth(7.99, 8.0, t));
    const g = Math.min(1, t / 0.01) * (1 - smooth(duration - 1.0, duration, t));
    L[i] = (ml * gap + fL[i]) * g;
    R[i] = (mr * gap + fR[i]) * g;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  // Gentle bus saturation, then normalise to -1 dBFS (loudness is set by ffmpeg).
  const pre = 0.9 / peak;
  let p2 = 0;
  for (let i = 0; i < N; i++) {
    L[i] = Math.tanh(L[i] * pre * 1.3) / 1.3;
    R[i] = Math.tanh(R[i] * pre * 1.3) / 1.3;
    p2 = Math.max(p2, Math.abs(L[i]), Math.abs(R[i]));
  }
  const k = 0.891 / p2;
  const out = Math.ceil(duration * SR);
  const data = Buffer.alloc(out * 4);
  for (let i = 0; i < out; i++) {
    const d = (rnd() - rnd()) / 32768;
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((L[i] * k + d) * 32767))), i * 4);
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((R[i] * k + d) * 32767))), i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));

  const db = (x) => (20 * Math.log10(x)).toFixed(1);
  for (const [name, buf] of Object.entries(stats)) {
    let sq = 0;
    let n = 0;
    let pk = 0;
    const W = SR / 20;
    for (let w = 0; w + W <= N; w += W) {
      let s = 0;
      for (let i = w; i < w + W; i++) {
        s += buf[i] * buf[i];
        pk = Math.max(pk, Math.abs(buf[i]));
      }
      if (s / W > 1e-7) {
        sq += s;
        n += W;
      }
    }
    console.log(`${name.padEnd(7)} rms ${db(Math.sqrt(sq / Math.max(1, n)) * pre)} dB  peak ${db(pk * pre)} dB  (${(n / SR).toFixed(1)} s)`);
  }
}

module.exports = { soundtrack };
