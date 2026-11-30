// Claude Code as a chat (the desktop-app look) instead of a terminal.
// The server side lives in src/main/chat.js: Claude Code runs in stream-json
// mode under a detached runner and this view replays and follows its output.
// It sits in the terminal stack like a TermView (same tab strip, same keys).

import { call, pathForFile } from './api.js';
import { h, icon, clear, shellQuote, posix } from './dom.js';
import { menu, toast, inputDialog, confirmDialog } from './ui.js';
import { markdown, codeBlock, esc } from './md.js';

const MAX_IMAGE_SIDE = 1568; // what the API scales down to anyway
const MAX_IMAGE_BYTES = 3.6 * 1024 * 1024; // base64 stays under the 5 MB limit

export const CHAT_MODELS = [
  { id: null, label: 'Standart', hint: 'serverdagi sozlama' },
  { id: 'opus', label: 'Opus', hint: 'eng kuchli' },
  { id: 'sonnet', label: 'Sonnet', hint: 'tez va kuchli' },
  { id: 'haiku', label: 'Haiku', hint: 'eng tez' },
];
export const CHAT_MODES = [
  { id: 'default', label: 'Ruxsat so‘rasin', hint: 'har bir o‘zgarishdan oldin', icon: 'shield' },
  { id: 'acceptEdits', label: 'Tahrirlarga ruxsat', hint: 'fayllarni o‘zi o‘zgartiradi', icon: 'pencil' },
  { id: 'plan', label: 'Reja rejimi', hint: 'avval reja, keyin ish', icon: 'filter' },
  { id: 'bypassPermissions', label: 'Hammasiga ruxsat', hint: 'hech narsa so‘ramaydi', icon: 'bolt' },
];
const MODE_LABEL = Object.fromEntries(CHAT_MODES.map((m) => [m.id, m.label]));
const modelLabel = (m) => {
  const s = String(m || '');
  if (!s) return 'Standart';
  const k = s.match(/(opus|sonnet|haiku|fable)/i);
  return k ? k[1][0].toUpperCase() + k[1].slice(1).toLowerCase() : s;
};

let seq = 0;
const rid = () => `pult-${Date.now().toString(36)}-${(++seq).toString(36)}`;
const short = (s, n = 90) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const baseName = (p) => String(p || '').split('/').filter(Boolean).pop() || p;

/* ---------------- tools: one line of summary + an expandable body ---------------- */

const TOOL_ICON = {
  Bash: 'terminal',
  BashOutput: 'terminal',
  Read: 'file',
  Write: 'filePlus',
  Edit: 'pencil',
  MultiEdit: 'pencil',
  NotebookEdit: 'pencil',
  Grep: 'search',
  Glob: 'search',
  WebFetch: 'link',
  WebSearch: 'search',
  Task: 'spark',
  Agent: 'spark',
  TodoWrite: 'check',
  Skill: 'bolt',
};
const TOOL_VERB = {
  Bash: 'Buyruq',
  BashOutput: 'Buyruq natijasi',
  Read: 'O‘qidi',
  Write: 'Yozdi',
  Edit: 'Tahrirladi',
  MultiEdit: 'Tahrirladi',
  NotebookEdit: 'Daftarni tahrirladi',
  Grep: 'Qidirdi',
  Glob: 'Fayllarni qidirdi',
  WebFetch: 'Sahifani ochdi',
  WebSearch: 'Internetda qidirdi',
  Task: 'Yordamchi agent',
  Agent: 'Yordamchi agent',
  TodoWrite: 'Ish rejasi',
  Skill: 'Ko‘nikma',
  KillShell: 'Jarayonni to‘xtatdi',
};

function toolSummary(name, input = {}) {
  const verb = TOOL_VERB[name] || name.replace(/^mcp__([^_]+)__/, '$1 · ');
  let detail = '';
  switch (name) {
    case 'Bash':
      detail = input.description || input.command;
      break;
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      detail = input.file_path || input.notebook_path;
      break;
    case 'Grep':
      detail = `${input.pattern || ''}${input.path ? ` · ${input.path}` : ''}`;
      break;
    case 'Glob':
      detail = input.pattern;
      break;
    case 'WebFetch':
      detail = input.url;
      break;
    case 'WebSearch':
      detail = input.query;
      break;
    case 'Task':
    case 'Agent':
      detail = input.description || input.prompt;
      break;
    case 'Skill':
      detail = input.skill || input.command;
      break;
    default:
      detail = input.description || input.command || input.file_path || input.path || input.url || input.query || '';
  }
  return { verb, detail: short(detail, 140) };
}

/** Text of a tool_result (string or content blocks) and its images. */
function resultParts(content) {
  if (typeof content === 'string') return { text: content, images: [] };
  const text = [];
  const images = [];
  for (const c of content || []) {
    if (c?.type === 'text') text.push(c.text);
    else if (c?.type === 'image' && c.source?.type === 'base64') images.push(`data:${c.source.media_type};base64,${c.source.data}`);
  }
  return { text: text.join('\n'), images };
}

/** Line diff (LCS) for Edit: [' '|'-'|'+', line]. Big inputs fall back to all-out/all-in. */
function lineDiff(a, b) {
  const A = String(a ?? '').split('\n');
  const B = String(b ?? '').split('\n');
  if (A.length * B.length > 250000) return [...A.map((l) => ['-', l]), ...B.map((l) => ['+', l])];
  const n = A.length;
  const m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      out.push([' ', A[i]]);
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) out.push(['-', A[i++]]);
    else out.push(['+', B[j++]]);
  }
  while (i < n) out.push(['-', A[i++]]);
  while (j < m) out.push(['+', B[j++]]);
  return out;
}

