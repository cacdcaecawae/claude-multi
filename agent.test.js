'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { connectAgent, codexCommand, textEdit } = require('./agent');

// Exercise both sides of the stdio boundary, including arbitrary UTF-8 splits, without a login.
function fixture(t, gem = false, resume, load = false) {
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const sent = [], events = [], id = 'session-1', cwd = process.cwd(), ctx = gem ? { sessionId: id } : { threadId: id, turnId: 'turn-1' };
  const put = (m) => {
    const bytes = Buffer.from(JSON.stringify(m) + '\n');
    proc.stdout.write(bytes.subarray(0, -3)); proc.stdout.write(bytes.subarray(-3));
  };
  const tell = (method, params, rpc) => put({ method, params: { ...ctx, ...params }, id: rpc });
  const update = (sessionUpdate, p) => tell('session/update', { update: { sessionUpdate, ...p } });
  proc.stdin.on('data', (d) => {
    const m = JSON.parse(d);
    sent.push(m);
    assert.equal(m.jsonrpc, gem ? '2.0' : undefined);
    if (!m.method || !m.id || m.method === 'session/prompt') return;
    const result = {
      initialize: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: load ? {} : { resume: {} } } },
      'session/new': { sessionId: id }, 'session/load': {}, 'session/resume': {},
      'thread/start': { thread: { id } }, 'thread/resume': { thread: { id } },
      'turn/start': { turn: { id: ctx.turnId } }, 'turn/interrupt': {}, 'turn/steer': { turnId: ctx.turnId },
    }[m.method];
    process.nextTick(() => {
      if (m.method === 'session/load') update('agent_message_chunk', { content: { type: 'text', text: 'old' } });
      put({ id: m.id, result });
      if (m.method === 'session/new') update('available_commands_update', { availableCommands: [{ name: 'compact', description: '整理' }] });
    });
  });
  proc.stdin.once('finish', () => proc.emit('close', 0));
  const a = connectAgent(proc, { gem, resume, cwd, emit: (e) => events.push(structuredClone(e)), historyEnd: () => 37 });
  t.after(() => a.close());
  return { a, id, put, tell, update, sent, events, proc };
}

