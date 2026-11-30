'use strict';

// Checks src/main/chat.js against dev/mock-server.js, where `claude` is
// dev/fake-claude.js and the runner really runs (sh, mkfifo, tail -F):
//   MOCK_ROOT=<dir> node dev/chat-test.js
// Covers: runner install, create/list, first message starts Claude, live
// output, a permission answer, interrupt, stop, history replay without the
// token stream, resume with --resume, remove.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Connection } = require('../src/main/connection');
const { ChatHub, RUNNER_VERSION } = require('../src/main/chat');

const ROOT = process.env.MOCK_ROOT;
if (!ROOT) throw new Error('MOCK_ROOT=<dir> kerak (dev/mock-server.js bilan bir xil)');
const local = (p) => path.join(ROOT, ...p.split('/').filter(Boolean));
const store = { getHostKey: () => null, setHostKey() {}, inOpenSshKnownHosts: () => true, setSecret() {} };
const server = { id: 't', name: 't', host: '127.0.0.1', port: Number(process.env.MOCK_PORT || 2222), username: 'demo', auth: 'password', password: 'demo', persist: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.message}`);
  }
}

/** Follow a chat and collect parsed events. */
function collector(hub, id) {
  const events = [];
  let buf = '';
  const p = hub.follow(id, {
    onData: (t) => {
      buf += t;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) events.push(JSON.parse(line));
      }
    },
  });
  const until = async (pred, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const e = events.find(pred);
      if (e) return e;
      await sleep(100);
    }
    throw new Error(`kutilgan hodisa kelmadi (${events.length} ta hodisa: ${[...new Set(events.map((e) => e.type))].join(', ')})`);
  };
  return { events, until, ready: p };
}

(async () => {
  const conn = new Connection('t', server, { ask: async () => true, store });
  conn.start();
  await conn.whenReady();
  const hub = new ChatHub(conn);
  let chat;

  await test('runner is installed once, with its version line', async () => {
    await hub.ensureRunner();
    const text = fs.readFileSync(local('/home/demo/.pult/bin/claude-chat'), 'utf8');
    assert.ok(text.includes(`# pult-chat v${RUNNER_VERSION}`));
    // (no exec bit needed: it always runs as `sh ~/.pult/bin/claude-chat`)
  });

  await test('create: folder, meta, empty logs; list shows it (not running)', async () => {
    chat = await hub.create({ cwd: '/home/demo/apps/api' });
    assert.match(chat.id, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
    assert.ok(fs.existsSync(local(`/home/demo/.pult/chats/${chat.id}/in.jsonl`)));
    const list = await hub.list();
    const me = list.find((c) => c.id === chat.id);
    assert.ok(me, 'listed');
    assert.strictEqual(me.alive, false);
    assert.strictEqual(me.cwd, '/home/demo/apps/api');
  });

  let c;
  await test('first message starts Claude; replay, tools and a permission request arrive live', async () => {
    c = collector(hub, chat.id);
    await c.ready;
    await c.until((e) => e.type === 'pult_live');
    await hub.send(chat.id, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'health qo‘sh' }] } });
    assert.strictEqual(await hub.alive(chat.id), true);
    const init = await c.until((e) => e.type === 'system' && e.subtype === 'init');
    assert.strictEqual(init.cwd, '/home/demo/apps/api');
    await c.until((e) => e.type === 'user' && e.isReplay);
    await c.until((e) => e.type === 'stream_event');
    await c.until((e) => e.type === 'control_request' && e.request.tool_name === 'Edit');
    const meta = JSON.parse(fs.readFileSync(local(`/home/demo/.pult/chats/${chat.id}/meta.json`), 'utf8'));
    assert.strictEqual(meta.title, 'health qo‘sh');
    assert.strictEqual(meta.runs, 1);
  });

  await test('permission answer goes through; the turn finishes', async () => {
    const req = c.events.find((e) => e.type === 'control_request');
    await hub.send(chat.id, { type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { behavior: 'allow', updatedInput: req.request.input } } }, { start: false });
    await c.until((e) => e.type === 'result', 20000);
    assert.ok(c.events.some((e) => e.type === 'user' && e.message.content?.[0]?.type === 'tool_result' && /updated/.test(e.message.content[0].content)));
  });

  await test('interrupt stops a running turn', async () => {
    const before = c.events.filter((e) => e.type === 'result').length;
    await hub.send(chat.id, { type: 'user', message: { role: 'user', content: 'yana bir marta' } });
    await c.until((e) => e.type === 'user' && e.isReplay && e.message.content === 'yana bir marta');
    await hub.send(chat.id, { type: 'control_request', request_id: 'pult-test-int', request: { subtype: 'interrupt' } }, { start: false });
    await c.until((e) => e.type === 'control_response' && e.response.request_id === 'pult-test-int');
    const t0 = Date.now();
    while (c.events.filter((e) => e.type === 'result').length <= before && Date.now() - t0 < 5000) await sleep(100);
    assert.ok(c.events.filter((e) => e.type === 'result').length > before, 'a result after the interrupt');
  });

  await test('stop: process group gone, pult_exit noted, alive = false', async () => {
    await hub.stop(chat.id);
    await c.until((e) => e.type === 'pult_exit' && e.stopped);
    await sleep(300);
    assert.strictEqual(await hub.alive(chat.id), false);
    assert.ok(!fs.existsSync(local(`/home/demo/.pult/chats/${chat.id}/pid`)));
    hub.unfollow(chat.id);
  });

  await test('history replay: everything but the token stream, then pult_live', async () => {
    const h = collector(hub, chat.id);
    await h.ready;
    await h.until((e) => e.type === 'pult_live');
    assert.ok(h.events.some((e) => e.type === 'result'));
    assert.ok(!h.events.some((e) => e.type === 'stream_event'), 'no stream_event in history');
    hub.unfollow(chat.id);
  });

  await test('next message resumes the same session (--resume)', async () => {
    const r = collector(hub, chat.id);
    await r.ready;
    await r.until((e) => e.type === 'pult_live');
    await hub.send(chat.id, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'savol: qayerga joylaymiz?' }] } });
    const inits = await r.until((e) => e.type === 'system' && e.subtype === 'init' && r.events.indexOf(e) > r.events.findIndex((x) => x.type === 'pult_live'));
    assert.strictEqual(inits.session_id, chat.sid);
    const ask = await r.until((e) => e.type === 'control_request' && e.request.tool_name === 'AskUserQuestion');
    // Only the new message reached Claude: the old ones were not fed again.
    const replays = r.events.slice(r.events.findIndex((x) => x.type === 'pult_live')).filter((e) => e.type === 'user' && e.isReplay);
    assert.strictEqual(replays.length, 1);
    const meta = JSON.parse(fs.readFileSync(local(`/home/demo/.pult/chats/${chat.id}/meta.json`), 'utf8'));
    assert.strictEqual(meta.runs, 2);
    await hub.send(chat.id, { type: 'control_response', response: { subtype: 'success', request_id: ask.request_id, response: { behavior: 'allow', updatedInput: { ...ask.request.input, answers: { 'Qaysi muhitga joylaymiz?': 'Staging' } } } } }, { start: false });
    const text = await r.until((e) => e.type === 'assistant' && e.message.content[0]?.type === 'text' && /Staging/.test(e.message.content[0].text));
    assert.ok(text);
    hub.unfollow(chat.id);
  });

  await test('update: title, model, mode (mode marks the choice)', async () => {
    const m = await hub.update(chat.id, { title: 'API ishi', model: 'sonnet', mode: 'default', cwd: '/tmp' });
    assert.strictEqual(m.title, 'API ishi');
    assert.strictEqual(m.model, 'sonnet');
    assert.strictEqual(m.modeSet, true);
    assert.strictEqual(m.cwd, '/home/demo/apps/api', 'cwd is fixed once Claude ran');
    const bad = await hub.update(chat.id, { model: 'x; rm -rf /' });
    assert.strictEqual(bad.model, null);
  });

  await test('remove: stops Claude and deletes the folder', async () => {
    await hub.remove(chat.id);
    assert.ok(!fs.existsSync(local(`/home/demo/.pult/chats/${chat.id}`)));
    assert.ok(!(await hub.list()).some((x) => x.id === chat.id));
  });

  await test('bad ids are refused (no path tricks)', async () => {
    await assert.rejects(() => hub.stop('../../etc'));
    await assert.rejects(() => hub.send('a b', {}));
  });

  hub.dispose();
  conn.close();
  console.log(failed ? `\n${failed} ta test yiqildi` : '\nhammasi o‘tdi');
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