function diffView(oldS, newS) {
  const rows = lineDiff(oldS, newS);
  // Long unchanged stretches fold to 2 lines of context on each side.
  const keep = rows.map((r, k) => r[0] !== ' ' || rows.slice(Math.max(0, k - 2), k + 3).some((x) => x[0] !== ' '));
  const el = h('div', { class: 'cx-diff' });
  let skipped = 0;
  rows.forEach((r, k) => {
    if (!keep[k]) {
      skipped++;
      return;
    }
    if (skipped) {
      el.append(h('div', { class: 'cx-dl fold' }, `… ${skipped} qator o‘zgarmagan`));
      skipped = 0;
    }
    el.append(h('div', { class: `cx-dl ${r[0] === '+' ? 'add' : r[0] === '-' ? 'del' : ''}` }, h('span', { class: 'cx-dm' }, r[0]), h('span', null, r[1] || ' ')));
  });
  if (skipped) el.append(h('div', { class: 'cx-dl fold' }, `… ${skipped} qator o‘zgarmagan`));
  return el;
}

const pre = (text, cls = '') => h('pre', { class: `cx-pre ${cls}` }, String(text ?? ''));

/* ---------------- images ---------------- */

async function fileToImage(file) {
  // A data: URL, not blob: (the page's CSP allows only 'self' and data: images).
  const url = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Rasmni ochib bo‘lmadi'));
      i.src = url;
    });
    let { naturalWidth: w, naturalHeight: hh } = img;
    const type = /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? file.type : 'image/png';
    // Small enough already: send the original bytes.
    if (Math.max(w, hh) <= MAX_IMAGE_SIDE && file.size <= MAX_IMAGE_BYTES && type === file.type) {
      return { media_type: type, data: url.split(',')[1] || '', url, name: file.name || 'rasm' };
    }
    const k = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, hh));
    w = Math.round(w * k);
    hh = Math.round(hh * k);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = hh;
    c.getContext('2d').drawImage(img, 0, 0, w, hh);
    let out = c.toDataURL('image/png');
    if (out.length * 0.75 > MAX_IMAGE_BYTES) out = c.toDataURL('image/jpeg', 0.88);
    const [, mt, data] = out.match(/^data:([^;]+);base64,(.*)$/);
    return { media_type: mt, data, url: out, name: file.name || 'rasm' };
  }
}


export function openLightbox(src) {
  const el = h('div', { class: 'cx-lightbox', onclick: () => el.remove() }, h('img', { src }));
  const onKey = (e) => {
    if (e.key === 'Escape') {
      el.remove();
      removeEventListener('keydown', onKey, true);
    }
  };
  addEventListener('keydown', onKey, true);
  document.body.append(el);
}

/* ---------------- the view ---------------- */

export class ChatView {
  constructor(session, id, settings, meta) {
    this.session = session;
    this.id = id;
    this.settings = settings;
    this.kind = 'chat';
    this.meta = meta; // { id, title, cwd, model, mode, sid, … } from the server
    this.chatId = meta.id;
    this.attach = null;
    this.persistent = true;
    this.exited = false;
    this.attention = false;
    this.title = meta.title || '';
    this.opened = false;

    this.running = false;
    this.live = false; // history replayed; what comes now is new
    this.init = null; // the latest system/init
    this.mode = meta.mode || 'default';
    this.model = meta.model || null;
    this.lineBuf = '';
    this.blocks = new Map(); // tool_use_id -> tool card
    this.msgCount = new Map(); // assistant message id -> blocks seen
    this.stream = null; // the block being typed right now
    this.requests = new Map(); // control request id -> card
    this.answered = new Set();
    this.pending = []; // user messages sent, waiting for the replay
    this.attachments = [];
    this.lastResult = null;
    this.waiting = null; // { kind: 'permission' | 'question', tool }

    this.build();
  }

  /* ---------------- DOM ---------------- */

