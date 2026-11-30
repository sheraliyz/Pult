'use strict';

// Claude Code as a chat window (the desktop-app look) instead of a terminal.
//
// Claude Code runs on the server in stream-json mode under a small detached
// runner (~/.pult/bin/claude-chat), one folder per chat in ~/.pult/chats/<id>:
//   in.jsonl   what Pult sends (user messages, permission answers, interrupt…)
//   out.jsonl  everything Claude Code prints, one JSON object per line
//   meta.json  title, working folder, Claude session id, model
//   pid        the runner's process group while it runs
// The runner keeps going while Pult is closed or the link is down (like a
// tmux session); reattaching replays out.jsonl and follows it live.

const { EventEmitter } = require('events');
const crypto = require('crypto');
const posix = require('path').posix;

const RUNNER_VERSION = 1;
const REL = { runner: '.pult/bin/claude-chat', chats: '.pult/chats' };

const RUNNER = `#!/bin/sh
# pult-chat v${RUNNER_VERSION}
# Pult: Claude Code chat runner (https://github.com/sheraliyz/pult). Feeds
# in.jsonl (from byte $2) to Claude Code in stream-json mode and appends what
# it prints to out.jsonl. Started detached (setsid), so the chat goes on while
# Pult is disconnected. Pult -> chat -> close stops it.
d=$1; off=$2; cwd=$3; shift 3
cd "$d" || exit 1
echo $$ > pid
rm -f in.fifo; mkfifo in.fifo || exit 1
tail -c +$((off + 1)) -F in.jsonl > in.fifo 2>/dev/null &
T=$!
cd "$cwd" 2>/dev/null || cd "$HOME"
"$@" < "$d/in.fifo" >> "$d/out.jsonl" 2>> "$d/err.log"
c=$?
kill $T 2>/dev/null
rm -f "$d/in.fifo" "$d/pid"
printf '{"type":"pult_exit","code":%s,"t":%s}\\n' "$c" "$(date +%s)" >> "$d/out.jsonl"
`;

// Installers put the binaries here; \`sh -c\` over SSH does not read the profile.
const PATH_SETUP = [
  'P="$HOME/.local/bin:$HOME/bin:$HOME/.claude/local:$HOME/.npm-global/bin:$HOME/.bun/bin:$HOME/.volta/bin:/usr/local/bin:/opt/homebrew/bin"',
  'for x in "$HOME"/.nvm/versions/node/*/bin; do [ -d "$x" ] && P="$P:$x"; done',
  'export PATH="$P:$PATH"',
].join('; ');

// History replay skips what only matters live: token-by-token text and big
// bookkeeping lines (the skill list alone is ~100 KB each time it changes).
const HISTORY_SKIP = ['"type":"stream_event"', '"subtype":"commands_changed"', '"subtype":"thinking_tokens"'];

const MODES = new Set(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto', 'dontAsk']);
const ID_RE = /^[\w-]{6,64}$/;

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const call = (fn) => new Promise((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v))));

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** A model alias or full id as one safe word ("opus", "claude-sonnet-5-5"). */
const cleanModel = (m) => (/^[\w.:[\]-]{1,80}$/.test(String(m || '')) ? String(m) : null);

/** The command line the runner starts: Claude Code speaking JSON on stdin/stdout. */
function claudeArgs(claude, meta, fresh) {
  const a = [
    claude || 'claude',
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--replay-user-messages',
    '--permission-prompt-tool', 'stdio',
  ];
  a.push(fresh ? '--session-id' : '--resume', meta.sid);
  const model = cleanModel(meta.model);
  if (model) a.push('--model', model);
  // "default" is passed only when chosen in the chat: otherwise the server's own
  // Claude settings (permissions.defaultMode) decide, as in the terminal.
  if (MODES.has(meta.mode) && (meta.mode !== 'default' || meta.modeSet)) a.push('--permission-mode', meta.mode);
  return a;
}

/** `ls`-style listing of the chats: "<alive 0|1>\t<out.jsonl bytes>\t<meta.json>" per line. */
const LIST_SCRIPT = [
  `for d in "$HOME/${REL.chats}"/*/; do`,
  '  [ -f "$d/meta.json" ] || continue',
  '  a=0; if [ -f "$d/pid" ] && kill -0 "$(cat "$d/pid")" 2>/dev/null; then a=1; fi',
  '  s=$(wc -c < "$d/out.jsonl" 2>/dev/null || echo 0)',
  '  printf "%s\\t%s\\t" "$a" "$s"; tr -d "\\n" < "$d/meta.json"; echo',
  'done; true',
].join('\n');

class ChatHub extends EventEmitter {
  /** conn: Connection; claudePath: () => the claude binary found by AgentWatch (or null). */
  constructor(conn, { claudePath = () => null, claudeCmd = () => null } = {}) {
    super();
    this.conn = conn;
    this.claudePath = claudePath;
    this.claudeCmd = claudeCmd;
    this.runnerReady = false;
    this.followers = new Map(); // chat id -> { close }
    this.onState = (s) => {
      if (s.state !== 'ready') this.runnerReady = false;
    };
    conn.on('state', this.onState);
  }

