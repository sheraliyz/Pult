'use strict';

// Dev harness: launches the real app with a throwaway profile, drives it with
// a scripted scenario and saves screenshots.
//   electron dev/shot.js <scenario> <outDir>

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const scenario = process.argv[2] || 'home';
const outDir = path.resolve(process.argv[3] || 'shots');
const profile = path.join(outDir, `profile-${scenario}`);
const theme = process.env.SHOT_THEME || 'dark';
// SHOT_SCALE=3 captures at 3x (sharp enough to zoom into in the promo video).
if (process.env.SHOT_SCALE) app.commandLine.appendSwitch('force-device-scale-factor', process.env.SHOT_SCALE);
const promo = scenario.startsWith('promo');

fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);

const b64 = (s) => 'b64:' + Buffer.from(s).toString('base64');
const now = Date.now();
const servers = [
  { id: 'demo', name: 'acme-prod', host: '127.0.0.1', port: 2222, username: 'demo', auth: 'password', password: b64('demo'), persist: true, createdAt: now, lastUsed: now - 2 * 3600e3 },
  { id: 's2', name: 'db-01', host: 'db.acme.uz', port: 22, username: 'postgres', auth: 'key', keyPath: '', persist: true, createdAt: now, lastUsed: now - 26 * 3600e3 },
  { id: 's3', name: 'staging', host: '10.0.8.21', port: 2200, username: 'deploy', auth: 'agent', persist: true, createdAt: now, lastUsed: now - 5 * 86400e3 },
  { id: 's4', name: 'vpn-gateway', host: 'vpn.acme.uz', port: 22, username: 'root', auth: 'password', persist: false, createdAt: now, lastUsed: 0 },
];
// The promo connects with a key (mock: MOCK_KEYS=1), so the SSH fixes in Xavfsizlik are enabled.
if (promo && process.env.SHOT_KEY) Object.assign(servers[0], { auth: 'key', keyPath: process.env.SHOT_KEY, password: undefined });
if (scenario === 'prompt') {
  servers.push({ id: 's6', name: 'acme-prod (parolsiz)', host: '127.0.0.1', port: 2222, username: 'demo', auth: 'password', persist: true, createdAt: now, lastUsed: 0 });
}
if (scenario === 'failed') {
  servers.push({ id: 's5', name: 'backup-nas', host: '127.0.0.1', port: 2299, username: 'admin', auth: 'password', password: b64('x'), persist: true, createdAt: now, lastUsed: 0 });
}
if (scenario !== 'empty') fs.writeFileSync(path.join(profile, 'servers.json'), JSON.stringify(servers));
const downloads = path.join(outDir, 'downloads');
fs.mkdirSync(downloads, { recursive: true });
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ theme, downloadDir: downloads }));
// SHOT_SIZE=1600x1000 for larger captures (default 1280x800).
const [winW, winH] = (process.env.SHOT_SIZE || '1280x800').split('x').map(Number);
fs.writeFileSync(path.join(profile, 'window.json'), JSON.stringify({ width: winW, height: winH, x: 40, y: 40 }));
// Trust the mock server's key without a prompt (it changes every run).
const trustAll = scenario !== 'hostkey';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- promo helpers -------------------------------------------------------
// Shows a public-looking address instead of the mock's 127.0.0.1:2222 in every text node.
const STAGE = `(() => {
  if (window.__promoStaged) return 0;
  window.__promoStaged = 1;
  const A = '127.0.0.1:2222', B = '203.0.113.10';
  const fix = (n) => {
    if (n.nodeType === 3) { if (n.data.includes(A)) n.data = n.data.replaceAll(A, B); return; }
    if (n.nodeType !== 1) return;
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    for (let t; (t = w.nextNode()); ) if (t.data.includes(A)) t.data = t.data.replaceAll(A, B);
  };
  fix(document.body);
  document.head.append(Object.assign(document.createElement('style'), { textContent: '.tooltip { display: none !important; }' }));
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'characterData') fix(m.target); m.addedNodes.forEach(fix); } })
    .observe(document.body, { subtree: true, childList: true, characterData: true });
  return 0;
})()`;
// Where things are on screen (CSS px), saved next to each promo shot: the video
// puts its live terminal, cursor and highlights exactly on top of the picture.
const RECTS = `(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10); };
  const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const txt = (e) => (e.innerText || e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
  const out = { win: [innerWidth, innerHeight], dpr: devicePixelRatio, el: {} };
  const one = { pane: '.pane-term', head: '.term-head', screen: '.term-screen', stack: '.term-stack', xterm: '.xterm-screen',
    banner: '.s-banner', card: '.cl-wait', cardPre: '.cl-wait-pre', rail: '#rail', statusbar: '#statusbar', main: '#main',
    xf: '.xf-panel', modal: '.modal', sy: '.sy-pane', syTabs: '.sy-tabs', syBody: '.sy-body', topbar: '.topbar',
    name: '.s-name', status: '.s-status', tabs: '.shell-tabs', toast: '.toast', jc: '.jc', editor: '.editor' };
  for (const [k, sel] of Object.entries(one)) { const e = vis(sel)[0]; if (e) out.el[k] = r(e); }
  out.keys = vis('button, .key, .btn, .tab, .sb-stat, .sb-agent, .sb-tun, .sb-xfer').map((e) => ({ t: txt(e), r: r(e), c: String(e.className) }));
  out.tabs = vis('.shell-tabs > *').map((e) => ({ t: txt(e), r: r(e), c: String(e.className) }));
  out.cards = vis('.sec-card, .cl-wait, .xf-row, .sy-row, .up-row, .sy-du, .f-row, .row').map((e) => ({ t: txt(e).slice(0, 60), r: r(e), c: String(e.className) }));
  const v = window.__pult.activeSession?.()?.active;
  const cell = v?.term?._core?._renderService?.dimensions?.css?.cell;
  if (cell) out.cell = [cell.width, cell.height];
  return out;
})()`;
const OPEN_DEMO = 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))';
const XFER = (done, speed, state = 'running') =>
  `(window.__pult.transfers.update(${JSON.stringify({ id: 'promo-up', kind: 'upload', name: 'backup-2026-11.tar.gz', state, totalBytes: 1240000000, doneBytes: Math.round(1240000000 * done), speed, totalFiles: 1, doneFiles: state === 'done' ? 1 : 0 })}), 0)`;