test('Codex streams only the requested thread and turn, final text wins, history stays separate', async (t) => {
  const { a, sent, events, tell, id } = fixture(t, false, 'session-1');
  assert.equal(await a.ready, id);
  assert.deepEqual(sent.map((m) => m.method), ['initialize', 'initialized', 'thread/resume']);
  assert.equal(sent.at(-1).params.threadId, id);
  assert.equal(a.before, 37);
  await a.send('请改动');
  assert.equal(sent.at(-1).params.input[0].text, '请改动');
  await assert.rejects(a.send('重复'), /还在处理/);
  tell('item/agentMessage/delta', { threadId: 'child', delta: 'other' });
  tell('item/agentMessage/delta', { turnId: 'old', delta: 'other' });
  tell('item/reasoning/textDelta', { delta: 'private' });
  tell('item/agentMessage/delta', { delta: '答' });
  const seen = events.length, snap = a.snapshot().items.at(-1).text;
  await sleep(80);
  assert.equal(snap + events.slice(seen).flatMap((e) => e.items).map((m) => m.text).join(''), '答');
  tell('item/completed', { item: { type: 'agentMessage', text: '答复' } });
  const bash = { type: 'commandExecution', id: 'c', command: 'npm test' };
  tell('item/started', { item: bash });
  tell('item/commandExecution/outputDelta', { itemId: 'c', delta: 'x'.repeat(1e5) });
  tell('item/completed', { item: { ...bash, durationMs: 42, exitCode: 1, status: 'failed' } });
  const item = { type: 'fileChange', id: 'e', status: 'completed', changes: [{ path: 'a.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] };
  tell('item/completed', { item }); tell('item/completed', { item });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  const { items, busy } = a.snapshot();
  assert.equal(busy, false);
  assert.deepEqual(items.map((m) => m.role), ['user', 'claude', 'tool', 'tool', 'edit', 'done']);
  assert.equal(items[1].text, '答复');
  assert.ok(items[2].output.length < 8300);
  assert.deepEqual([items[2].code, items[2].status, items[2].ms], [1, 'failed', 42]);
  assert.deepEqual([items[4].add, items[4].del, items[4].patch], [1, 1, item.changes[0].diff]);
  assert.doesNotMatch(JSON.stringify(events), /private|other/);
});

test('Codex approvals require the current question and a valid answer. Interrupt cannot cross turns', async (t) => {
  const { a, tell, sent } = fixture(t);
  await a.ready; await a.send('go');
  const ask = 'item/commandExecution/requestApproval';
  tell(ask, { threadId: 'foreign', command: 'wrong' }, 31);
  assert.equal(sent.at(-1).error.code, -32600);
  tell(ask, { command: 'npm test' }, 32);
  const q = a.state().ask;
  assert.equal(q.detail, 'npm test');
  tell('item/tool/requestUserInput', { questions: [{ id: 'k', question: '选哪个', options: [{ label: '甲' }] }] }, 33);
  assert.throws(() => a.answer('stale', 'accept'));
  assert.throws(() => a.answer(q.key, 'acceptForSession'));
  a.answer(q.key, 'decline');
  assert.deepEqual(sent.at(-1), { id: 32, result: { decision: 'decline' } });
  assert.throws(() => a.answer(q.key, 'accept'));
  const k = a.state().ask.key;
  assert.throws(() => a.answer(k, ['乙']));
  a.answer(k, ['甲']);
  assert.deepEqual(sent.at(-1).result, { answers: { k: { answers: ['甲'] } } });
  tell('item/permissions/requestApproval', { permissions: { network: { enabled: true } } }, 34);
  a.answer(a.state().ask.key, 'decline');
  assert.deepEqual(sent.at(-1).result, { permissions: {}, scope: 'turn' });
  tell(ask, { command: 'x'.repeat(34000) }, 35);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  tell('serverRequest/resolved', { requestId: 35 });
  assert.equal(a.state().ask, null);
  tell(ask, { command: 'echo local', availableDecisions: ['accept', 'acceptForSession', 'cancel'] }, 36);
  assert.deepEqual(a.state().ask.options.map((o) => o.label), ['允许一次', '取消本轮']);
  a.answer(a.state().ask.key, null);
  assert.deepEqual(sent.at(-1).result, { decision: 'cancel' });
  await assert.rejects(a.stop('old'));
  await a.stop(a.state().token);
  assert.deepEqual(sent.at(-1).params, { threadId: 'session-1', turnId: 'turn-1' });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
  assert.equal(a.snapshot().items.at(-1).status, 'interrupted');
});

test('approval requires the actual command or complete file changes, not a reason or a clipped preview', async (t) => {
  const { a, tell } = fixture(t);
  await a.ready; await a.send('go');
  tell('item/commandExecution/requestApproval', { reason: 'run', cwd: process.cwd() }, 1);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  a.answer(a.state().ask.key, 'decline');
  for (const diff of ['x'.repeat(10000), 'hello']) {
    const itemId = String(diff.length);
    tell('item/started', { item: { type: 'fileChange', id: itemId, changes: [{ path: 'a.js', kind: { type: 'add' }, diff }] } });
    tell('item/fileChange/requestApproval', { itemId }, 2);
    const { detail, key } = a.state().ask;
    if (diff.length > 8192) {
      assert.throws(() => a.answer(key, 'accept'));
      a.answer(key, 'decline');
    } else {
      assert.equal(detail, '创建 a.js\n+hello');
      a.answer(key, 'accept');
    }
  }
  tell('item/started', { item: { type: 'fileChange', id: 'mv', changes: [{ path: 'a.js', kind: { type: 'update', move_path: 'b.js' }, diff: '' }] } });
  tell('item/fileChange/requestApproval', { itemId: 'mv' }, 3);
  assert.match(a.state().ask.detail, /移动到 b\.js\n原路径 a\.js/);
});

test('ACP merges tool updates, renders diff once and returns only offered one-time options', async (t) => {
  const { a, sent, tell, update, put } = fixture(t, true);
  await a.ready;
  assert.deepEqual(a.snapshot().commands, [{ name: 'compact', hint: '', desc: '整理' }]);
  update('config_option_update', { configOptions: [{ category: 'model', currentValue: 'fast' }] });
  update('usage_update', { used: 3000, size: 20000 });
  assert.deepEqual(a.line, { model: 'fast', ctx: 15 });
  await a.send('hi');
  assert.deepEqual(sent.map((m) => m.method), ['initialize', 'session/new', 'session/prompt']);
  const prompt = sent.at(-1);
  update('agent_message_chunk', { content: { type: 'text', text: '你好' } });
  update('tool_call', { toolCallId: 'one', title: 'file', kind: 'edit', content: [{ type: 'diff', path: 'file', oldText: 'x\ny\nz', newText: 'x\nY\nz' }] });
  const options = ['allow_always', 'allow_once', 'reject_once'].map((kind) => ({ kind, name: kind, optionId: kind }));
  tell('session/request_permission', { options, toolCall: { toolCallId: 'one' } }, 'question');
  const q = a.state().ask;
  assert.equal(a.snapshot().items.at(-1).wait, true);
  assert.throws(() => a.answer(q.key, 'allow_always'));
  a.answer(q.key, 'allow_once');
  assert.equal(a.snapshot().items.at(-1).wait, false);
  assert.deepEqual(sent.at(-1).result, { outcome: { outcome: 'selected', optionId: 'allow_once' } });
  update('tool_call_update', { toolCallId: 'one', status: 'completed' });
  put({ id: prompt.id, result: { stopReason: 'end_turn' } });
  await sleep(0);
  const { items } = a.snapshot();
  assert.deepEqual(items.map((m) => m.role), ['user', 'claude', 'tool', 'edit', 'done']);
  assert.equal(items[3].patch, '-y\n+Y');
  assert.deepEqual(textEdit('x', null, 'a\n'), { text: 'x', add: 1, del: 0, patch: '+a' });
});

test('ACP resume/load skips replay, cancel clears the pending permission', async (t) => {
  for (const load of [true, false]) {
    const { a, tell, sent, put } = fixture(t, true, 'session-1', load);
    await a.ready;
    assert.equal(sent.at(-1).method, load ? 'session/load' : 'session/resume');
    assert.deepEqual(a.snapshot().items, []);
    await a.send('go');
    const id = sent.at(-1).id;
    tell('session/request_permission', { options: [], toolCall: {} }, 5);
    await a.stop(a.state().token);
    assert.equal(sent.at(-2).method, 'session/cancel');
    assert.deepEqual(sent.at(-1).result, { outcome: { outcome: 'cancelled' } });
    put({ id, result: { stopReason: 'cancelled' } });
    await sleep(0);
    assert.equal(a.state().busy, false);
    assert.equal(a.snapshot().items.at(-1).status, 'interrupted');
  }
});

test('follow-ups steer the current Codex turn, queue behind ACP, and never start after cancellation', async (t) => {
  const c = fixture(t);
  await c.a.ready; await c.a.send('first');
  await assert.rejects(c.a.send('stale', 'stale'));
  await c.a.send('and this', c.a.state().token);
  assert.equal(c.sent.at(-1).method, 'turn/steer');
  assert.equal(c.sent.at(-1).params.expectedTurnId, 'turn-1');
  const { a, put, sent } = fixture(t, true);
  await a.ready; await a.send('first');
  await a.send('second', a.state().token);
  await a.send('third', a.state().token);
  assert.deepEqual(a.snapshot().queue.map((q) => q.text), ['second', 'third']);
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  await sleep(0);
  const p = sent.at(-1);
  assert.equal(p.params.prompt[0].text, 'second');
  await a.stop(a.state().token);
  put({ id: p.id, result: { stopReason: 'end_turn' } }); // final response raced the cancel
  await sleep(0);
  assert.equal(sent.filter((m) => m.method === 'session/prompt').length, 2);
  assert.equal(a.snapshot().queue.length, 0);
  assert.match(a.snapshot().items.at(-1).text, /未发送\nthird/);
});

test('wrong resume id, malformed stdio and early exit fail closed', async (t) => {
  await assert.rejects(fixture(t, false, 'wrong').a.ready, /编号/);
  const auth = fixture(t, true);
  auth.put({ id: auth.sent[0].id, error: { code: -32000, message: 'Authentication required' } });
  await assert.rejects(auth.a.ready, /claude-multi new gemini/);
  const { a, proc } = fixture(t, true);
  await a.ready; await a.send('test');
  proc.stdout.write('not JSON\n');
  assert.equal(a.snapshot().items.at(-1).status, 'failed');
  await assert.rejects(a.send('no'));
  const f = fixture(t);
  f.proc.emit('close', 1);
  await assert.rejects(f.a.ready, /退出/);
});

test('display a parsed command and child progress without mixing in child messages', async (t) => {
  const cmd = `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm test'`;
  assert.deepEqual(codexCommand(cmd), { text: 'Bash  npm test', script: cmd });
  assert.deepEqual(codexCommand('cat file', [{ type: 'read', path: 'file' }]), { text: 'Read  file', script: 'cat file' });
  const { a, tell } = fixture(t);
  await a.ready; await a.send('work');
  const sub = { type: 'subAgentActivity', agentThreadId: 'other', agentPath: 'review' };
  tell('item/completed', { item: { ...sub, kind: 'started' } });
  assert.equal(a.snapshot().items.at(-1).status, 'running');
  tell('item/agentMessage/delta', { threadId: 'other', delta: 'private' });
  tell('item/completed', { item: { ...sub, kind: 'completed' } });
  assert.deepEqual(a.snapshot().items.slice(1).map((m) => [m.text, m.status]), [['Agent  review', 'completed']]);
});

test('command fragments are batched, a long turn has a bounded replay and reconnect moves on to disk', async (t) => {
  const { a, tell, events } = fixture(t);
  await a.ready; await a.send('test');
  const item = { id: 'one', type: 'commandExecution', command: 'npm test' };
  tell('item/started', { item });
  for (let n = 0; n < 1000; n++) tell('item/commandExecution/outputDelta', { itemId: 'one', delta: 'ok\n' });
  await sleep(100);
  assert.equal(events.filter((e) => e.items[0]?.output).length, 1);
  assert.equal(a.snapshot().items.at(-1).output.length, 3000);
  tell('item/completed', { item: { ...item, status: 'completed' } });
  for (let n = 0; n < 1100; n++) tell('item/completed', { item: { ...item, id: String(n), aggregatedOutput: 'x'.repeat(4096) } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  const tail = a.snapshot();
  assert.equal(tail.items[0].role, 'note');
  assert.ok(tail.items.length < 510);
  assert.equal(tail.items.at(-1).role, 'done');
  await a.send('next');
  assert.equal(a.before, 37);
  assert.deepEqual(a.snapshot().items.map((m) => m.text), ['next']);
});
