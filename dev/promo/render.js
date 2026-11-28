'use strict';

// Renders dev/promo/promo.html frame by frame (deterministic) and adds the
// soundtrack from sound.js.
//   electron dev/promo/render.js [--vertical] [--out dir] [--fps 60]
//   electron dev/promo/render.js --stills 3,12.5 [--vertical]   PNG stills only
//   electron dev/promo/render.js --from 20 --to 30               part of it (draft)
// Needs dev/promo/shots/{light,dark} from dev/promo/capture.sh.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(name) ? args[args.indexOf(name) + 1] : def);
const vertical = args.includes('--vertical');
const FPS = Number(opt('--fps', 60));
const OUT = path.resolve(opt('--out', path.join(ROOT, 'docs', 'promo')));
const SHOTS = path.join(__dirname, 'shots');
const stills = opt('--stills', null);
const from = Number(opt('--from', 0));
const to = opt('--to', null);
const [W, H] = vertical ? [1080, 1920] : [1920, 1080];

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();

function ffmpegSync(list) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...list], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + list.join(' '));
}

// Small copies of every capture for the end-card wall (16 tiles of 3840 px would be slow).
function smallCopies() {
  for (const theme of ['light', 'dark']) {
    const dir = path.join(SHOTS, theme);
    fs.mkdirSync(path.join(dir, 'small'), { recursive: true });
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.png'))) {
      const out = path.join(dir, 'small', f);
      if (!fs.existsSync(out)) ffmpegSync(['-i', path.join(dir, f), '-vf', 'scale=1280:-1:flags=lanczos', out]);
    }
  }
}

function loadDumps(theme) {
  const dir = path.join(SHOTS, theme);
  const out = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) out[f.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  return out;
}

// Two-pass EBU R128 normalisation to -14 LUFS / -1 dBTP (what video sites aim for).
function loudnorm(wav) {
  const target = 'I=-14:TP=-1.0:LRA=11';
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', wav, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' });
  const j = r.stderr.slice(r.stderr.lastIndexOf('{'), r.stderr.lastIndexOf('}') + 1);
  const m = JSON.parse(j);
  const tmp = wav.replace(/\.wav$/, '.norm.wav');
  ffmpegSync(['-i', wav, '-af', `loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`, '-ar', '48000', '-c:a', 'pcm_s16le', tmp]);
  fs.renameSync(tmp, wav);
  console.log('loudness', m.input_i, 'LUFS ->', -14);
}

async function main() {
  smallCopies();
  const win = new BrowserWindow({
    width: W,
    height: H + 4,
    show: false,
    useContentSize: true,
    frame: false,
    enableLargerThanScreen: true,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  });
  win.setContentSize(W, H + 4);
  win.webContents.setFrameRate(60);
  win.webContents.on('console-message', (e) => console.log('[page]', e.message));
  await win.loadFile(path.join(__dirname, 'promo.html'), { query: { ...(vertical ? { v: '1' } : {}), shots: 'shots/light' } });
  const info = await win.webContents.executeJavaScript(`boot(${JSON.stringify(loadDumps('light'))})`);
  console.log('ready', info.duration, 's,', info.sfx.length, 'sound cues');

  // Offscreen capture can hand back the previous frame, so each frame carries a
  // colour-coded id in a 4 px strip below the picture; retry until it matches.
  let seq = 0;
  const grab = async (t) => {
    const id = (++seq) & 0xffff;
    await win.webContents.executeJavaScript(`seek(${t}, ${id}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    for (let attempt = 0; attempt < 60; attempt++) {
      const img = await win.webContents.capturePage();
      const s = img.getSize();
      if (s.width !== W || s.height !== H + 4) throw new Error(`capture is ${s.width}x${s.height}, expected ${W}x${H + 4}`);
      const p = img.crop({ x: 6, y: H + 1, width: 1, height: 1 }).toBitmap(); // BGRA
      if (p[2] === (id & 255) && p[1] === ((id >> 8) & 255)) return img.crop({ x: 0, y: 0, width: W, height: H });
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`frame at t=${t} never painted`);
  };

  fs.mkdirSync(OUT, { recursive: true });
  const tag = vertical ? 'pult-promo-vertical' : 'pult-promo';
  if (args.includes('--cues')) {
    fs.writeFileSync(path.join(OUT, 'cues.json'), JSON.stringify(info));
    console.log('cues', path.join(OUT, 'cues.json'));
    return;
  }

  if (stills) {
    for (const t of stills.split(',').map(Number)) {
      const file = path.join(OUT, `${tag}-${t.toFixed(2)}.png`);
      fs.writeFileSync(file, (await grab(t)).toPNG());
      console.log('still', file);
    }
    return;
  }

  const end = to != null ? Number(to) : info.duration;
  const total = Math.round((end - from) * FPS);
  const silent = path.join(OUT, `${tag}.video.mp4`);
  const enc = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-tune', 'animation', '-profile:v', 'high',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-r', String(FPS), '-movflags', '+faststart', silent,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((res, rej) => enc.on('close', (c) => (c === 0 ? res() : rej(new Error('encoder failed')))));
  const write = (buf) => new Promise((res) => (enc.stdin.write(buf) ? res() : enc.stdin.once('drain', res)));
  const t0 = Date.now();
  for (let i = 0; i < total; i++) {
    const frame = await grab(from + i / FPS);
    await write(frame.toBitmap());
    if (i % 300 === 0) console.log(`frame ${i}/${total}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  enc.stdin.end();
  await done;
  console.log('video', silent, `${((Date.now() - t0) / 1000).toFixed(0)} s`);

  // Soundtrack, cut to the same range, muxed in.
  const { soundtrack } = require('./sound');
  const wav = path.join(require('os').tmpdir(), `${tag}-${process.pid}.wav`);
  soundtrack(info.sfx, info.duration, wav);
  loudnorm(wav);
  const mp4 = path.join(OUT, `${tag}${from || to != null ? `-${from}-${end}` : ''}.mp4`);
  ffmpegSync([
    '-i', silent, '-ss', String(from), '-t', String(end - from), '-i', wav,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000',
    '-shortest', '-movflags', '+faststart', mp4,
  ]);
  fs.rmSync(silent);
  fs.rmSync(wav, { force: true });
  console.log('done', mp4);
}

app.whenReady()
  .then(main)
  .then(() => app.exit(0))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
