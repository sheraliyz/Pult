#!/usr/bin/env node
'use strict';

// A stand-in for `claude -p --input-format stream-json --output-format stream-json`
// used by the mock server (dev/mock-server.js) so the chat view can be built and
// screenshotted without an account. It speaks the same protocol: replays user
// messages, streams text, uses tools, asks for permission and questions over
// control_request, answers interrupt / set_model / set_permission_mode.

const readline = require('readline');
const crypto = require('crypto');

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const SID = arg('--session-id') || arg('--resume') || crypto.randomUUID();
let model = arg('--model') || 'opus';
let mode = arg('--permission-mode') || 'default';
const ROOT = process.env.MOCK_ROOT_STRIP || '';
const cwd = ROOT && process.cwd().startsWith(ROOT) ? process.cwd().slice(ROOT.length) || '/' : process.cwd();
const full = (m) => (/^claude-/.test(m) ? m : `claude-${m}-5-5`);

const out = (o) => process.stdout.write(`${JSON.stringify({ ...o, session_id: SID })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();
let busy = null; // { aborted }
const waiting = new Map(); // request id -> resolve

out({ type: 'system', subtype: 'init', cwd, model: full(model), permissionMode: mode, tools: ['Bash', 'Read', 'Edit', 'Write', 'TodoWrite', 'AskUserQuestion'], slash_commands: ['compact', 'review'] });

let msgN = 0;
async function say(text, turn) {
  const id = `msg_fake_${++msgN}`;
  out({ type: 'stream_event', event: { type: 'message_start', message: { id, role: 'assistant', content: [] } } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  const words = text.split(/(?<=\s)/);
  for (let i = 0; i < words.length; i += 3) {
    if (turn.aborted) return;
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words.slice(i, i + 3).join('') } } });
    await sleep(18);
  }
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'assistant', message: { id, role: 'assistant', model: full(model), content: [{ type: 'text', text }] }, parent_tool_use_id: null });
}

async function tool(name, input, result, turn, { ask = false, isError = false } = {}) {
  if (turn.aborted) return null;
  const id = `toolu_fake_${uuid().slice(0, 8)}`;
  out({ type: 'assistant', message: { id: `msg_fake_${++msgN}`, role: 'assistant', model: full(model), content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null });
  await sleep(250);
  let finalInput = input;
  if (ask) {
    const rid = uuid();
    out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id, description: input.description, permission_suggestions: [{ type: 'addRules', rules: [{ toolName: name }], behavior: 'allow', destination: 'session' }] } });
    const answer = await new Promise((resolve) => waiting.set(rid, resolve));
    if (turn.aborted) return null;
    if (answer?.behavior !== 'allow') {
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'The user rejected this tool use.' }] }, parent_tool_use_id: null });
      return null;
    }
    finalInput = answer.updatedInput || input;
  }
  await sleep(350);
  const content = typeof result === 'function' ? result(finalInput) : result;
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] }, parent_tool_use_id: null });
  return finalInput;
}

const LS = `total 28
drwxr-xr-x 4 demo demo 4096 Nov 30 10:12 .
drwxr-xr-x 4 demo demo 4096 Nov 28 09:01 ..
-rw-r--r-- 1 demo demo   44 Nov 28 09:01 package.json
drwxr-xr-x 2 demo demo 4096 Nov 30 10:12 src`;

const ANSWER = `Tayyor. **API endi sog‘lig‘ini tekshiradigan manzilga ega** va server portni muhitdan oladi.

## Nima o‘zgardi

1. \`src/index.js\` — \`/health\` manzili qo‘shildi: u \`{"ok":true}\` qaytaradi.
2. Port \`PORT\` muhit o‘zgaruvchisidan olinadi, bo‘lmasa \`8080\`.
3. Boshqa xatti-harakat o‘zgarmadi.

\`\`\`js
http.createServer((req, res) => {
  if (req.url === "/health") return res.end('{"ok":true}');
  res.end("ok");
}).listen(process.env.PORT || 8080);
\`\`\`

| Manzil | Javob | Holat |
| --- | --- | --- |
| \`/\` | \`ok\` | o‘zgarmadi |
| \`/health\` | \`{"ok":true}\` | yangi |

Tekshirish uchun: \`curl localhost:8080/health\`. Konteynerni qayta ishga tushirishimni xohlaysizmi?`;

async function demo(turn) {
  await sleep(500);
  await say('Avval loyihani ko‘rib chiqaman.', turn);
  await tool('Bash', { command: 'ls -la ~/apps/api', description: 'Loyiha papkasini ko‘rish' }, LS, turn);
  await tool('Read', { file_path: '/home/demo/apps/api/src/index.js' }, '     1\timport http from "node:http";\n     2\t\n     3\thttp.createServer((req, res) => res.end("ok")).listen(8080);\n', turn);
  await tool(
    'TodoWrite',
    {
      todos: [
        { content: '/health manzilini qo‘shish', status: 'in_progress', activeForm: '/health manzilini qo‘shyapman' },
        { content: 'Portni muhitdan olish', status: 'pending', activeForm: 'Portni sozlayapman' },
        { content: 'Tekshirish', status: 'pending', activeForm: 'Tekshiryapman' },
      ],
    },
    'Todos have been modified successfully.',
    turn,
  );
  const edited = await tool(
    'Edit',
    {
      file_path: '/home/demo/apps/api/src/index.js',
      old_string: 'http.createServer((req, res) => res.end("ok")).listen(8080);',
      new_string: 'http.createServer((req, res) => {\n  if (req.url === "/health") return res.end(\'{"ok":true}\');\n  res.end("ok");\n}).listen(process.env.PORT || 8080);',
    },
    'The file /home/demo/apps/api/src/index.js has been updated.',
    turn,
    { ask: mode === 'default' },
  );
  if (turn.aborted) return;
  if (!edited) {
    await say('Mayli, faylni o‘zgartirmadim. Boshqa yo‘l bilan qilaymi yoki nimani o‘zgartirish kerakligini aytasizmi?', turn);
    return;
  }
  await tool('Bash', { command: 'node --check src/index.js && echo OK', description: 'Sintaksisni tekshirish' }, 'OK', turn);
  await say(ANSWER, turn);
}

async function question(turn) {
  await sleep(400);
  const input = {
    questions: [
      {
        question: 'Qaysi muhitga joylaymiz?',
        header: 'Muhit',
        multiSelect: false,
        options: [
          { label: 'Staging', description: 'Avval sinov serverida tekshiramiz' },
          { label: 'Production', description: 'To‘g‘ridan-to‘g‘ri ishlayotgan serverga' },
        ],
      },
    ],
  };
  const answer = await tool('AskUserQuestion', input, (inp) => `User answered: ${JSON.stringify(inp.answers || {})}`, turn, { ask: true });
  if (!answer || turn.aborted) return;
  const pick = Object.values(answer.answers || {})[0] || '—';
  await say(`Yaxshi, **${pick}** ga joylayman. Avval \`docker compose build\` ni ishga tushiraman.`, turn);
}

async function image(turn, n) {
  await sleep(600);
  await say(`Rasmni ko‘rdim${n > 1 ? ` (${n} ta)` : ''}: to‘q sariq fonda oq **Pult** belgisi — bu ilovaning logotipi. Shu rasm bilan nima qilamiz?`, turn);
}

async function onUser(msg) {
  out({ type: 'user', message: msg.message, parent_tool_use_id: null, uuid: uuid(), isReplay: true });
  const content = msg.message?.content;
  const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content || [];
  const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join(' ');
  const images = parts.filter((p) => p.type === 'image').length;
  const turn = { aborted: false };
  busy = turn;
  const t0 = Date.now();
  try {
    if (images) await image(turn, images);
    else if (/savol|joyla/i.test(text)) await question(turn);
    else await demo(turn);
  } finally {
    if (!turn.aborted) out({ type: 'result', subtype: 'success', is_error: false, duration_ms: Date.now() - t0, total_cost_usd: 0.0421, result: 'done' });
    if (busy === turn) busy = null;
  }
}

const rl = readline.createInterface({ input: process.stdin });
let queue = Promise.resolve();
rl.on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.type === 'user') queue = queue.then(() => onUser(m));
  else if (m.type === 'control_response') {
    out(m); // the real CLI echoes answers back with --replay-user-messages
    const r = waiting.get(m.response?.request_id);
    if (r) {
      waiting.delete(m.response.request_id);
      r(m.response.response);
    }
  } else if (m.type === 'control_request') {
    const req = m.request || {};
    if (req.subtype === 'interrupt') {
      if (busy) {
        busy.aborted = true;
        for (const r of waiting.values()) r(null);
        waiting.clear();
        out({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, parent_tool_use_id: null });
        out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, result: '' });
      }
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: [] } } });
    } else if (req.subtype === 'set_model') {
      model = req.model;
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { model: full(model) } } });
    } else if (req.subtype === 'set_permission_mode') {
      mode = req.mode;
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { mode } } });
    }
  }
});