const ASK = '\r\n\x1b[32m●\x1b[0m Bash(npm test)\r\n  \x1b[2m└ Run the test suite\x1b[0m\r\n\r\nDo you want to proceed?\r\n\x1b[38;5;209m❯ 1. Yes\x1b[0m   2. No\r\n';

const CHAT = 'window.__pult.activeSession().active';
const CHAT_SEND = (text) => `(() => { const v = ${CHAT}; v.input.value = ${JSON.stringify(text)}; v.autosize(); v.submit(); return 0; })()`;
const SCROLL_TOP = `(() => { const v = ${CHAT}; v.stick = false; v.scroller.scrollTop = 0; return 0; })()`;
const SCROLL_END = `(() => { const v = ${CHAT}; v.stick = true; v.scroller.scrollTop = 1e9; return 0; })()`;

const SCENARIOS = {
  // Claude Code as a chat (needs the mock: dev/fake-claude.js plays Claude).
  // The real Claude Code behind the mock (MOCK_REAL_CLAUDE=…): a Bash permission, then the answer.
  'chat-real': [
    { js: OPEN_DEMO },
    { wait: 3000 },
    { js: 'Object.assign(window.__pult.settings, { chatModel: "haiku", chatMode: "acceptEdits" }); window.__pult.activeSession().openChat().then(() => 0)' },
    { wait: 1500 },
    { js: CHAT_SEND('Bash bilan `ls -la` ni ishga tushir, keyin nechta element borligini bitta gapda ayt.') },
    { wait: 20000 },
    { shot: 'chat-real-ask' },
    { js: 'document.querySelector(".cx-card-perm .cx-btn.primary")?.click()' },
    { wait: 20000 },
    { js: SCROLL_END },
    { wait: 300 },
    { shot: 'chat-real-done' },
  ],
  'chat-real-perm': [
    { js: OPEN_DEMO },
    { wait: 3000 },
    { js: 'Object.assign(window.__pult.settings, { chatModel: "haiku" }); window.__pult.activeSession().openChat().then((v) => v.setMode("default")).then(() => 0)' },
    { wait: 1500 },
    { js: CHAT_SEND('Bash bilan `touch pult-sinov.txt` buyrug‘ini ishga tushir. Boshqa hech narsa qilma.') },
    { wait: 18000 },
    { shot: 'chat-real-perm' },
    { js: 'document.querySelector(".cx-card-perm .cx-btn.primary")?.click()' },
    { wait: 15000 },
    { js: SCROLL_END },
    { wait: 300 },
    { shot: 'chat-real-perm-done' },
  ],
  'chat-menu': [{ js: OPEN_DEMO }, { wait: 3500 }, { js: 'window.__pult.activeSession().openAgentMenu()' }, { wait: 400 }, { shot: 'chat-menu' }],
  // Pult opened again: chats still running on the server come back with their history.
  'chat-restore': [{ js: OPEN_DEMO }, { wait: 4500 }, { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells.find((v) => v.kind === "chat"))' }, { wait: 600 }, { js: SCROLL_END }, { wait: 400 }, { shot: 'chat-restore' }],
  chat: [
    { js: OPEN_DEMO },
    { wait: 3000 },
    { js: 'window.__pult.activeSession().openChat().then(() => 0)' },
    { wait: 1800 },
    { shot: 'chat-empty' },
    { js: CHAT_SEND('API ga /health manzilini qo‘sh, port muhitdan olinsin') },
    { wait: 5200 },
    { shot: 'chat-permission' },
    { js: 'document.querySelector(".cx-card-perm .cx-btn.primary").click()' },
    { wait: 6500 },
    { js: SCROLL_END },
    { wait: 300 },
    { shot: 'chat-answer' },
    { js: `(() => { const v = ${CHAT}; v.stick = false; const t = v.list.querySelector('.cx-tool.tool-Edit'); v.scroller.scrollTop = t.offsetTop - 140; return 0; })()` },
    { wait: 300 },
    { shot: 'chat-tools' },
    { js: SCROLL_END },
    { js: CHAT_SEND('Endi serverga joylaymizmi? Qaysi muhitga — savol ber') },
    { wait: 2600 },
    { shot: 'chat-question' },
    { js: 'document.querySelector(".cx-card-ask .cx-opt").click()' },
    { wait: 200 },
    { js: 'document.querySelector(".cx-card-ask .cx-btn.primary").click()' },
    { wait: 2500 },
    { js: `fetch('/assets/icon.png').then((r) => r.blob()).then((b) => ${CHAT}.addFiles([new File([b], 'pult.png', { type: 'image/png' })])).then(() => 0)` },
    { js: `(() => { const v = ${CHAT}; v.input.value = 'Bu rasmda nima bor?'; v.autosize(); return 0; })()` },
    { wait: 500 },
    { shot: 'chat-attach' },
    { js: `${CHAT}.submit().then(() => 0)` },
    { wait: 3500 },
    { js: SCROLL_END },
    { wait: 300 },
    { shot: 'chat-image' },
  ],
  empty: [{ shot: 'empty' }],
  home: [{ shot: 'home' }],
  form: [
    { js: 'void window.__pult.editServer()' },
    { wait: 500 },
    { shot: 'form' },
    { js: 'document.querySelectorAll(".segmented button")[1].click()' },
    { wait: 300 },
    { shot: 'form-key' },
  ],
  edit: [{ js: 'void window.__pult.editServer(window.__pult.servers[0])' }, { wait: 500 }, { shot: 'form-edit' }],
  menu: [
    { js: 'document.querySelector(".srv").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 700, clientY: 190 }))' },
    { wait: 300 },
    { shot: 'menu' },
  ],
  settings: [{ js: 'document.querySelector(".tb-settings").click()' }, { wait: 500 }, { shot: 'settings' }],
  connect: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { type: 'docker ps\r' },
    { wait: 400 },
    { type: 'systemctl status nginx\r' },
    { wait: 400 },
    { type: 'df -h\r' },
    { wait: 3500 },
    { shot: 'terminal' },
    { js: 'window.__pult.activeSession().addShell().then(() => 0)' },
    { wait: 1200 },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[0])' },
    { wait: 300 },
    { shot: 'terminal-2' },
    { js: 'window.__pult.activeSession().setMode("files")' },
    { wait: 1500 },
    { shot: 'files' },
    { js: 'window.__pult.activeSession().setMode("split")' },
    { wait: 1200 },
    { shot: 'split' },
    { js: 'window.__pult.activeSession().files.go("/home/demo/backups")' },
    { wait: 800 },
    { js: 'window.__pult.activeSession().files.download(window.__pult.activeSession().files.entries)' },
    { wait: 1500 },
    { shot: 'transfer' },
    // Kill the network mid-download: the job must wait, then resume.
    { type: 'outage 6\r' },
    { wait: 2500 },
    { shot: 'reconnecting' },
    { wait: 9000 },
    { shot: 'reconnected' },
    { wait: 12000 },
    { shot: 'transfer-done' },
    { js: 'window.__pult.activeSession().files.go("/home/demo")' },
    { wait: 800 },
    { js: 'window.__pult.activeSession().files.edit(window.__pult.activeSession().files.entries.find(e => e.name === "docker-compose.yml"))' },
    { wait: 900 },
    { shot: 'editor' },
    { js: 'window.__pult.activeSession().editor.close()' },
    { wait: 400 },
    { js: 'window.__pult.activate("home")' },
    { wait: 500 },
    { shot: 'home-live' },
  ],
  files: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { js: 'window.__pult.activeSession().setMode("files")' },
    { wait: 1200 },
    { js: 'window.__pult.activeSession().files.go("/home/demo/downloads")' },
    { wait: 1000 },
    { shot: 'files-kinds' },
    { js: 'window.__pult.activeSession().setMode("split")' },
    { wait: 1000 },
    { shot: 'files-kinds-split' },
  ],
  // The narrow rail and the colour settings (signal + chassis).
  look: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { js: 'window.__pult.activeSession().setMode("split")' },
    { wait: 800 },
    { js: 'window.__pult.toggleRail()' },
    { wait: 300 },
    { js: 'window.__pult.updateSettings({ signal: "blue", body: "mint" })' },
    { wait: 1200 },
    { shot: 'look-mini-blue' },
    { js: 'window.__pult.toggleRail(); window.__pult.updateSettings({ signal: "orange", body: "gray" })' },
    { wait: 500 },
  ],
  // Quick commands, Claude's state from its hooks, the server health panel.
  // Needs MOCK_ROOT (the mock's folder) to drop a hook event file.
  features: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { js: 'window.__pult.activeSession().addShell().then(() => 0)' },
    { wait: 1500 },
    { type: 'claude\r' },
    { wait: 3000 },
    { write: ['home/demo/.pult/state/event.pult-0002.json', () => JSON.stringify({ t: Math.floor(Date.now() / 1000), e: 'wait', d: { message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' } })] },
    { wait: 3500 },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[0])' },
    { wait: 500 },
    { shot: 'claude-wait' },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[1])' },
    { wait: 500 },
    { shot: 'claude-wait-head' },
    { js: 'window.__pult.activeSession().openSnippets()' },
    { wait: 400 },
    { shot: 'snippets-menu' },
    { js: '[...document.querySelectorAll(".menu .menu-item")].pop().click()' },
    { wait: 600 },
    { shot: 'snippets-edit' },
    { key: 'Escape' },
    { wait: 16000 },
    { js: '[...document.querySelectorAll(".sb-stat")].find((b) => /ping/i.test(b.textContent)).click()' },
    { wait: 2500 },
    { shot: 'stats-panel' },
  ],
  // Tizim (services, Docker, logs, disk) and answering Claude from Pult.
  system: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { js: 'window.__pult.activeSession().addShell().then(() => 0)' },
    { wait: 1500 },
    { type: 'claude\r' },
    { wait: 3000 },
    { write: ['home/demo/.pult/state/event.pult-0002.json', () => JSON.stringify({ t: Math.floor(Date.now() / 1000), e: 'wait', d: { message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' } })] },
    { wait: 3500 },
    { shot: 'claude-ask-head' },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[0])' },
    { wait: 700 },
    { shot: 'claude-ask-card' },
    { js: 'window.__pult.activeSession().openSystem("services")' },
    { wait: 2500 },
    { shot: 'sys-services' },
    { js: 'window.__pult.activeSession().openSystem("docker")' },
    { wait: 3000 },
    { shot: 'sys-docker' },
    { js: 'window.__pult.activeSession().openSystem("logs", { source: { kind: "unit", unit: "nginx.service", label: "nginx" } })' },
    { wait: 4500 },
    { shot: 'sys-logs' },
    { js: '(() => { const i = [...document.querySelectorAll(".sy-pane .sy-search")].find((x) => x.offsetParent); i.value = "error"; i.dispatchEvent(new Event("input")); return 0; })()' },
    { wait: 900 },
    { shot: 'sys-logs-filter' },
    { js: 'window.__pult.activeSession().openSystem("disk")' },
    { wait: 3000 },
    { shot: 'sys-disk' },
    { js: '(() => { document.querySelector(".sy-du.dir")?.click(); return 0; })()' },
    { wait: 2000 },
    { js: '(() => { document.querySelector(".sy-big-ask .key")?.click(); return 0; })()' },
    { wait: 2500 },
    { shot: 'sys-disk-var' },
  ],
  // Tizim → Xavfsizlik and Yangilanishlar: checks, a fix that runs as a job, apt updates.
  security: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { js: 'window.__pult.activeSession().openSystem("security")' },
    { wait: 3000 },
    { shot: 'sec-check' },
    { js: '(() => { [...document.querySelectorAll(".sec-card .key")].find((b) => b.textContent.includes("O‘rnatish"))?.click(); return 0; })()' },
    { wait: 500 },
    { shot: 'sec-confirm' },
    { js: '(() => { document.querySelector(".modal .btn-primary")?.click(); return 0; })()' },
    { wait: 1500 },
    { shot: 'sec-job' },
    { wait: 6000 },
    { shot: 'sec-after' },
    { js: 'window.__pult.activeSession().openSystem("updates")' },
    { wait: 2500 },
    { shot: 'upd-list' },
    { js: '(() => { [...document.querySelectorAll(".up-summary .key")][0]?.click(); return 0; })()' },
    { wait: 400 },
    { js: '(() => { document.querySelector(".modal .btn-primary")?.click(); return 0; })()' },
    { wait: 1200 },
    { shot: 'upd-job' },
    { wait: 6000 },
    { shot: 'upd-after' },
    { js: '(() => { [...document.querySelectorAll(".up-summary .key")].pop()?.click(); return 0; })()' },
    { wait: 400 },
    { js: '(() => { document.querySelector(".modal .btn-primary")?.click(); return 0; })()' },
    { wait: 7000 },
    { shot: 'upd-fresh' },
  ],
  // Image viewer, ports (SSH tunnels) panel, settings with the new switches.
  features2: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { js: 'window.__pult.activeSession().setMode("files")' },
    { wait: 900 },
    { js: 'window.__pult.activeSession().files.go("/home/demo/downloads")' },
    { wait: 900 },
    { js: 'window.__pult.activeSession().files.preview(window.__pult.activeSession().files.entries.find(e => e.name === (window.__pult.activeSession().files.entries.some(x => x.name === "pult-icon.png") ? "pult-icon.png" : "logo.png")))' },
    { wait: 1500 },
    { shot: 'image-preview' },
    { key: 'Escape' },
    { wait: 400 },
    { js: 'document.querySelector(".sb-tun").click()' },
    { wait: 1500 },
    { shot: 'ports-panel' },
    { key: 'Escape' },
    { js: 'document.querySelector(".tb-settings").click()' },
    { wait: 600 },
    { js: 'document.querySelector(".modal .m-body").scrollTop = 99999' },
    { wait: 300 },
    { shot: 'settings-bottom' },
  ],
  osc52: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2500 },
    { type: 'copytest\r' },
    { wait: 600 },
    { shot: 'osc52' },
  ],
  prompt: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "s6"))' },
    { wait: 800 },
    { shot: 'prompt' },
    { js: 'const i = document.querySelector(".modal input[type=password]"); i.value = "demo"; document.querySelector(".modal [data-primary]").click()' },
    { wait: 2500 },
    { shot: 'prompt-done' },
    // Saved (encrypted) password must be used on the next connect: no prompt.
    { js: 'window.__pult.closeSession(window.__pult.activeSession())' },
    { wait: 800 },
    { js: 'window.__pult.reloadServers().then(() => window.__pult.openServer(window.__pult.servers.find(s => s.id === "s6")))' },
    { wait: 2500 },
    { js: 'console.warn("CHECK modal-open=" + !!document.querySelector(".modal") + " state=" + window.__pult.activeSession().state.state)' },
  ],
  failed: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "s5"))' },
    { wait: 2500 },
    { shot: 'failed' },
  ],
  // AI agents against the mock's fake `claude` / `agy` (start it with a fresh
  // MOCK_ROOT, or remove ~/.claude and ~/.pult there, to see the setup step).
  agents: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 3000 },
    { shot: 'ai-statusbar-setup' },
    { js: 'document.querySelector(".sb-agent").click()' },
    { wait: 900 },
    { shot: 'ai-panel-setup' },
    { js: '[...document.querySelectorAll(".ai-panel .btn-primary")].find(b => b.textContent === "Ulash")?.click()' },
    { wait: 1500 },
    { js: 'document.querySelector(".ai-panel .icon-btn")?.click()' },
    { js: 'window.__pult.activeSession().launchAgent("claude")' },
    { wait: 1500 },
    { type: 'README ga o‘rnatish bo‘limini qo‘sh\r' },
    { wait: 2600 },
    { shot: 'ai-claude' },
    { js: 'window.__pult.activeSession().openAgentMenu()' },
    { wait: 300 },
    { shot: 'ai-menu' },
    { key: 'Escape' },
    { js: 'document.querySelector(".sb-agent").click()' },
    { wait: 900 },
    { shot: 'ai-panel' },
    { js: 'document.querySelector(".ai-panel .icon-btn")?.click()' },
    // Ask Claude something, then look at another terminal: its bell marks the tab.
    { type: 'testlarni ishga tushir\r' },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[0])' },
    { wait: 2200 },
    { shot: 'ai-attention' },
    { js: 'window.__pult.activeSession().launchAgent("agy")' },
    { wait: 1200 },
    { type: 'deploy skriptini tekshir\r' },
    { wait: 2200 },
    { shot: 'ai-agy' },
    { js: 'window.__pult.activeSession().setMode("files")' },
    { wait: 1200 },
    { js: '(() => { const f = window.__pult.activeSession().files; f.select("apps"); const r = f.list.querySelector(\'[data-name="apps"]\').getBoundingClientRect(); f.rowMenu(r.left + 120, r.top + 10); })()' },
    { wait: 400 },
    { shot: 'ai-files-menu' },
    { key: 'Escape' },
    { js: 'document.querySelector(".tb-settings").click()' },
    { wait: 600 },
    { js: 'document.querySelector(".modal .m-body").scrollTop = 9999' },
    { wait: 300 },
    { shot: 'ai-settings' },
  ],
  // Typing into an agent: Shift+Enter, files handed over, a pasted screenshot.
  'agent-input': [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 3000 },
    { js: 'window.__pult.activeSession().launchAgent("claude")' },
    { wait: 1500 },
    { chars: 'birinchi qator' },
    { key: 'Shift+Return' },
    { chars: 'ikkinchi qator' },
    { wait: 400 },
    { shot: 'input-newline' },
    { key: 'Return' },
    { wait: 1800 },
    { js: `window.__pult.activeSession().active.sendFiles([${JSON.stringify(path.join(__dirname, '..', 'README.md'))}])` },
    { wait: 2500 },
    { shot: 'input-files' },
    { clipboardImage: true },
    { js: 'window.__pult.activeSession().active.pasteImage()' },
    { wait: 1500 },
    { shot: 'input-image' },
  ],
  // Promo video (dev/promo): one long session through every feature, 3x, with rects.
  //   SHOT_SCALE=3 SHOT_SIZE=1280x800 SHOT_KEY=<key> MOCK_ROOT=<dir> electron dev/shot.js promo <dir>
  promo: [
    { js: STAGE },
    { js: OPEN_DEMO },
    { wait: 3000 },
    { type: 'clear\r' },
    { wait: 900 },
    { shot: 'p-term', dump: true },
    // The connection drops: the banner counts down, then Pult reconnects by itself.
    { type: 'outage 9\r' },
    { wait: 2600 },
    { shot: 'p-drop', dump: true },
    { wait: 11000 },
    { type: 'clear\r' },
    { wait: 900 },
    { shot: 'p-back', dump: true },
    // Claude Code: connect the limits, run it in terminal 2, it asks for permission.
    { js: 'document.querySelector(".sb-agent").click()' },
    { wait: 900 },
    { js: '[...document.querySelectorAll(".ai-panel .btn-primary")].find(b => b.textContent === "Ulash")?.click()' },
    { wait: 1800 },
    { js: 'document.querySelector(".ai-panel .icon-btn")?.click()' },
    { wait: 300 },
    { js: 'window.__pult.activeSession().launchAgent("claude")' },
    { wait: 1800 },
    { type: 'testlarni ishga tushir\r' },
    { wait: 2800 },
    { recv: ASK },
    { wait: 500 },
    { shot: 'p-claude', dump: true },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[0])' },
    { wait: 600 },
    { write: ['home/demo/.pult/state/event.pult-0002.json', () => JSON.stringify({ t: Math.floor(Date.now() / 1000), e: 'wait', d: { message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' } })] },
    { wait: 3500 },
    { shot: 'p-card', dump: true },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[1])' },
    { wait: 600 },
    { shot: 'p-ask', dump: true },
    { js: 'window.__pult.activeSession().select(window.__pult.activeSession().shells[0])' },
    { wait: 600 },
    { js: '(() => { document.querySelector(".cl-wait-actions button")?.click(); return 0; })()' },
    { wait: 1200 },
    { shot: 'p-card-after', dump: true },
    // Files: an upload with its progress, then the file is there.
    { js: 'window.__pult.activeSession().setMode("files")' },
    { wait: 1500 },
    { js: 'window.__pult.activeSession().files.go("/home/demo")' },
    { wait: 1000 },
    { shot: 'p-files', dump: true },
    { js: XFER(0.08, 11.4e6) },
    { wait: 500 },
    { shot: 'p-up1', dump: true },
    { js: XFER(0.31, 11.9e6) },
    { wait: 300 },
    { shot: 'p-up2' },
    { js: XFER(0.55, 11.6e6) },
    { wait: 300 },
    { shot: 'p-up3' },
    { js: XFER(0.79, 11.8e6) },
    { wait: 300 },
    { shot: 'p-up4' },
    { node: () => { const f = path.join(process.env.MOCK_ROOT, 'home/demo/backup-2026-11.tar.gz'); fs.writeFileSync(f, ''); fs.truncateSync(f, 1240000000); } },
    { js: XFER(1, 0, 'done') },
    { js: 'window.__pult.activeSession().files.go("/home/demo")' },
    { wait: 900 },
    { shot: 'p-up5', dump: true },
    { js: '(window.__pult.transfers.reset([]), 0)' },
    { js: 'window.__pult.activeSession().files.edit(window.__pult.activeSession().files.entries.find(e => e.name === "docker-compose.yml"))' },
    { wait: 1200 },
    { shot: 'p-editor', dump: true },
    { js: 'window.__pult.activeSession().editor.close()' },
    { wait: 500 },
    { js: 'window.__pult.activeSession().setMode("split")' },
    { wait: 1300 },
    { shot: 'p-split', dump: true },
    // Tizim.
    { js: 'window.__pult.activeSession().openSystem("services")' },
    { wait: 2800 },
    { shot: 'p-services', dump: true },
    { js: 'window.__pult.activeSession().openSystem("docker")' },
    { wait: 3200 },
    { shot: 'p-docker', dump: true },
    { js: 'window.__pult.activeSession().openSystem("logs", { source: { kind: "unit", unit: "nginx.service", label: "nginx" } })' },
    { wait: 3200 },
    { shot: 'p-logs1', dump: true },
    { wait: 800 },
    { shot: 'p-logs2' },
    { wait: 800 },
    { shot: 'p-logs3' },
    { wait: 800 },
    { shot: 'p-logs4' },
    { js: '(() => { const i = [...document.querySelectorAll(".sy-pane .sy-search")].find((x) => x.offsetParent); i.value = "error"; i.dispatchEvent(new Event("input")); return 0; })()' },
    { wait: 900 },
    { shot: 'p-logs-err', dump: true },
    { js: 'window.__pult.activeSession().openSystem("disk")' },
    { wait: 3000 },
    { shot: 'p-disk', dump: true },
    { js: '(() => { document.querySelector(".sy-du.dir")?.click(); return 0; })()' },
    { wait: 2000 },
    { js: '(() => { document.querySelector(".sy-big-ask .key")?.click(); return 0; })()' },
    { wait: 2500 },
    { shot: 'p-disk2', dump: true },
    // Xavfsizlik: find, fix with one press.
    { js: 'window.__pult.activeSession().openSystem("security")' },
    { wait: 3200 },
    { shot: 'p-sec', dump: true },
    { js: '(() => { [...document.querySelectorAll(".sec-card .key")].find((b) => b.textContent.includes("O‘rnatish"))?.click(); return 0; })()' },
    { wait: 600 },
    { shot: 'p-sec-confirm', dump: true },
    { js: '(() => { document.querySelector(".modal [data-primary]")?.click(); return 0; })()' },
    { wait: 1600 },
    { shot: 'p-sec-job', dump: true },
    { wait: 6500 },
    { shot: 'p-sec-after', dump: true },
    { js: '(() => { [...document.querySelectorAll(".sec-card .key")].find((b) => /parol/i.test(b.textContent))?.click(); return 0; })()' },
    { wait: 600 },
    { shot: 'p-sec-confirm2', dump: true },
    { js: '(() => { document.querySelector(".modal [data-primary]")?.click(); return 0; })()' },
    { wait: 3500 },
    { shot: 'p-sec-after2', dump: true },
    // Yangilanishlar.
    { js: 'window.__pult.activeSession().openSystem("updates")' },
    { wait: 2800 },
    { shot: 'p-upd', dump: true },
    { js: '(() => { [...document.querySelectorAll(".up-summary .key")][0]?.click(); return 0; })()' },
    { wait: 600 },
    { shot: 'p-upd-confirm', dump: true },
    { js: '(() => { document.querySelector(".modal [data-primary]")?.click(); return 0; })()' },
    { wait: 2000 },
    { shot: 'p-upd-job1', dump: true },
    { wait: 1400 },
    { shot: 'p-upd-job2' },
    { wait: 1400 },
    { shot: 'p-upd-job3' },
    { wait: 4500 },
    { shot: 'p-upd-after', dump: true },
    // Server health, ports, the server list.
    { js: '[...document.querySelectorAll(".sb-stat")].find((b) => /ping/i.test(b.textContent)).click()' },
    { wait: 2500 },
    { shot: 'p-stats', dump: true },
    { key: 'Escape' },
    { wait: 400 },
    { js: 'document.querySelector(".sb-tun").click()' },
    { wait: 1500 },
    { shot: 'p-ports', dump: true },
    { key: 'Escape' },
    { wait: 400 },
    { js: 'window.__pult.activeSession().setMode("terminal")' },
    { wait: 700 },
    { shot: 'p-term-end', dump: true },
    { js: 'window.__pult.activate("home")' },
    { wait: 900 },
    { shot: 'p-home', dump: true },
  ],
  hostkey: [
    { js: 'window.__pult.openServer(window.__pult.servers.find(s => s.id === "demo"))' },
    { wait: 2000 },
    { shot: 'hostkey' },
  ],
};

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (event) => {
    const { level, message, lineNumber, sourceId } = event;
    if (level === 'error' || level === 'warning' || level === 3 || level === 2) console.log(`[renderer:${level}] ${message} (${sourceId}:${lineNumber})`);
  });
  win.webContents.once('did-finish-load', async () => {
    await sleep(1200);
    const steps = SCENARIOS[scenario] || [];
    for (const step of steps) {
      try {
        if (step.js) await win.webContents.executeJavaScript(step.js, true);
        if (step.type) {
          await win.webContents.executeJavaScript(
            `(() => { const v = window.__pult.activeSession()?.active; if (v) v.write(${JSON.stringify(step.type)}); })()`,
            true,
          );
        }
        if (step.key) {
          // "Escape", "Shift+Return", "Control+Shift+A"
          const parts = step.key.split('+');
          const keyCode = parts.pop();
          const modifiers = parts.map((m) => m.toLowerCase());
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
          if (keyCode.length === 1 && !modifiers.length) win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        }
        if (step.recv) {
          // Output staged straight into a terminal (as if the server sent it).
          await win.webContents.executeJavaScript(
            `(() => { const s = window.__pult.activeSession(); const v = ${step.shell == null ? 's.active' : `s.shells[${step.shell}]`}; v.receive(${JSON.stringify(step.recv)}); return 0; })()`,
            true,
          );
        }
        if (step.node) await step.node();
        if (step.chars) for (const ch of step.chars) win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
        if (step.write) {
          // A file inside the mock server's folder (MOCK_ROOT), e.g. a Claude hook event.
          const [rel, make] = step.write;
          const file = path.join(process.env.MOCK_ROOT || '', rel);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, typeof make === 'function' ? make() : make);
        }
        if (step.clipboardImage) {
          const { clipboard, ClipboardItem } = require('electron');
          const png = fs.readFileSync(path.join(__dirname, '..', 'assets', 'icon.png'));
          await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
        }
        if (step.wait) await sleep(step.wait);
        if (step.shot) {
          const img = await win.webContents.capturePage();
          const file = path.join(outDir, `${step.shot}${theme === 'light' ? '-light' : ''}.png`);
          fs.writeFileSync(file, img.toPNG());
          console.log('shot', file, JSON.stringify(img.getSize()));
          if (step.dump) {
            const rects = await win.webContents.executeJavaScript(RECTS, true);
            fs.writeFileSync(file.replace(/\.png$/, '.json'), JSON.stringify(rects));
          }
        }
      } catch (err) {
        console.log('step failed', JSON.stringify(step), err.message);
      }
    }
    setTimeout(() => app.exit(0), 300);
  });
});

// PULT_APP lets the same scenarios run against a packaged app.asar.
const APP = process.env.PULT_APP || path.join(__dirname, '..');

if (trustAll) {
  // Pre-accept any host key for the dev profile.
  require(path.join(APP, 'src', 'main', 'connection')).Connection.prototype.verifyHost = async () => true;
}

require(path.join(APP, 'src', 'main', 'main.js'));

// Never touch the real Windows clipboard from tests: record writes instead.
const { ipcMain } = require('electron');
ipcMain.removeHandler('clip:write');
ipcMain.handle('clip:write', (_e, text) => {
  console.log('CLIPBOARD <=', JSON.stringify(text));
  return { ok: true, value: undefined };
});
ipcMain.removeHandler('clip:read');
ipcMain.handle('clip:read', () => ({ ok: true, value: '' }));
ipcMain.removeHandler('clip:hasImage');
ipcMain.handle('clip:hasImage', () => ({ ok: true, value: false }));
// Desktop notifications are logged, not shown.
ipcMain.removeHandler('notify');
ipcMain.handle('notify', (_e, n) => {
  console.log('NOTIFY', JSON.stringify(n));
  return { ok: true, value: true };
});