  build() {
    this.list = h('div', { class: 'cx-col cx-list' });
    this.empty = this.buildEmpty();
    this.typing = h('div', { class: 'cx-typing', hidden: true }, h('span', { class: 'cx-spark' }, icon('claude', 18)), h('span', { class: 'cx-typing-text' }, 'O‘ylayapti…'));
    this.scroller = h('div', { class: 'cx-scroll' }, this.empty, this.list, h('div', { class: 'cx-col' }, this.typing));
    this.scroller.addEventListener('scroll', () => {
      const d = this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight;
      this.stick = d < 80;
      this.jumpBtn.hidden = this.stick;
    });
    this.stick = true;
    this.jumpBtn = h('button', { class: 'cx-jump', type: 'button', hidden: true, 'aria-label': 'Pastga', onclick: () => this.scrollToEnd(true) }, icon('arrowDown', 16));

    this.input = h('textarea', {
      class: 'cx-input',
      rows: '1',
      placeholder: 'Claude’ga yozing…  (rasmni Ctrl+V bilan qo‘ying)',
      spellcheck: 'false',
    });
    this.input.addEventListener('input', () => this.autosize());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('paste', (e) => this.onPaste(e));
    this.thumbs = h('div', { class: 'cx-thumbs', hidden: true });
    this.fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: () => this.addFiles([...this.fileInput.files]) });
    this.modeBtn = h('button', { class: 'cx-chip', type: 'button', 'data-tip': 'Ruxsat rejimi', onclick: (e) => this.openModeMenu(e.currentTarget) });
    this.modelBtn = h('button', { class: 'cx-chip', type: 'button', 'data-tip': 'Model', onclick: (e) => this.openModelMenu(e.currentTarget) });
    this.sendBtn = h('button', { class: 'cx-send', type: 'button', 'aria-label': 'Yuborish', onclick: () => this.onSendButton() });
    this.composer = h(
      'div',
      { class: 'cx-composer' },
      this.thumbs,
      this.input,
      h(
        'div',
        { class: 'cx-tools' },
        h('button', { class: 'cx-icon-btn', type: 'button', 'data-tip': 'Rasm biriktirish', 'aria-label': 'Rasm biriktirish', onclick: () => this.fileInput.click() }, icon('plus', 18)),
        this.modeBtn,
        h('span', { class: 'grow' }),
        this.modelBtn,
        this.sendBtn,
      ),
      this.fileInput,
    );
    this.foot = h('div', { class: 'cx-foot' });
    this.bottom = h('div', { class: 'cx-bottom' }, h('div', { class: 'cx-col' }, this.composer, this.foot));

    this.drop = h('div', { class: 'cx-drop' }, h('div', null, icon('upload', 26), h('div', null, 'Rasmni shu yerga tashlang')));
    this.el = h('div', { class: 'cx' }, this.scroller, this.jumpBtn, this.bottom, this.drop);
    this.host = h('div', { class: 'term-host chat-host' }, this.el);
    this.setupDrop();

    // Links in answers open in the browser; code blocks copy.
    this.list.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-ext]');
      if (a) {
        e.preventDefault();
        call('open:external', a.getAttribute('href')).catch(() => {});
        return;
      }
      const copy = e.target.closest('.md-copy');
      if (copy) {
        const code = copy.closest('.md-code')?.querySelector('code')?.textContent || '';
        call('clip:write', code).then(() => {
          copy.textContent = 'Nusxalandi';
          setTimeout(() => (copy.textContent = 'Nusxa'), 1400);
        });
      }
      const img = e.target.closest('img.cx-img');
      if (img) openLightbox(img.src);
    });
    this.renderComposer();
  }

  buildEmpty() {
    const cwd = h('button', { class: 'cx-cwd', type: 'button', 'data-tip': 'Ish papkasini o‘zgartirish', onclick: () => this.changeCwd() }, icon('folder', 15), h('span', { class: 'mono' }, this.meta.cwd || '~'));
    this.cwdBtn = cwd;
    const hint = (text) => h('button', { class: 'cx-hint', type: 'button', onclick: () => ((this.input.value = text), this.autosize(), this.input.focus()) }, text);
    return h(
      'div',
      { class: 'cx-col cx-empty' },
      h('div', { class: 'cx-hello-mark' }, icon('claude', 34)),
      h('div', { class: 'cx-hello' }, 'Bugun nima qilamiz?'),
      h('div', { class: 'cx-hello-sub' }, 'Claude Code shu serverda, shu papkada ishlaydi:'),
      cwd,
      h(
        'div',
        { class: 'cx-hints' },
        hint('Bu loyiha nima qilishini qisqacha tushuntir'),
        hint('Server holatini tekshir: disk, xotira, ishlayotgan xizmatlar'),
        hint('Oxirgi xatolarni loglardan top va sababini ayt'),
      ),
    );
  }

  async changeCwd() {
    if (this.meta.runs) return;
    const v = await inputDialog({ title: 'Ish papkasi', label: 'Claude shu papkada ishlaydi', value: this.meta.cwd || '', confirm: 'Saqlash' });
    if (!v) return;
    try {
      this.meta = { ...this.meta, ...(await call('chat:update', this.session.id, this.chatId, { cwd: v.trim() })) };
      this.cwdBtn.querySelector('span').textContent = this.meta.cwd;
      this.renderFoot();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  setupDrop() {
    let depth = 0;
    const has = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    this.el.addEventListener('dragenter', (e) => {
      if (!has(e)) return;
      e.preventDefault();
      depth++;
      this.el.classList.add('dropping');
    });
    this.el.addEventListener('dragover', (e) => has(e) && e.preventDefault());
    this.el.addEventListener('dragleave', () => {
      if (--depth <= 0) {
        depth = 0;
        this.el.classList.remove('dropping');
      }
    });
    this.el.addEventListener('drop', (e) => {
      if (!has(e)) return;
      e.preventDefault();
      depth = 0;
      this.el.classList.remove('dropping');
      const files = [...e.dataTransfer.files];
      const images = files.filter((f) => f.type.startsWith('image/'));
      const others = files.filter((f) => !f.type.startsWith('image/'));
      if (images.length) this.addFiles(images);
      if (others.length) this.uploadPaths(others.map((f) => pathForFile(f)).filter(Boolean));
    });
  }

  /* ---------------- TermView-compatible surface ---------------- */

  async start() {
    await this.follow();
  }

  open() {
    this.opened = true;
  }

  fitNow() {}

  focus() {
    if (!this.host.classList.contains('on')) return;
    if (document.activeElement?.closest?.('.cx-card-ask textarea, .cx-card-ask input')) return;
    this.input.focus();
  }

  write(text) {
    // Quick commands (Buyruqlar) and "cd here" land in the message box.
    const t = String(text).replace(/\r$/, '');
    this.input.value = this.input.value ? `${this.input.value}\n${t}` : t;
    this.autosize();
    this.input.focus();
  }

  receive() {}
  openSearch() {
    toast('Chatda qidirish: Ctrl+F o‘rniga sahifani aylantiring', 'info', 2000);
  }
  applySettings(s) {
    this.settings = s;
  }
  applyTheme() {}
  lastLines() {
    return [];
  }

  dispose() {
    call('chat:unfollow', this.session.id, this.chatId).catch(() => {});
    this.host.remove();
  }

  /* ---------------- following the server ---------------- */

  async follow() {
    this.live = false;
    this.lineBuf = '';
    this.resetTranscript();
    await call('chat:follow', this.session.id, this.chatId);
  }

  /** The link came back: replay from the start (the runner kept going meanwhile). */
  async refollow() {
    if (this.exited) return;
    try {
      await this.follow();
    } catch {
      // the next reconnect tries again
    }
  }

  resetTranscript() {
    clear(this.list);
    this.blocks.clear();
    this.msgCount.clear();
    this.requests.clear();
    this.answered.clear();
    this.stream = null;
    this.running = false;
    this.waiting = null;
    this.lastResult = null;
    this.subCount = new Map();
    this.renderState();
  }

  /** Raw output from out.jsonl (any chunk size). */
  onData(text) {
    this.lineBuf += text;
    let i;
    let changed = false;
    while ((i = this.lineBuf.indexOf('\n')) >= 0) {
      const line = this.lineBuf.slice(0, i);
      this.lineBuf = this.lineBuf.slice(i + 1);
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      this.onEvent(ev);
      changed = true;
    }
    if (changed) {
      this.renderState();
      this.scrollToEnd();
    }
  }

  onEnd() {
    // The follow stream closed (link down). Reattached on reconnect.
    this.followEnded = true;
  }

  /* ---------------- events from Claude Code ---------------- */

  onEvent(ev) {
    switch (ev.type) {
      case 'pult_live':
        this.live = true;
        this.empty.hidden = this.list.childElementCount > 0;
        this.scrollToEnd(true);
        break;
      case 'system':
        this.onSystem(ev);
        break;
      case 'stream_event':
        if (!ev.parent_tool_use_id) this.onStream(ev.event);
        break;
      case 'assistant':
        if (ev.parent_tool_use_id) this.onSubagent(ev);
        else this.onAssistant(ev.message);
        break;
      case 'user':
        if (ev.parent_tool_use_id) this.onSubagent(ev);
        else this.onUser(ev);
        break;
      case 'control_request':
        this.onControlRequest(ev);
        break;
      case 'control_response':
        if (ev.response?.request_id) this.markAnswered(ev.response.request_id, ev.response.response);
        break;
      case 'control_cancel_request':
        this.markAnswered(ev.request_id, { cancelled: true });
        break;
      case 'result':
        this.onResult(ev);
        break;
      case 'pult_exit':
        this.onExit(ev);
        break;
      default:
        break;
    }
  }

  onSystem(ev) {
    if (ev.subtype === 'init') {
      this.init = ev;
      if (ev.permissionMode) this.mode = ev.permissionMode;
      if (ev.model) this.model = ev.model;
      this.renderComposer();
      this.renderFoot();
    } else if (ev.subtype === 'compact_boundary') {
      this.note('Suhbat siqildi (kontekst tozalandi, xulosa saqlandi)', 'info');
    } else if (ev.subtype === 'status' && ev.status === 'compacting') {
      this.setTyping('Suhbatni siqyapti…');
    }
  }

  /** Token-by-token text while Claude writes (live only). */
  onStream(e) {
    if (!e || !this.live) return;
    if (e.type === 'message_start') {
      this.streamMsg = e.message?.id;
    } else if (e.type === 'content_block_start') {
      const b = e.content_block || {};
      if (b.type === 'text') {
        const el = h('div', { class: 'cx-msg cx-assistant cx-md' });
        this.list.append(el);
        this.stream = { key: `${this.streamMsg}:${e.index}`, el, text: '' };
        this.setTyping(null);
      } else if (b.type === 'thinking') {
        this.setTyping('O‘ylayapti…');
      } else if (b.type === 'tool_use') {
        this.setTyping(`${TOOL_VERB[b.name] || b.name}…`);
      }
    } else if (e.type === 'content_block_delta' && this.stream && e.delta?.type === 'text_delta') {
      this.stream.text += e.delta.text;
      if (!this.stream.raf) {
        this.stream.raf = requestAnimationFrame(() => {
          if (!this.stream) return;
          this.stream.raf = 0;
          this.stream.el.innerHTML = markdown(this.stream.text);
          this.scrollToEnd();
        });
      }
    }
  }

  onAssistant(msg) {
    if (!msg?.content) return;
    const n = this.msgCount.get(msg.id) || 0;
    this.msgCount.set(msg.id, n + msg.content.length);
    msg.content.forEach((b, k) => {
      const key = `${msg.id}:${n + k}`;
      if (b.type === 'text') {
        if (!b.text?.trim()) return;
        let el;
        if (this.stream) {
          el = this.stream.el;
          cancelAnimationFrame(this.stream.raf);
          this.stream = null;
        } else {
          el = h('div', { class: 'cx-msg cx-assistant cx-md' });
          this.list.append(el);
        }
        el.innerHTML = markdown(b.text);
      } else if (b.type === 'tool_use') {
        this.addTool(b);
      } else if (b.type === 'thinking' && b.thinking?.trim()) {
        this.list.append(
          h(
            'details',
            { class: 'cx-think' },
            h('summary', null, icon('spark', 13), 'Fikrlash'),
            h('div', { class: 'cx-md' }, ...[markdownEl(b.thinking)]),
          ),
        );
      }
    });
    this.empty.hidden = true;
    if (this.live) this.setTyping('O‘ylayapti…');
  }

  onUser(ev) {
    const content = ev.message?.content;
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content || [];
    const results = parts.filter((p) => p.type === 'tool_result');
    for (const r of results) this.onToolResult(r, ev.tool_use_result);
    const rest = parts.filter((p) => p.type !== 'tool_result');
    if (!rest.length) return;
    const text = rest.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
    if (/^\[Request interrupted by user/.test(text)) {
      this.note('To‘xtatildi', 'muted');
      return;
    }
    // Slash command echoes and hook notes: small, not a bubble.
    if (/^<(local-command|command-|system-reminder|bash-)/.test(text.trim())) {
      const shown = text.replace(/<[^>]+>/g, '').trim();
      if (shown) this.note(short(shown, 300), 'muted');
      return;
    }
    if (!ev.isReplay && ev.isSynthetic) return;
    const images = rest.filter((p) => p.type === 'image' && p.source?.type === 'base64').map((p) => `data:${p.source.media_type};base64,${p.source.data}`);
    // Our own message coming back: drop the "sending…" copy.
    const pi = this.pending.findIndex((p) => p.text === text);
    if (pi >= 0) {
      this.pending[pi].el.remove();
      this.pending.splice(pi, 1);
    }
    this.list.append(this.userBubble(text, images));
    this.running = true;
    this.empty.hidden = true;
    if (this.live) this.setTyping('O‘ylayapti…');
  }

  userBubble(text, images, sending = false) {
    return h(
      'div',
      { class: `cx-msg cx-user ${sending ? 'sending' : ''}` },
      images.length > 0 && h('div', { class: 'cx-user-imgs' }, images.map((src) => h('img', { class: 'cx-img', src, alt: 'rasm' }))),
      text && h('div', { class: 'cx-bubble' }, text),
    );
  }

  /* ---------------- tool cards ---------------- */

  addTool(b) {
    if (this.blocks.has(b.id)) return;
    // Questions and plans are shown by their own cards (control requests).
    if (b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode') return;
    const { verb, detail } = toolSummary(b.name, b.input);
    const status = h('span', { class: 'cx-tool-state run' });
    const body = h('div', { class: 'cx-tool-body' });
    const head = h(
      'button',
      { class: 'cx-tool-head', type: 'button', onclick: () => card.classList.toggle('open') },
      h('span', { class: 'cx-tool-ic' }, icon(TOOL_ICON[b.name] || 'cog', 14)),
      h('span', { class: 'cx-tool-verb' }, verb),
      detail && h('span', { class: `cx-tool-detail ${b.name === 'Bash' && !b.input?.description ? 'mono' : ''}` }, detail),
      h('span', { class: 'grow' }),
      status,
      h('span', { class: 'cx-tool-chev' }, icon('chevronDown', 14)),
    );
    const card = h('div', { class: `cx-tool tool-${b.name}` }, head, body);
    const t = { id: b.id, name: b.name, input: b.input || {}, card, body, status, result: null };
    this.blocks.set(b.id, t);
    this.renderToolBody(t);
    // To-do lists are meant to be read: open by default. Edits open once done
    // (while Claude asks for permission the card below shows the same diff).
    if (b.name === 'TodoWrite') card.classList.add('open');
    this.list.append(card);
  }

  onToolResult(r, extra) {
    const t = this.blocks.get(r.tool_use_id);
    if (!t) return;
    t.result = { ...resultParts(r.content), error: !!r.is_error, extra };
    t.status.className = `cx-tool-state ${r.is_error ? 'err' : 'ok'}`;
    clear(t.status, icon(r.is_error ? 'x' : 'check', 12));
    if (r.is_error) t.card.classList.add('failed');
    this.renderToolBody(t);
    if (t.result.images.length || (!r.is_error && (t.name === 'Edit' || t.name === 'MultiEdit'))) t.card.classList.add('open');
  }

  renderToolBody(t) {
    const { name, input, result } = t;
    const parts = [];
    if (name === 'Bash') {
      parts.push(h('div', { class: 'cx-cmd mono' }, h('span', { class: 'cx-prompt' }, '$'), input.command || ''));
    } else if (name === 'Edit') {
      parts.push(diffView(input.old_string, input.new_string));
    } else if (name === 'MultiEdit') {
      for (const e of input.edits || []) parts.push(diffView(e.old_string, e.new_string));
    } else if (name === 'Write') {
      parts.push(pre(String(input.content || '').split('\n').slice(0, 60).join('\n') + (String(input.content || '').split('\n').length > 60 ? '\n…' : ''), 'clip'));
    } else if (name === 'TodoWrite') {
      parts.push(
        h(
          'div',
          { class: 'cx-todos' },
          (input.todos || []).map((td) =>
            h('div', { class: `cx-todo ${td.status}` }, h('span', { class: 'cx-todo-box' }, td.status === 'completed' ? icon('check', 11) : null), td.status === 'in_progress' ? td.activeForm || td.content : td.content),
          ),
        ),
      );
    } else if (name === 'Task' || name === 'Agent') {
      if (input.prompt) parts.push(h('div', { class: 'cx-sub-prompt' }, short(input.prompt, 600)));
      t.subEl = h('div', { class: 'cx-sub-log' });
      parts.push(t.subEl);
    } else if (!['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'].includes(name)) {
      const json = JSON.stringify(input, null, 2);
      if (json && json !== '{}') parts.push(pre(json, 'clip'));
    }
    if (result) {
      if (result.images.length) parts.push(h('div', { class: 'cx-result-imgs' }, result.images.map((src) => h('img', { class: 'cx-img', src, alt: 'rasm' }))));
      const text = result.text || '';
      if (text.trim() && !(name === 'Edit' || name === 'MultiEdit' || name === 'Write' || name === 'TodoWrite') || result.error) {
        parts.push(pre(text.length > 20000 ? `${text.slice(0, 20000)}\n… (${text.length - 20000} belgi qisqartirildi)` : text, `out ${result.error ? 'err' : ''}`));
      }
    }
    clear(t.body, parts);
  }

  /** Subagent (Task) traffic: a short running log inside its card. */
  onSubagent(ev) {
    const t = this.blocks.get(ev.parent_tool_use_id);
    if (!t?.subEl) return;
    const content = ev.message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (b.type === 'tool_use') {
        const { verb, detail } = toolSummary(b.name, b.input);
        t.subEl.append(h('div', { class: 'cx-sub-line' }, icon(TOOL_ICON[b.name] || 'cog', 12), h('b', null, verb), h('span', null, detail)));
        if (t.subEl.childElementCount > 40) t.subEl.firstElementChild.remove();
        if (!t.countEl) {
          t.countEl = h('span', { class: 'cx-tool-count' });
          t.card.querySelector('.cx-tool-head .grow').before(t.countEl);
        }
        t.subSteps = (t.subSteps || 0) + 1;
        t.countEl.textContent = `${t.subSteps} qadam`;
      }
    }
  }

  /* ---------------- permission requests and questions ---------------- */

  onControlRequest(ev) {
    const req = ev.request || {};
    if (req.subtype !== 'can_use_tool') return;
    const id = ev.request_id;
    if (this.requests.has(id)) return;
    let card;
    if (req.tool_name === 'AskUserQuestion') card = this.questionCard(id, req);
    else if (req.tool_name === 'ExitPlanMode') card = this.planCard(id, req);
    else card = this.permissionCard(id, req);
    this.requests.set(id, { card, req });
    this.list.append(card);
    this.empty.hidden = true;
    if (this.answered.has(id)) this.closeRequest(id, null);
    else {
      this.waiting = { kind: req.tool_name === 'AskUserQuestion' ? 'question' : 'permission', tool: req.tool_name, t: Date.now() };
      this.setTyping(null);
      if (this.live) this.session.chatAlert?.(this, 'wait', this.waitText());
    }
  }

  waitText() {
    if (!this.waiting) return '';
    if (this.waiting.kind === 'question') return 'savolingizga javob kutyapti';
    if (this.waiting.tool === 'ExitPlanMode') return 'rejani tasdiqlashingizni kutyapti';
    return `${this.waiting.tool} uchun ruxsat so‘rayapti`;
  }

  permissionCard(id, req) {
    const { verb, detail } = toolSummary(req.tool_name, req.input);
    const input = req.input || {};
    let preview = null;
    if (req.tool_name === 'Bash') preview = h('div', { class: 'cx-cmd mono' }, h('span', { class: 'cx-prompt' }, '$'), input.command || '');
    else if (req.tool_name === 'Edit') preview = diffView(input.old_string, input.new_string);
    else if (req.tool_name === 'Write') preview = pre(String(input.content || '').split('\n').slice(0, 30).join('\n'), 'clip');
    else if (Object.keys(input).length) preview = pre(JSON.stringify(input, null, 2), 'clip');
    const suggestions = Array.isArray(req.permission_suggestions) ? req.permission_suggestions : [];
    const allow = (always) =>
      this.answer(id, {
        behavior: 'allow',
        updatedInput: input,
        ...(always && suggestions.length ? { updatedPermissions: suggestions } : {}),
      });
    return h(
      'div',
      { class: 'cx-card cx-card-perm' },
      h('div', { class: 'cx-card-title' }, icon('shield', 16), h('span', null, `Claude ruxsat so‘rayapti: `, h('b', null, verb))),
      detail && h('div', { class: 'cx-card-detail mono' }, detail),
      req.description && req.description !== detail && h('div', { class: 'cx-card-note' }, req.description),
      preview,
      h(
        'div',
        { class: 'cx-card-actions' },
        h('button', { class: 'cx-btn primary', type: 'button', onclick: () => allow(false) }, icon('check', 14), 'Ruxsat berish'),
        suggestions.length > 0 && h('button', { class: 'cx-btn', type: 'button', 'data-tip': 'Shunga o‘xshashlarni boshqa so‘ramaydi', onclick: () => allow(true) }, 'Doim ruxsat'),
        h('button', { class: 'cx-btn ghost', type: 'button', onclick: () => this.answer(id, { behavior: 'deny', message: 'Foydalanuvchi rad etdi. Boshqa yo‘l bilan davom eting yoki nima qilishni so‘rang.' }) }, icon('x', 14), 'Rad etish'),
      ),
    );
  }

  questionCard(id, req) {
    const input = req.input || {};
    const questions = Array.isArray(input.questions) ? input.questions : [];
    const answers = {};
    const sendBtn = h('button', { class: 'cx-btn primary', type: 'button', disabled: true }, icon('check', 14), 'Javob berish');
    const ready = () => (sendBtn.disabled = questions.some((q) => !answers[q.question]));
    const blocks = questions.map((q) => {
      const chosen = new Set();
      const other = h('input', { class: 'cx-other', type: 'text', placeholder: 'Boshqa javob…' });
      const opts = (q.options || []).map((o) =>
        h(
          'button',
          {
            class: 'cx-opt',
            type: 'button',
            onclick: (e) => {
              const b = e.currentTarget;
              if (q.multiSelect) {
                if (chosen.has(o.label)) chosen.delete(o.label);
                else chosen.add(o.label);
                b.classList.toggle('on', chosen.has(o.label));
                answers[q.question] = [...chosen].join(', ');
              } else {
                for (const x of b.parentElement.children) x.classList.remove('on');
                b.classList.add('on');
                other.value = '';
                answers[q.question] = o.label;
              }
              ready();
            },
          },
          h('span', { class: 'cx-opt-label' }, o.label),
          o.description && h('span', { class: 'cx-opt-desc' }, o.description),
        ),
      );
      other.addEventListener('input', () => {
        if (other.value.trim()) {
          for (const b of opts) b.classList.remove('on');
          chosen.clear();
          answers[q.question] = other.value.trim();
        } else delete answers[q.question];
        ready();
      });
      return h('div', { class: 'cx-q' }, q.header && h('div', { class: 'cx-q-head' }, q.header), h('div', { class: 'cx-q-text' }, q.question), h('div', { class: 'cx-opts' }, opts), other);
    });
    sendBtn.addEventListener('click', () => this.answer(id, { behavior: 'allow', updatedInput: { ...input, answers } }, answers));
    return h(
      'div',
      { class: 'cx-card cx-card-ask' },
      h('div', { class: 'cx-card-title' }, icon('info', 16), h('span', null, 'Claude sizdan so‘rayapti')),
      blocks,
      h('div', { class: 'cx-card-actions' }, sendBtn, h('button', { class: 'cx-btn ghost', type: 'button', onclick: () => this.answer(id, { behavior: 'deny', message: 'Foydalanuvchi savolga javob bermadi.' }) }, 'O‘tkazib yuborish')),
    );
  }

  planCard(id, req) {
    const plan = req.input?.plan || '';
    return h(
      'div',
      { class: 'cx-card cx-card-plan' },
      h('div', { class: 'cx-card-title' }, icon('filter', 16), h('span', null, 'Claude reja tuzdi')),
      h('div', { class: 'cx-md cx-plan' }, markdownEl(plan)),
      h(
        'div',
        { class: 'cx-card-actions' },
        h('button', { class: 'cx-btn primary', type: 'button', onclick: () => this.answer(id, { behavior: 'allow', updatedInput: req.input || {} }) }, icon('check', 14), 'Rejani tasdiqlash'),
        h('button', { class: 'cx-btn ghost', type: 'button', onclick: () => this.answer(id, { behavior: 'deny', message: 'Foydalanuvchi rejani rad etdi. Rejani qayta ko‘rib chiqing yoki nima o‘zgartirish kerakligini so‘rang.' }) }, 'Rad etish'),
      ),
    );
  }

  async answer(id, response, answers = null) {
    const r = this.requests.get(id);
    if (!r || r.done) return;
    r.card.classList.add('busy');
    try {
      await call('chat:send', this.session.id, this.chatId, { type: 'control_response', response: { subtype: 'success', request_id: id, response } }, { start: false });
      this.closeRequest(id, response, answers);
    } catch (err) {
      r.card.classList.remove('busy');
      toast(`Javob yuborilmadi: ${err.message}`, 'err', 5000);
    }
  }

  markAnswered(id, response) {
    this.answered.add(id);
    if (this.requests.has(id)) this.closeRequest(id, response);
  }

  /** A request card after the answer: one quiet line. */
  closeRequest(id, response, answers = null) {
    const r = this.requests.get(id);
    if (!r || r.done) return;
    r.done = true;
    const req = r.req;
    const allowed = response?.behavior === 'allow';
    let text;
    if (response?.cancelled) text = 'So‘rov bekor qilindi';
    else if (req.tool_name === 'AskUserQuestion') {
      const a = answers || response?.updatedInput?.answers;
      text = allowed && a ? `Javob: ${Object.values(a).join(' · ')}` : 'Savol o‘tkazib yuborildi';
    } else if (req.tool_name === 'ExitPlanMode') text = allowed ? 'Reja tasdiqlandi' : 'Reja rad etildi';
    else text = `${toolSummary(req.tool_name, req.input).verb}: ${allowed ? 'ruxsat berildi' : response ? 'rad etildi' : 'javob berildi'}`;
    const plan = req.tool_name === 'ExitPlanMode' && req.input?.plan;
    r.card.replaceWith(
      plan
        ? h('details', { class: 'cx-think' }, h('summary', null, icon(allowed ? 'check' : 'x', 13), text), h('div', { class: 'cx-md' }, markdownEl(req.input.plan)))
        : h('div', { class: `cx-note ${allowed ? 'ok' : 'muted'}` }, icon(allowed ? 'check' : 'x', 13), text),
    );
    if (this.waiting) {
      this.waiting = null;
      if (this.live && this.running) this.setTyping('Davom etyapti…');
    }
    this.renderState();
  }

  /* ---------------- turn end, exit ---------------- */

  onResult(ev) {
    this.running = false;
    this.lastResult = ev;
    this.setTyping(null);
    // Any card still open belonged to that turn.
    for (const [id, r] of this.requests) if (!r.done) this.closeRequest(id, { cancelled: true });
    this.waiting = null;
    if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
      const why = ev.subtype === 'error_max_turns' ? 'qadamlar chegarasiga yetdi' : ev.result || ev.subtype || 'xato';
      this.note(`Claude to‘xtadi: ${short(why, 300)}`, 'err');
    }
    if (this.live) this.session.chatAlert?.(this, 'done', 'javob tayyor');
    this.renderFoot();
  }

  onExit(ev) {
    const wasRunning = this.running;
    this.running = false;
    this.setTyping(null);
    for (const [id, r] of this.requests) if (!r.done) this.closeRequest(id, { cancelled: true });
    this.waiting = null;
    if (ev.stopped) this.note('Claude to‘xtatildi. Yangi xabar yozsangiz, suhbat davom etadi.', 'muted');
    else if (ev.code && ev.code !== 0) {
      const n = this.note(`Claude jarayoni yopildi (kod ${ev.code}).`, 'err');
      if (this.live) {
        call('chat:errors', this.session.id, this.chatId)
          .then((t) => t.trim() && n.append(h('pre', { class: 'cx-pre err clip' }, t.trim().split('\n').slice(-12).join('\n'))))
          .catch(() => {});
      }
    } else if (wasRunning) this.note('Claude jarayoni yopildi. Yangi xabar uni qayta ishga tushiradi.', 'muted');
  }

  note(text, tone = 'info') {
    const el = h('div', { class: `cx-note ${tone}` }, icon(tone === 'err' ? 'alert' : 'info', 13), h('span', null, text));
    this.list.append(el);
    return el;
  }

  setTyping(text) {
    this.typingText = text;
    this.renderState();
  }

  /* ---------------- sending ---------------- */

  onKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
      e.preventDefault();
      this.submit();
    } else if (e.key === 'Escape' && this.running) {
      e.preventDefault();
      this.interrupt();
    }
  }

  onSendButton() {
    if (this.running && !this.input.value.trim() && !this.attachments.length) this.interrupt();
    else this.submit();
  }

  async submit() {
    const text = this.input.value.trim();
    const images = this.attachments.slice();
    if (!text && !images.length) return;
    if (this.session.state.state !== 'ready') {
      toast('Server bilan aloqa yo‘q', 'err');
      return;
    }
    const content = [
      ...images.map((a) => ({ type: 'image', source: { type: 'base64', media_type: a.media_type, data: a.data } })),
      ...(text ? [{ type: 'text', text }] : []),
    ];
    const bubble = this.userBubble(text, images.map((a) => a.url), true);
    this.list.append(bubble);
    this.empty.hidden = true;
    this.pending.push({ text, el: bubble });
    this.input.value = '';
    this.attachments = [];
    this.autosize();
    this.renderThumbs();
    this.running = true;
    this.setTyping(this.meta.runs ? 'Yuborilyapti…' : 'Claude ishga tushyapti…');
    this.scrollToEnd(true);
    try {
      await call('chat:send', this.session.id, this.chatId, { type: 'user', message: { role: 'user', content } });
      this.meta.runs = this.meta.runs || 1;
      if (!this.title) {
        this.title = short(text || 'Rasm', 80);
        this.session.renderShellTabs();
      }
    } catch (err) {
      bubble.classList.add('failed');
      bubble.append(h('div', { class: 'cx-fail' }, icon('alert', 13), `Yuborilmadi: ${err.message}`));
      this.pending = this.pending.filter((p) => p.el !== bubble);
      this.running = false;
      this.setTyping(null);
      // Give the text back so nothing typed is lost.
      if (!this.input.value) {
        this.input.value = text;
        this.attachments = images;
        this.autosize();
        this.renderThumbs();
      }
    }
  }

  async interrupt() {
    try {
      await call('chat:send', this.session.id, this.chatId, { type: 'control_request', request_id: rid(), request: { subtype: 'interrupt' } }, { start: false });
      this.setTyping('To‘xtatilyapti…');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async control(request) {
    if (!(await call('chat:alive', this.session.id, this.chatId).catch(() => false))) return false;
    await call('chat:send', this.session.id, this.chatId, { type: 'control_request', request_id: rid(), request }, { start: false });
    return true;
  }

  /* ---------------- attachments ---------------- */

  onPaste(e) {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [...(dt.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) {
      // Copied files (not an image): upload them and type the paths.
      const paths = [...(dt.files || [])].map((f) => pathForFile(f)).filter(Boolean);
      if (paths.length && !dt.getData('text/plain')) {
        e.preventDefault();
        this.uploadPaths(paths);
      }
      return;
    }
    e.preventDefault();
    this.addFiles(files);
  }

  async addFiles(files) {
    this.fileInput.value = '';
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      try {
        this.attachments.push(await fileToImage(f));
      } catch (err) {
        toast(err.message, 'err');
      }
    }
    if (this.attachments.length > 20) {
      this.attachments = this.attachments.slice(0, 20);
      toast('Bir xabarda ko‘pi bilan 20 ta rasm', 'info');
    }
    this.renderThumbs();
    this.input.focus();
  }

  /** Other files: to ~/.pult/uploads on the server, paths into the message. */
  async uploadPaths(paths) {
    if (!paths.length || this.session.state.state !== 'ready') return;
    try {
      const dir = await call('term:uploadDir', this.session.id);
      const jobId = await call('xfer:upload', this.session.id, paths, dir, { quiet: true });
      const remote = paths.map((p) => posix.join(dir, p.split(/[\\/]/).pop()));
      this.session.app.whenUploaded(jobId, () => {
        this.write(remote.join(' '));
        toast(remote.length === 1 ? `Serverga yuklandi: ${remote[0]}` : `${remote.length} ta fayl serverga yuklandi`, 'ok', 2500);
      });
    } catch (err) {
      toast(err.message, 'err', 5000);
    }
  }

  renderThumbs() {
    this.thumbs.hidden = !this.attachments.length;
    clear(
      this.thumbs,
      this.attachments.map((a, k) =>
        h(
          'div',
          { class: 'cx-thumb' },
          h('img', { src: a.url, alt: a.name, onclick: () => openLightbox(a.url) }),
          h('button', {
            class: 'cx-thumb-x',
            type: 'button',
            'aria-label': 'Olib tashlash',
            onclick: () => {
              this.attachments.splice(k, 1);
              this.renderThumbs();
            },
          }, icon('x', 11)),
        ),
      ),
    );
    this.renderComposer();
  }

  autosize() {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, Math.max(120, this.el.clientHeight * 0.4))}px`;
    this.renderComposer();
  }

  /* ---------------- model and permission mode ---------------- */

  openModeMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    menu(
      r.left,
      r.top - 8 - 4 * 40,
      CHAT_MODES.map((m) => ({ label: m.label, hint: m.hint, icon: m.id === this.mode ? 'check' : m.icon, onClick: () => this.setMode(m.id) })),
    );
  }

  openModelMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    const cur = this.meta.model || null;
    menu(
      r.left - 120,
      r.top - 8 - 4 * 40,
      CHAT_MODELS.map((m) => ({ label: m.label, hint: m.hint, icon: (m.id || null) === cur ? 'check' : 'spark', onClick: () => this.setModel(m.id) })),
    );
  }

  async setMode(mode) {
    this.mode = mode;
    this.renderComposer();
    try {
      await call('chat:update', this.session.id, this.chatId, { mode });
      this.meta.mode = mode;
      await this.control({ subtype: 'set_permission_mode', mode });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async setModel(model) {
    this.meta.model = model;
    this.model = model;
    this.renderComposer();
    try {
      await call('chat:update', this.session.id, this.chatId, { model });
      if (model) await this.control({ subtype: 'set_model', model });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  /* ---------------- rendering ---------------- */

  renderComposer() {
    const m = CHAT_MODES.find((x) => x.id === this.mode) || { label: MODE_LABEL[this.mode] || this.mode, icon: 'shield' };
    clear(this.modeBtn, icon(m.icon || 'shield', 13), h('span', null, m.label), icon('chevronDown', 11));
    this.modeBtn.classList.toggle('warn', this.mode === 'bypassPermissions');
    clear(this.modelBtn, h('span', null, modelLabel(this.meta.model || this.model)), icon('chevronDown', 11));
    const stop = this.running && !this.input.value.trim() && !this.attachments.length;
    clear(this.sendBtn, stop ? h('span', { class: 'cx-stop-sq' }) : icon('arrowUp', 18));
    this.sendBtn.classList.toggle('stop', stop);
    this.sendBtn.setAttribute('aria-label', stop ? 'To‘xtatish (Esc)' : 'Yuborish (Enter)');
    this.sendBtn.dataset.tip = stop ? 'To‘xtatish · Esc' : 'Yuborish · Enter';
    this.sendBtn.disabled = !stop && !this.input.value.trim() && !this.attachments.length;
  }

  renderFoot() {
    const cwd = this.init?.cwd || this.meta.cwd || '';
    const r = this.lastResult;
    const bits = [h('span', { class: 'mono', 'data-tip': cwd }, icon('folder', 12), short(cwd.replace(/^\/(root|home\/[^/]+)(?=\/|$)/, '~'), 48))];
    if (r?.total_cost_usd != null && r.total_cost_usd > 0) bits.push(h('span', { 'data-tip': 'Oxirgi javob narxi (API hisobida)' }, `$${r.total_cost_usd.toFixed(3)}`));
    bits.push(h('span', { class: 'grow' }));
    bits.push(h('span', { class: 'cx-foot-hint' }, 'Enter — yuborish · Shift+Enter — yangi qator'));
    clear(this.foot, bits);
  }

  renderState() {
    const text = this.waiting ? null : this.running ? this.typingText || 'O‘ylayapti…' : null;
    this.typing.hidden = !text;
    if (text) this.typing.querySelector('.cx-typing-text').textContent = text;
    this.renderComposer();
    this.session.renderChatState?.(this);
  }

  /** For the tab strip: 'work' | 'wait' | 'done' | null. */
  chatState() {
    if (this.waiting) return { state: 'wait', message: this.waitText(), t: this.waiting.t };
    if (this.running) return { state: 'work' };
    if (this.lastResult) return { state: 'done' };
    return null;
  }

  scrollToEnd(force = false) {
    if (!force && !this.stick) return;
    requestAnimationFrame(() => {
      this.scroller.scrollTop = this.scroller.scrollHeight;
    });
  }

  /** "Terminalda ochish": the same session in the classic TUI. */
  terminalCommand(claude = 'claude') {
    const sid = this.init?.session_id || this.meta.sid;
    return `cd -- ${shellQuote(this.meta.cwd || '~')} && ${claude} --resume ${sid}`;
  }
}

function markdownEl(text) {
  const d = document.createElement('div');
  d.innerHTML = markdown(text);
  return d;
}

export { codeBlock, esc, baseName };