  dispose() {
    this.conn.off('state', this.onState);
    for (const f of this.followers.values()) f.close();
    this.followers.clear();
  }

  async home() {
    if (this.conn.home) return this.conn.home;
    const sftp = await this.conn.sftp();
    return call((cb) => sftp.realpath('.', cb));
  }

  async dir(id) {
    if (!ID_RE.test(String(id))) throw new Error('Chat topilmadi');
    return posix.join(await this.home(), REL.chats, id);
  }

  /** Put the runner script on the server (once per connection, rewritten when Pult ships a new one). */
  async ensureRunner() {
    if (this.runnerReady) return;
    const r = await this.conn.exec(`sed -n 's/^# pult-chat v\\([0-9][0-9]*\\).*/\\1/p' "$HOME/${REL.runner}" 2>/dev/null; true`);
    if (Number(r.stdout.trim()) !== RUNNER_VERSION) {
      const sftp = await this.conn.sftp();
      const home = await this.home();
      await mkdirp(sftp, posix.join(home, '.pult/bin'));
      const file = posix.join(home, REL.runner);
      await call((cb) => sftp.writeFile(file, RUNNER, cb));
      await call((cb) => sftp.chmod(file, 0o755, cb)).catch(() => {});
    }
    this.runnerReady = true;
  }

  async readMeta(id) {
    const sftp = await this.conn.sftp();
    const file = posix.join(await this.dir(id), 'meta.json');
    const text = await call((cb) => sftp.readFile(file, 'utf8', cb));
    return JSON.parse(text);
  }

  async writeMeta(id, meta) {
    const sftp = await this.conn.sftp();
    const file = posix.join(await this.dir(id), 'meta.json');
    await call((cb) => sftp.writeFile(file, JSON.stringify(meta), cb));
  }

  /** Every chat on this server, newest first: { id, title, cwd, model, mode, alive, size, created, updated }. */
  async list() {
    const r = await this.conn.exec(LIST_SCRIPT, 20000);
    const out = [];
    for (const line of r.stdout.split('\n')) {
      const m = line.match(/^([01])\t(\d+)\t(\{.*\})$/);
      if (!m) continue;
      try {
        const meta = JSON.parse(m[3]);
        if (!ID_RE.test(String(meta.id))) continue;
        out.push({ ...meta, alive: m[1] === '1', size: Number(m[2]) });
      } catch {
        // a half-written meta.json: skip it
      }
    }
    return out.sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0));
  }

  /** A new chat in `cwd` (not started yet: the first message starts Claude). */
  async create({ cwd = null, model = null, mode = 'default', title = '' } = {}) {
    const sftp = await this.conn.sftp();
    const home = await this.home();
    const id = `${stamp()}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = posix.join(home, REL.chats, id);
    await mkdirp(sftp, dir);
    const now = Date.now();
    const meta = {
      id,
      sid: crypto.randomUUID(),
      title: String(title || '').slice(0, 200),
      cwd: cwd || home,
      model: cleanModel(model),
      mode: MODES.has(mode) ? mode : 'default',
      runs: 0,
      open: true,
      created: now,
      updated: now,
    };
    await call((cb) => sftp.writeFile(posix.join(dir, 'in.jsonl'), '', cb));
    await call((cb) => sftp.writeFile(posix.join(dir, 'out.jsonl'), '', cb));
    await this.writeMeta(id, meta);
    return { ...meta, alive: false, size: 0 };
  }

  async alive(id) {
    const dir = await this.dir(id);
    const r = await this.conn.exec(`[ -f ${shq(dir + '/pid')} ] && kill -0 "$(cat ${shq(dir + '/pid')})" 2>/dev/null && echo 1 || echo 0`);
    return r.stdout.trim() === '1';
  }

  /** Start (or resume) Claude for this chat. Input already in in.jsonl is not replayed. */
  async start(id) {
    await this.ensureRunner();
    const dir = await this.dir(id);
    const meta = await this.readMeta(id);
    const fresh = !meta.runs;
    const claude = this.claudeCmd() || this.claudePath() || 'claude';
    const args = claudeArgs(claude, meta, fresh).map(shq).join(' ');
    // The offset is taken before the runner is backgrounded, so a message
    // appended right after this returns is never missed.
    const script = [
      PATH_SETUP,
      `d=${shq(dir)}`,
      'cd "$d" || exit 1',
      ': >> in.jsonl; : >> out.jsonl',
      'off=$(wc -c < in.jsonl | tr -d " ")',
      `command -v ${shq(claude)} >/dev/null 2>&1 || { echo NOCLAUDE; exit 0; }`,
      `setsid nohup sh "$HOME/${REL.runner}" "$d" "$off" ${shq(meta.cwd || '.')} ${args} >/dev/null 2>&1 </dev/null &`,
      'echo STARTED',
    ].join('\n');
    const r = await this.conn.exec(script, 20000);
    if (r.stdout.includes('NOCLAUDE')) {
      throw Object.assign(new Error('Serverda Claude Code topilmadi (claude buyrug‘i yo‘q). Sozlamalar → AI agentlar → «Claude buyrug‘i».'), { code: 'NO_CLAUDE' });
    }
    if (!r.stdout.includes('STARTED')) throw new Error(`Claude ishga tushmadi: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    meta.runs = (meta.runs || 0) + 1;
    meta.open = true;
    meta.updated = Date.now();
    await this.writeMeta(id, meta);
  }

  /** Append one JSON line to in.jsonl (starting Claude first when it is not running). */
  async send(id, obj, { start = true } = {}) {
    if (start && !(await this.alive(id))) await this.start(id);
    const dir = await this.dir(id);
    const sftp = await this.conn.sftp();
    const line = `${JSON.stringify(obj)}\n`;
    await call((cb) => sftp.writeFile(posix.join(dir, 'in.jsonl'), line, { flag: 'a' }, cb));
    if (obj?.type === 'user') this.touch(id, obj).catch(() => {});
  }

  /** Title from the first message; `updated` for the history list. */
  async touch(id, userMsg) {
    const meta = await this.readMeta(id);
    if (!meta.title) {
      const content = userMsg?.message?.content;
      const text = typeof content === 'string' ? content : (content || []).filter((c) => c.type === 'text').map((c) => c.text).join(' ');
      meta.title = text.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Rasm';
    }
    meta.updated = Date.now();
    await this.writeMeta(id, meta);
  }

  async update(id, patch) {
    const meta = await this.readMeta(id);
    if ('title' in patch) meta.title = String(patch.title || '').slice(0, 200);
    if ('model' in patch) meta.model = cleanModel(patch.model);
    if ('mode' in patch && MODES.has(patch.mode)) {
      meta.mode = patch.mode;
      meta.modeSet = true;
    }
    if ('open' in patch) meta.open = !!patch.open;
    if ('cwd' in patch && !meta.runs) meta.cwd = String(patch.cwd || '') || meta.cwd;
    await this.writeMeta(id, meta);
    return meta;
  }

  /** Stop Claude (the whole process group) and note it in out.jsonl. */
  async stop(id) {
    const dir = await this.dir(id);
    const q = shq(dir);
    await this.conn.exec(
      [
        `cd ${q} || exit 0`,
        'if [ -f pid ]; then p=$(cat pid); kill -TERM -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null; rm -f pid in.fifo;',
        `printf '{"type":"pult_exit","code":143,"t":%s,"stopped":true}\\n' "$(date +%s)" >> out.jsonl; fi; true`,
      ].join('\n'),
    );
  }

  async remove(id) {
    this.unfollow(id);
    await this.stop(id).catch(() => {});
    const dir = await this.dir(id);
    await this.conn.exec(`rm -rf -- ${shq(dir)}`, 30000);
  }

  /**
   * Replay the chat and follow it: `onData(text)` gets raw JSON lines (the
   * history first, then a {"type":"pult_live"} line, then live output).
   */
  async follow(id, { onData, onEnd }) {
    this.unfollow(id);
    const dir = await this.dir(id);
    const skip = HISTORY_SKIP.map((p) => `-e ${shq(p)}`).join(' ');
    const script = [
      `cd ${shq(dir)} || exit 1`,
      ': >> out.jsonl',
      'S=$(wc -c < out.jsonl | tr -d " ")',
      `head -c "$S" out.jsonl | grep -v -F ${skip}`,
      `echo '{"type":"pult_live"}'`,
      'exec tail -c +$((S + 1)) -F out.jsonl 2>/dev/null',
    ].join('\n');
    const handle = await this.conn.stream(script, {
      onData,
      onEnd: (code) => {
        if (this.followers.get(id) === handle) this.followers.delete(id);
        onEnd?.(code);
      },
    });
    this.followers.set(id, handle);
    return true;
  }

  unfollow(id) {
    const f = this.followers.get(id);
    if (!f) return;
    this.followers.delete(id);
    f.close();
  }

  /** The tail of err.log, for "Claude stopped" explanations. */
  async errors(id) {
    const dir = await this.dir(id);
    const r = await this.conn.exec(`tail -c 4000 ${shq(dir + '/err.log')} 2>/dev/null; true`);
    return r.stdout;
  }
}

async function mkdirp(sftp, dir) {
  const parts = dir.split('/').filter(Boolean);
  let p = '';
  for (const part of parts) {
    p += `/${part}`;
    const st = await call((cb) => sftp.stat(p, cb)).catch(() => null);
    if (!st) await call((cb) => sftp.mkdir(p, cb)).catch(() => {});
  }
}

module.exports = { ChatHub, claudeArgs, RUNNER, RUNNER_VERSION, HISTORY_SKIP, LIST_SCRIPT, cleanModel };
