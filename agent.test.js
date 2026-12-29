'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { connectAgent, codexCommand, textEdit } = require('./agent');

// Exercise both sides of the stdio boundary, including arbitrary UTF-8 splits, without a login.
function fixture(t, gem = false, resume, load = false, savedThrough, wakeStatus) {
  let proc;
  const launches = [];
  const replies = {};
  const sent = [], events = [], id = 'session-1', cwd = process.cwd(), ctx = gem ? { sessionId: id } : { threadId: id, turnId: 'turn-1' };
  const put = (m) => {
    const bytes = Buffer.from(JSON.stringify(m) + '\n');
    proc.stdout.write(bytes.subarray(0, -3)); proc.stdout.write(bytes.subarray(-3));
  };
  const tell = (method, params, rpc) => put({ method, params: { ...ctx, ...params }, id: rpc });
  const update = (sessionUpdate, p) => tell('session/update', { update: { sessionUpdate, ...p } });
  function receive(d) {
    const m = JSON.parse(d);
    sent.push(m);
    assert.equal(m.jsonrpc, gem ? '2.0' : undefined);
    if (!m.method || !m.id || m.method === 'session/prompt' || m.method.startsWith('thread/backgroundTerminals/')) return;
    const result = {
      initialize: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: load ? {} : { resume: {} } } },
      'session/new': { sessionId: id }, 'session/load': {}, 'session/resume': {},
      'thread/start': { thread: { id } }, 'thread/resume': { thread: { id } },
      'collaborationMode/list': { data: [] },
      'turn/start': { turn: { id: ctx.turnId } }, 'turn/interrupt': {}, 'turn/steer': { turnId: ctx.turnId },
      ...replies,
    }[m.method];
    if (result === undefined) return; // the test can reply later
    process.nextTick(() => {
      if (m.method === 'session/load') update('agent_message_chunk', { content: { type: 'text', text: 'old' } });
      put({ id: m.id, result });
      if (m.method === 'session/new') update('available_commands_update', { availableCommands: [{ name: 'compact', description: '整理' }] });
    });
  }
  function launch(full) {
    launches.push(full);
    proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    proc.stdin.on('data', receive);
    proc.stdin.once('finish', () => proc.emit('close', 0));
    return proc;
  }
  const a = connectAgent(launch(false), { gem, resume, cwd, restartGem: launch, emit: (e) => events.push(structuredClone(e)), historyEnd: () => 37, savedThrough, wakeStatus });
  t.after(() => a.close());
  return { a, id, put, tell, update, sent, events, proc, replies, launches };
}

test('Codex settings follow the active thread, its models and allowed profiles, without starting a turn', async (t) => {
  const { a, id, put, tell, sent, replies, events } = fixture(t, false, 'session-1');
  const base = { model: 'first', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } };
  replies['thread/resume'] = { ...base, thread: { id }, reasoningEffort: 'high' };
  replies['model/list'] = { data: [
    { model: 'first', displayName: 'One', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
    { model: 'second', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium' },
    { model: 'hidden', hidden: true },
  ] };
  replies['permissionProfile/list'] = { data: [{ id: ':read-only', allowed: true }, { id: ':workspace', allowed: true }, { id: ':danger-full-access', allowed: false }] };
  replies['configRequirements/read'] = { requirements: null };
  await a.ready;
  await sleep(0);
  const settings = () => a.snapshot().settings, control = (field) => settings().controls.find((c) => c.field === field);
  const rev = settings().rev;
  assert.deepEqual(control('model').options.map((o) => o.value), ['first', 'second']);
  assert.equal(control('thought_level').value, 'high');
  assert.equal(control('mode').value, 'ask');
  assert.equal(sent.find((m) => m.method === 'thread/resume').params.permissions, ':read-only');
  assert.deepEqual(control('mode').options.map((o) => o.value), ['ask', 'auto']);
  const count = sent.length;
  for (const [field, value] of [['model', 'hidden'], ['thought_level', 'medium'], ['mode', 'full'], ['permissions', ':danger-full-access']])
    await assert.rejects(a.configure({ field, value, rev, confirmed: true }), /不支持/);
  await assert.rejects(a.configure({ field: 'mode', value: 'auto', rev }), /确认/);
  assert.equal(sent.length, count);
  const change = a.configure({ field: 'mode', value: 'auto', rev, confirmed: true, sandboxPolicy: { type: 'dangerFullAccess' } });
  const rpc = sent.at(-1);
  assert.equal(rpc.method, 'thread/settings/update');
  assert.deepEqual(rpc.params, { threadId: id, permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' });
  await assert.rejects(a.send('not yet'), /修改/);
  await assert.rejects(a.configure({ field: 'model', value: 'second', rev }), /空闲/);
  put({ id: rpc.id, result: {} });
  await sleep(0);
  const auto = { ...base, sandbox: { type: 'workspaceWrite' }, approvalsReviewer: 'auto_review', effort: 'high' };
  tell('thread/settings/updated', { threadId: 'other', threadSettings: auto });
  assert.equal(control('mode').value, 'ask');
  tell('thread/settings/updated', { threadSettings: auto });
  await change;
  assert.equal(control('mode').value, 'auto');
  await assert.rejects(a.configure({ field: 'mode', value: 'ask', rev, confirmed: true }), /变化/);
  for (const [field, value, params] of [['thought_level', 'low', { effort: 'low' }], ['model', 'second', { model: 'second', effort: 'medium' }]]) {
    const pending = a.configure({ field, value, rev: settings().rev });
    assert.deepEqual(sent.at(-1).params, { threadId: id, ...params });
    tell('thread/settings/updated', { threadSettings: { ...auto, ...params } });
    put({ id: sent.at(-1).id, result: {} });
    await pending;
  }
  assert.equal(a.line.model, 'second');
  assert.equal(control('thought_level').value, 'medium');
  assert.deepEqual(a.snapshot().items, []);
  await a.send('go');
  assert.equal(events.at(-1).settings, undefined);
  assert.deepEqual(Object.keys(sent.at(-1).params).sort(), ['input', 'threadId']);
  await assert.rejects(a.configure({ field: 'model', value: 'first', rev: settings().rev }), /空闲/);
});

test('Codex plan, effort and Fast are scoped to supported settings and do not change approvals', async (t) => {
  const { a, id, replies, sent, put, tell } = fixture(t);
  let current = { model: 'a', effort: 'high', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } };
  replies['thread/start'] = { thread: { id }, ...current };
  replies['model/list'] = { data: [{ model: 'a', serviceTiers: [{ id: 'priority' }] }, { model: 'b' }] };
  replies['collaborationMode/list'] = { data: [{ mode: 'default' }, { mode: 'plan' }] };
  replies['permissionProfile/list'] = { data: [{ id: ':read-only', allowed: true }] };
  replies['configRequirements/read'] = {};
  await a.ready; await sleep(0);
  const pick = (field, value) => a.configure({ field, value, rev: a.snapshot().settings.rev });
  const set = async (field, value, change) => {
    const done = pick(field, value);
    assert.deepEqual(sent.at(-1).params, { threadId: id, ...change });
    current = { ...current, ...change };
    put({ id: sent.at(-1).id, result: {} });
    tell('thread/settings/updated', { threadSettings: current });
    await done;
    assert.equal(a.snapshot().settings.controls.at(-1).value, 'ask');
  };
  await set('plan', 'plan', { collaborationMode: { mode: 'plan', settings: { model: 'a', reasoning_effort: 'high', developer_instructions: null } } });
  await set('speed', 'priority', { serviceTier: 'priority' });
  await set('speed', 'default', { serviceTier: null });
  await set('speed', 'priority', { serviceTier: 'priority' });
  await set('model', 'b', { model: 'b', serviceTier: null });
  await assert.rejects(pick('speed', 'priority'), /不支持/);
  await a.send('plan');
  tell('item/plan/delta', { delta: 'First' });
  tell('item/completed', { item: { id: 'p', type: 'plan', text: 'First step' } });
  assert.deepEqual(a.snapshot().items.map((m) => m.text), ['plan', 'First step']);
});

test('Codex catalog failures and managed approval restrictions never open additional permissions', async (t) => {
  const { a, id, replies, sent, put } = fixture(t);
  replies['thread/start'] = { thread: { id }, model: 'm', activePermissionProfile: { id: 'managed' }, approvalPolicy: 'on-request', approvalsReviewer: 'user' };
  replies['permissionProfile/list'] = { data: [{ id: ':read-only', allowed: true }, { id: ':workspace', allowed: true }, { id: ':danger-full-access', allowed: true }] };
  replies['configRequirements/read'] = { requirements: { allowedApprovalPolicies: ['on-request'], allowedApprovalsReviewers: ['user'] } };
  await a.ready;
  put({ id: sent.find((m) => m.method === 'model/list').id, error: { message: 'not supported' } });
  await sleep(0);
  const { controls, rev } = a.snapshot().settings, mode = controls.find((c) => c.field === 'mode');
  assert.equal(mode.name, '自定义权限');
  assert.deepEqual(mode.options.map((o) => o.value), ['ask']);
  const failed = a.configure({ field: 'mode', value: 'ask', rev, confirmed: true });
  put({ id: sent.at(-1).id, error: { message: 'policy rejected' } });
  await assert.rejects(failed, /policy rejected/);
  assert.equal(a.snapshot().settings.rev, rev);
  await a.send('still usable');
});

test('Codex Ask is read-only and a change while running waits for a fresh turn, including after a steer', async (t) => {
  const { a, id, put, tell, sent, replies } = fixture(t);
  const ask = { model: 'm', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } };
  replies['thread/start'] = { thread: { id }, ...ask };
  replies['model/list'] = { data: [] };
  replies['permissionProfile/list'] = { data: [':read-only', ':workspace', ':danger-full-access'].map((id) => ({ id, allowed: true })) };
  replies['configRequirements/read'] = { requirements: { allowedApprovalsReviewers: ['user', 'auto_review'] } };
  await a.ready; await sleep(0);
  const start = sent.find((m) => m.method === 'thread/start').params;
  assert.deepEqual([start.permissions, start.approvalPolicy, start.approvalsReviewer], [':read-only', 'on-request', 'user']);
  const mode = () => a.snapshot().settings.controls.at(-1);
  assert.deepEqual(mode().options.map((o) => o.value), ['ask', 'auto', 'full']);
  tell('thread/settings/updated', { threadSettings: { ...ask, sandbox: { type: 'workspaceWrite' } } });
  assert.equal(mode().value, undefined);
  tell('thread/settings/updated', { threadSettings: ask });
  await a.send('first');
  await a.configure({ field: 'mode', value: 'full', rev: a.snapshot().settings.rev, confirmed: true });
  assert.equal(mode().activeValue, 'ask');
  await a.send('more', a.state().token);
  assert.equal(sent.some((m) => m.method === 'thread/settings/update'), false);
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  const fresh = a.send('second');
  assert.deepEqual(sent.at(-1).params, { threadId: id, permissions: ':danger-full-access', approvalPolicy: 'never' });
  tell('thread/settings/updated', { threadSettings: { ...ask, sandbox: { type: 'dangerFullAccess' }, approvalPolicy: 'never' } });
  put({ id: sent.at(-1).id, result: {} });
  await fresh;
  assert.equal(mode().value, 'full'); assert.equal(mode().activeValue, undefined);
  assert.equal(sent.at(-1).method, 'turn/start');
  await a.configure({ field: 'mode', value: 'ask', rev: a.snapshot().settings.rev, confirmed: true });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  for (const text of ['third', 'retry']) {
    const blocked = a.send(text);
    assert.equal(sent.at(-1).method, 'thread/settings/update');
    put({ id: sent.at(-1).id, error: { message: 'refused' } });
    await assert.rejects(blocked, /refused/);
    assert.deepEqual([mode().value, mode().activeValue], ['ask', 'full']);
  }
  assert.equal(sent.filter((m) => m.method === 'turn/start').length, 2);
});

test('Gemini Full access restarts on the next prompt in both directions, retaining the session and asking real questions', async (t) => {
  const { a, id, put, tell, update, sent, replies, launches, proc } = fixture(t, true);
  const mode = { id: 'mode', type: 'select', currentValue: 'default', options: ['default', 'accept-edits', 'plan'].map((value) => ({ value })) };
  const model = { id: 'model', type: 'select', currentValue: 'one', options: [{ value: 'one' }, { value: 'two' }] };
  replies['session/new'] = { sessionId: id, configOptions: [mode, model] };
  replies['session/resume'] = { configOptions: [mode, { ...model, currentValue: 'two' }] };
  replies['session/set_config_option'] = { configOptions: [mode, model] };
  await a.ready;
  const setting = () => a.snapshot().settings.controls.find((c) => c.field === 'mode');
  const pick = (value, confirmed = true) => a.configure({ field: 'mode', value, confirmed, rev: a.snapshot().settings.rev });
  assert.deepEqual(setting().options.map((o) => o.value), ['default', 'accept-edits', 'full']);
  await assert.rejects(pick('full', false), /确认/);
  await pick('full'); await pick('default');
  await a.send('first');
  const first = sent.at(-1).id;
  await pick('full');
  assert.equal(setting().activeValue, 'default');
  assert.deepEqual(launches, [false]);
  update('agent_message_chunk', { content: { type: 'text', text: 'old reply' } });
  put({ id: first, result: { stopReason: 'end_turn' } });
  const next = a.send('second');
  await assert.rejects(a.send('race'), /修改/);
  await next;
  assert.deepEqual(launches, [false, true]);
  assert.equal(proc.stdin.writableEnded, true);
  assert.equal(sent.find((m) => m.method === 'session/resume').params.sessionId, id);
  assert.equal(sent.at(-2).params.value, 'one');
  assert.equal(a.snapshot().before, 0);
  assert.equal(setting().value, 'full'); assert.equal(setting().activeValue, undefined);
  const second = sent.at(-1).id;
  update('config_option_update', { configOptions: [mode, model] });
  assert.equal(setting().value, 'full'); // the native selector still says default
  const options = [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once', name: 'OK' }];
  const cmd = { kind: 'execute', toolCallId: 'run', title: 'run', rawInput: { CommandLine: 'echo ok' } };
  tell('session/request_permission', { toolCall: cmd, options }, 61);
  assert.equal(sent.at(-1).result.outcome.optionId, 'once');
  assert.equal(a.state().ask, null);
  for (const [toolCall, opts] of [
    [{ name: 'ask_question', toolCallId: 'q', args: { Question: '确定？' } }, options],
    [cmd, [{ ...options[1], _meta: { 'agy.security.warning': { message: 'danger' } } }]],
    [cmd, [options[0], { ...options[1], optionId: 'always' }]],
    [{ ...cmd, rawInput: {} }, options],
  ]) {
    tell('session/request_permission', { toolCall, options: opts }, 62);
    a.answer(a.state().ask.key, null);
    assert.equal(sent.at(-1).result.outcome.outcome, 'cancelled');
  }
  await pick('accept-edits');
  assert.equal(setting().activeValue, 'full');
  tell('session/request_permission', { toolCall: cmd, options }, 63);
  a.answer(a.state().ask.key, null);
  put({ id: second, result: { stopReason: 'end_turn' } });
  replies['session/resume'] = { configOptions: [mode, model] };
  replies['session/set_config_option'] = { configOptions: [{ ...mode, currentValue: 'accept-edits' }, model] };
  await a.send('third');
  assert.deepEqual(launches, [false, true, false]);
  assert.equal(sent.at(-2).params.value, 'accept-edits');
  assert.equal(setting().value, 'accept-edits');
  assert.deepEqual(a.snapshot().items.filter((m) => m.role !== 'done').map((m) => m.text), ['first', 'old reply', 'second', 'third']);
  assert.equal(a.state().id, id);
});

test('a pending Gemini relaunch waits for daemons and returns every blocked follow-up', async (t) => {
  const { a, id, replies, sent, put, update, launches } = fixture(t, true);
  const mode = { id: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default' }] };
  replies['session/new'] = { sessionId: id, configOptions: [mode] };
  await a.ready; await a.send('start');
  update('tool_call', { toolCallId: 'dev', kind: 'execute', status: 'in_progress', rawInput: { IsDaemon: true, CommandLine: 'npm start' } });
  await a.configure({ field: 'mode', value: 'full', confirmed: true, rev: a.snapshot().settings.rev });
  await a.send('follow A', a.state().token);
  await a.send('follow B', a.state().token);
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  await sleep(0);
  assert.deepEqual(a.snapshot().queue, []);
  assert.deepEqual(a.snapshot().items.filter((m) => m.role === 'note').map((m) => m.text.split('\n').at(-1)), ['follow A', 'follow B']);
  await assert.rejects(a.send('retry'), /后台任务/);
  assert.deepEqual(launches, [false]);
  update('tool_call_update', { toolCallId: 'dev', status: 'completed' });
  await a.stop(a.state().token); // stop the automatic continuation
  replies['session/resume'] = { configOptions: [{ ...mode, options: [{ value: 'accept-edits' }] }] };
  await assert.rejects(a.send('missing mode'), /权限选项/);
  assert.equal(sent.filter((m) => m.method === 'session/prompt').length, 1);
});

test('a failed Gemini permission relaunch cannot send on a different session or leave close waiting', async (t) => {
  const { a, id, replies, sent } = fixture(t, true);
  replies['session/new'] = { sessionId: id, configOptions: [{ id: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default' }] }] };
  replies['session/resume'] = { sessionId: 'different' };
  await a.ready;
  await a.configure({ field: 'mode', value: 'full', confirmed: true, rev: a.snapshot().settings.rev });
  await assert.rejects(a.send('do not send'), /编号不匹配/);
  assert.ok(!sent.some((m) => m.method === 'session/prompt'));
  await a.exited;
});

test('agy config selects only advertised options, replaces the effort list and follows server updates', async (t) => {
  const { a, id, replies, sent, update, put } = fixture(t, true);
  const select = (id, currentValue, ...values) => ({ type: 'select', id, category: id, currentValue, options: values.map((value) => ({ value, name: value })) });
  const first = select('model', 'one', 'one', 'two'), mode = select('mode', 'default', 'default', 'accept-edits', 'plan');
  replies['session/new'] = { sessionId: id, configOptions: [first, select('thought_level', 'high', 'high', 'low'), mode, select('other', 'a', 'a')] };
  await a.ready;
  const settings = () => a.snapshot().settings;
  assert.equal(settings().controls.length, 3);
  const rev = settings().rev;
  await assert.rejects(a.configure({ field: 'mode', value: 'accept-edits', rev }), /确认/);
  await assert.rejects(a.configure({ field: 'mode', value: 'auto', rev, confirmed: true }), /不支持/);
  const change = a.configure({ field: 'model', value: 'two', rev });
  assert.equal(sent.at(-1).method, 'session/set_config_option');
  assert.deepEqual(sent.at(-1).params, { sessionId: id, configId: 'model', value: 'two' });
  const next = { ...first, currentValue: 'two' };
  put({ id: sent.at(-1).id, result: { configOptions: [next, mode] } });
  await change;
  assert.equal(a.line.model, 'two');
  assert.equal(settings().controls.length, 2);
  const same = settings().rev;
  update('config_option_update', { configOptions: [next, mode] });
  assert.equal(settings().rev, same);
  update('config_option_update', { configOptions: [next, { ...mode, currentValue: 'plan' }] });
  assert.equal(settings().controls.at(-1).value, 'plan');
  assert.equal(a.state().busy, false);
  await assert.rejects(a.configure({ field: 'mode', value: 'default', rev: same, confirmed: true }), /变化/);
  const pending = a.configure({ field: 'mode', value: 'default', rev: settings().rev, confirmed: true });
  assert.deepEqual(sent.at(-1).params, { sessionId: id, configId: 'mode', value: 'default' });
  put({ id: sent.at(-1).id, result: { configOptions: [next, mode] } });
  await pending;
  assert.equal(settings().controls.at(-1).value, 'default');
  assert.deepEqual(a.snapshot().items, []);
});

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

test('an active goal can start on resume or after a turn, ask, and be interrupted by its own token', async (t) => {
  const { a, id, proc, sent, tell, events } = fixture(t, false, 'session-1');
  proc.stdin.on('data', (d) => {
    if (JSON.parse(d).method === 'thread/resume') process.nextTick(() => tell('turn/started', { turn: { id: 'turn-1' } }));
  });
  await a.ready;
  const first = a.state().token;
  assert.ok(first && events.at(-1).busy);
  tell('item/completed', { item: { type: 'agentMessage', text: 'goal progress' } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  tell('turn/started', { threadId: 'foreign', turn: { id: 'other' } });
  assert.equal(a.state().busy, false);
  const turnId = 'auto-2';
  tell('turn/started', { turnId, turn: { id: turnId } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  tell('item/commandExecution/requestApproval', { turnId, command: 'echo OK' }, 73);
  const { ask, token } = a.state();
  assert.match(ask.detail, /echo OK/);
  a.answer(ask.key, 'accept');
  assert.deepEqual(sent.at(-1), { id: 73, result: { decision: 'accept' } });
  await assert.rejects(a.stop(first), /下一轮/);
  await a.stop(token);
  assert.equal(sent.at(-1).method, 'turn/interrupt');
  assert.deepEqual(sent.at(-1).params, { threadId: id, turnId });
  tell('turn/completed', { turnId, turn: { id: turnId, status: 'interrupted' } });
  assert.deepEqual(a.snapshot().items.map((m) => m.role), ['claude', 'done', 'done']);
  assert.equal(a.snapshot().items.at(-1).stopped, true);
  assert.equal(a.sent, 0);
  assert.equal(a.state().busy, false);
});

test('Codex async questions appear immediately, survive completion and can be answered in the same conversation', async (t) => {
  const { a, tell, sent, events } = fixture(t);
  await a.ready; await a.send('start');
  const question = { type: 'agentMessage', id: 'q', text: '先做哪个？', delivery: 'async', questions: [{ title: '先做哪个？', options: ['甲', '乙'] }] };
  const clock = { type: 'sleep', id: 's', durationMs: 900000 };
  tell('item/completed', { item: question });
  const shown = a.state().ask;
  assert.ok(shown.async && a.state().busy);
  assert.equal(events.at(-1).ask.key, shown.key);
  tell('item/started', { item: clock });
  const q = a.snapshot().ask;
  assert.equal(q.key, shown.key);
  assert.deepEqual(q.questions[0].options.map((o) => o.label), ['甲', '乙']);
  assert.equal(events.at(-1).ask.key, q.key);
  assert.throws(() => a.answer(q.key, [' ']));
  const first = a.answer(q.key, ['乙']);
  assert.throws(() => a.answer(q.key, ['甲']));
  await first;
  assert.equal(a.state().ask, null);
  assert.equal(sent.at(-1).method, 'turn/steer');
  assert.equal(sent.at(-1).params.expectedTurnId, 'turn-1');
  assert.equal(sent.at(-1).params.input[0].text, '乙');
  assert.equal(a.snapshot().items.at(-1).text, '乙');
  tell('item/completed', { item: clock });
  tell('item/started', { item: clock });
  assert.equal(a.state().ask, null);
  tell('item/completed', { item: { ...question, id: 'q2' } });
  const next = a.state().ask;
  assert.notEqual(next.key, q.key);
  assert.throws(() => a.answer(q.key, ['乙']));
  tell('item/completed', { item: clock });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  assert.equal(a.state().busy, false);
  assert.equal(a.snapshot().ask.key, next.key);
  const reply = a.answer(next.key, ['甲']);
  assert.throws(() => a.answer(next.key, ['乙']), /失效/);
  await reply;
  assert.equal(a.state().ask, null);
  assert.equal(sent.at(-1).method, 'turn/start');
  assert.equal(sent.at(-1).params.input[0].text, '甲');
});

test('ABC without sleep stays actionable after the final message, answers or skips once, and leaves approvals alone', async (t) => {
  const { a, tell, sent, events } = fixture(t);
  await a.ready; await a.send('给几个选项');
  const ask = (id) => tell('item/completed', { item: { id, type: 'agentMessage', delivery: 'async', text: '选 A、B、C',
    questions: [{ title: '选哪个？', options: ['A', 'B', 'C'] }, { title: '补充要求？' }] } });
  ask('one');
  const first = a.state().ask;
  assert.throws(() => a.answer(first.key, [null, null]));
  ask('two');
  tell('item/commandExecution/requestApproval', { command: 'echo ok' }, 45);
  assert.equal(a.state().ask.detail, 'echo ok');
  assert.throws(() => a.answer(first.key, null));
  a.answer(a.state().ask.key, 'decline');
  assert.equal(a.state().ask.key, first.key);
  const n = sent.length;
  a.answer(first.key, null);
  const second = a.state().ask;
  assert.notEqual(second.key, first.key);
  assert.equal(sent.length, n); // dismissing an optional question never steers or interrupts the turn
  tell('item/completed', { item: { id: 'end', type: 'agentMessage', text: '选项已发出。' } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  assert.deepEqual(events.at(-1).ask, { key: second.key });
  assert.equal(a.snapshot().ask.questions[0].options.length, 3);
  await a.answer(second.key, ['B', null]);
  assert.equal(sent.at(-1).method, 'turn/start');
  assert.equal(sent.at(-1).params.input[0].text, '选哪个？\nB');
  assert.equal(a.snapshot().ask, null);
});

test('Rejected answers keep pending questions for retry, closed sessions invalidate them', async (t) => {
  const { a, tell, sent, replies, put } = fixture(t);
  await a.ready; await a.send('start');
  for (const id of ['one', 'one', 'two']) tell('item/completed', { item: { type: 'agentMessage', id,
    delivery: 'async', questions: [{ title: id }] } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  const first = a.state().ask.key;
  replies['turn/start'] = undefined;
  const reply = a.answer(first, ['A']);
  put({ id: sent.at(-1).id, error: { message: 'rejected' } });
  await assert.rejects(reply, /rejected/);
  assert.equal(a.state().ask.key, first);
  a.answer(first, null);
  const second = a.state().ask;
  assert.equal(second.itemId, 'two');
  await a.close();
  assert.equal(a.state().ask, null);
  assert.throws(() => a.answer(second.key, null), /失效/);
});

test('Codex discards stale async choices on interruption, manual answers and autonomous turns', async (t) => {
  const { a, tell, sent } = fixture(t);
  const ask = () => {
    tell('item/completed', { item: { type: 'agentMessage', questions: [{ title: '要继续吗？' }] } });
    return a.state().ask.key;
  };
  const finish = (status) => tell('turn/completed', { turn: { id: 'turn-1', status } });
  await a.ready; await a.send('start');
  const cancelled = ask(); finish('interrupted');
  assert.equal(a.state().ask, null); assert.throws(() => a.answer(cancelled, ['是']));
  await a.send('next');
  const manual = ask(); finish('completed');
  await a.send('我来手动答'); assert.throws(() => a.answer(manual, ['是']));
  const pending = ask(); finish('completed');
  tell('turn/started', { turnId: 'auto', turn: { id: 'auto' } });
  assert.equal(a.state().ask, null); assert.throws(() => a.answer(pending, ['是']));
  assert.ok(!sent.some((m) => m.method === 'turn/steer'));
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
  assert.deepEqual(a.state().ask.options.map((o) => o.label), ['允许一次', '本次会话都允许', '取消本轮']);
  a.answer(a.state().ask.key, null);
  assert.deepEqual(sent.at(-1).result, { decision: 'cancel' });
  await assert.rejects(a.stop('old'));
  const stopping = a.stop(a.state().token);
  assert.deepEqual(sent.at(-1).params, { threadId: 'session-1', turnId: 'turn-1' });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
  assert.equal(a.state().stopping, true);
  await stopping;
  assert.equal(a.snapshot().items.at(-1).status, 'interrupted');
  assert.equal(a.snapshot().items.at(-1).stopped, true);
});

test('stop terminates only the still-running command from this turn, before announcing completion', async (t) => {
  const { a, tell, put, sent, id } = fixture(t);
  await a.ready; await a.send('work');
  const cmd = { type: 'commandExecution', source: 'unifiedExecStartup', command: 'node test', id: 'live', processId: '22' };
  tell('item/started', { item: { ...cmd, id: 'server', processId: '11' } });
  tell('item/completed', { item: { ...cmd, id: 'server', processId: '11', status: 'completed' } });
  tell('item/started', { item: cmd });
  const stopping = a.stop(a.state().token);
  tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
  await sleep(0);
  assert.equal(a.state().stopping, true);
  assert.equal(sent.at(-1).method, 'thread/backgroundTerminals/list');
  put({ id: sent.at(-1).id, result: { data: [{ itemId: 'server', processId: '11' }, { itemId: 'old', processId: '22' },
    { itemId: 'live', processId: '99' }, { itemId: 'live', processId: '22' }] } });
  await sleep(0);
  assert.deepEqual(sent.filter((m) => m.method === 'thread/backgroundTerminals/terminate').map((m) => m.params), [{ threadId: id, processId: '22' }]);
  assert.equal(a.snapshot().items.some((m) => m.role === 'done'), false);
  put({ id: sent.at(-1).id, result: { terminated: true } });
  await stopping;
  assert.equal(a.snapshot().items.at(-1).status, 'interrupted');
  await a.send('next');
  assert.equal(a.state().busy, true);
  tell('item/started', { item: cmd });
  const unsupported = a.stop(a.state().token);
  await sleep(0);
  put({ id: sent.at(-1).id, error: { code: -32601, message: 'unsupported' } });
  await unsupported;
  tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
  assert.match(a.snapshot().items.at(-2).text, /无法确认命令/);
  assert.equal(a.state().busy, false);
});

test('stop collects late foreground starts until interrupt acknowledgement without touching the next goal', async (t) => {
  for (const next of [false, true]) {
    const { a, tell, sent, put } = fixture(t);
    await a.ready; await a.send('work');
    const cmd = { type: 'commandExecution', command: 'test', id: 'late', processId: '2', source: 'unifiedExecStartup' };
    const stopping = a.stop(a.state().token);
    tell('item/started', { item: cmd });
    tell('item/started', { item: { ...cmd, id: 'old', processId: '1', source: 'unifiedExecInteraction' } });
    if (next) {
      tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
      tell('turn/started', { turnId: 'goal', turn: { id: 'goal' } });
      tell('item/started', { turnId: 'goal', item: { ...cmd, id: 'new', processId: '3' } });
    }
    await sleep(0);
    assert.equal(sent.at(-1).method, 'thread/backgroundTerminals/list');
    put({ id: sent.at(-1).id, result: { data: [{ itemId: 'old', processId: '1' }, { itemId: 'new', processId: '3' }, { itemId: 'late', processId: '2' }] } });
    await sleep(0);
    assert.equal(sent.at(-1).method, 'thread/backgroundTerminals/terminate');
    assert.equal(sent.at(-1).params.processId, '2');
    put({ id: sent.at(-1).id, result: { terminated: true } });
    await stopping;
    if (!next) tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
    assert.equal(a.state().busy, next);
    assert.equal(a.state().stopping, false);
  }
});

test('approval requires the actual command or complete file changes, not a reason or a clipped preview', async (t) => {
  const { a, tell } = fixture(t);
  await a.ready; await a.send('go');
  tell('item/commandExecution/requestApproval', { reason: 'run', cwd: process.cwd() }, 1);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  a.answer(a.state().ask.key, 'decline');
  for (const diff of ['x'.repeat(40000) + 'END', 'hello']) {
    const itemId = String(diff.length);
    const item = { type: 'fileChange', id: itemId, changes: [{ path: 'a.js', kind: { type: 'add' }, diff }] };
    tell('item/started', { item });
    tell('item/fileChange/requestApproval', { itemId }, 2);
    const { detail, key } = a.state().ask;
    assert.equal(detail, '创建 a.js\n+' + diff);
    a.answer(key, 'accept');
    tell('item/completed', { item });
    assert.equal(!!a.snapshot().items.at(-1).clipped, diff.length > 8192);
  }
  tell('item/started', { item: { type: 'fileChange', id: 'mv', changes: [{ path: 'a.js', kind: { type: 'update', move_path: 'b.js' }, diff: '' }] } });
  tell('item/fileChange/requestApproval', { itemId: 'mv' }, 3);
  assert.match(a.state().ask.detail, /移动到 b\.js\n原路径 a\.js/);
  a.answer(a.state().ask.key, 'decline');
  tell('item/started', { item: { type: 'fileChange', id: 'missing', changes: [{ path: 'a.js', kind: { type: 'update' } }] } });
  tell('item/fileChange/requestApproval', { itemId: 'missing' }, 4);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
});

test('child file approvals use only this child and turn, including when the CLI needs an item lookup', async (t) => {
  const { a, put, tell, sent } = fixture(t);
  await a.ready; await a.send('go');
  const item = { type: 'fileChange', id: 'file', changes: [{ path: 'parent', kind: { type: 'add' }, diff: 'parent data' }] };
  tell('item/started', { item });
  const child = { threadId: 'sub', turnId: 'a' };
  tell('item/completed', { item: { type: 'subAgentActivity', agentThreadId: child.threadId, agentPath: 'helper', kind: 'started' } });
  item.changes = [{ path: 'child.js', kind: { type: 'add' }, diff: 'child data' }];
  tell('item/started', { ...child, item });
  const req = (turnId) => tell('item/fileChange/requestApproval', { ...child, turnId, itemId: item.id }, 8);
  req('a');
  assert.equal(a.state().ask.detail, '创建 child.js\n+child data');
  a.answer(a.state().ask.key, 'acceptForSession');
  assert.deepEqual(sent.at(-1).result, { decision: 'acceptForSession' });
  req('b');
  assert.equal(a.state().ask, null);
  const lookup = sent.at(-1);
  assert.equal(lookup.method, 'thread/resume');
  assert.deepEqual(lookup.params, { threadId: 'sub' });
  req('b');
  assert.equal(sent.at(-1), lookup);
  const result = { thread: { id: 'sub', turns: [{ id: 'b', status: 'inProgress', items: [{ ...item, status: 'inProgress' }] }] } };
  put({ id: lookup.id, result });
  await sleep(0);
  assert.match(a.state().ask.detail, /child data/);
  a.answer(a.state().ask.key, 'accept');
  assert.ok(!JSON.stringify(a.snapshot().items).includes('child.js'));
  req('another');
  put({ id: sent.at(-1).id, result });
  await sleep(0);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  a.answer(a.state().ask.key, 'decline');
  req('b');
  const late = sent.at(-1).id;
  tell('item/completed', { item: { type: 'subAgentActivity', agentThreadId: 'sub', kind: 'completed' } });
  put({ id: late, result });
  await sleep(0);
  assert.equal(a.state().ask, null);
});

test('Codex exposes only offered command decisions and submits the original policy or permission scope', async (t) => {
  const { a, tell, sent } = fixture(t);
  await a.ready; await a.send('go');
  const policy = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } };
  const req = () => tell('item/commandExecution/requestApproval', { command: 'npm test', availableDecisions: ['acceptForSession', policy, 'cancel'] }, 5);
  req();
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  a.answer(a.state().ask.key, 'acceptForSession');
  assert.equal(sent.at(-1).result.decision, 'acceptForSession');
  req();
  const card = a.state().ask;
  assert.throws(() => a.answer(card.key, 7));
  a.answer(card.key, card.options.find((o) => o.label.includes('npm')).value);
  assert.deepEqual(sent.at(-1).result.decision, policy);
  const permissions = { network: { enabled: true } };
  tell('item/permissions/requestApproval', { permissions }, 6);
  a.answer(a.state().ask.key, 'acceptForSession');
  assert.deepEqual(sent.at(-1).result, { permissions, scope: 'session' });
});

test('a reply in progress keeps its place before a steer, including during a reconnect', async (t) => {
  const { a, tell, events } = fixture(t);
  await a.ready; await a.send('先检查');
  tell('item/agentMessage/delta', { delta: '我在查' });
  await a.send('再看下权限', a.state().token);
  assert.deepEqual(events.flatMap((f) => f.items.map((i) => i.text)), ['先检查', '我在查', '再看下权限']);
  assert.deepEqual(a.snapshot().items.map((m) => m.text), ['先检查', '我在查', '再看下权限']);
  tell('item/agentMessage/delta', { delta: '进度' });
  tell('item/completed', { item: { type: 'agentMessage', text: '我在查进度。' } });
  assert.deepEqual(a.snapshot().items.map((m) => m.text), ['先检查', '我在查进度。', '再看下权限']);
});

test('steer acknowledgement and turn completion in the same read retain the message exactly once', async (t) => {
  for (const late of [false, true]) {
    const { a, proc, sent } = fixture(t);
    await a.ready; await a.send('work');
    const steering = a.send('extra', a.state().token);
    const frames = [{ id: sent.at(-1).id, result: {} }, { method: 'turn/completed', params: { threadId: 'session-1', turn: { id: 'turn-1', status: 'completed' } } }];
    proc.stdout.write((late ? frames.reverse() : frames).map((m) => JSON.stringify(m)).join('\n') + '\n');
    if (late) await assert.rejects(steering, { message: /核实/, uncertain: true });
    else {
      await steering;
      assert.deepEqual(a.snapshot().items.map((m) => m.role === 'user' ? m.text : m.role), ['work', 'extra', 'done']);
    }
  }
});

test('Codex binds a start response before processing stale approvals or completion in the same read', async (t) => {
  const { a, id, proc, sent, tell } = fixture(t);
  await a.ready;
  const sending = a.send('new work');
  const old = { threadId: id, turnId: 'old' };
  proc.stdout.write([
    { method: 'item/commandExecution/requestApproval', id: 80, params: { ...old, command: 'late' } },
    { id: sent.at(-1).id, result: { turn: { id: 'turn-1' } } },
    { method: 'item/commandExecution/requestApproval', id: 81, params: { ...old, command: 'echo old' } },
    { method: 'turn/completed', params: { ...old, turn: { id: 'old', status: 'completed' } } },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n');
  await sending;
  assert.equal(sent.find((m) => m.id === 80)?.error?.code, -32600);
  assert.equal(sent.find((m) => m.id === 81)?.error?.code, -32600);
  assert.equal(a.state().busy, true);
  tell('item/completed', { item: { type: 'agentMessage', text: 'new answer' } });
  assert.equal(a.snapshot().items.at(-1).text, 'new answer');
});

test('a rejected prompt cannot end a Codex goal already announced while awaiting the ACK', async (t) => {
  const { a, sent, put, tell } = fixture(t);
  await a.ready;
  const sending = a.send('new work'), id = sent.at(-1).id, turnId = 'goal';
  tell('turn/started', { turnId, turn: { id: turnId } });
  tell('item/commandExecution/requestApproval', { turnId, command: 'echo goal' }, 81);
  const question = a.state().ask.key;
  put({ id, error: { code: -32602, message: 'already running' } });
  await assert.rejects(sending, (e) => e.uncertain);
  assert.equal(a.state().busy, true);
  a.answer(question, 'decline');
  assert.equal(sent.at(-1).id, 81);
  tell('turn/completed', { turnId, turn: { id: turnId, status: 'completed' } });
  assert.equal(a.state().busy, false);
});

test('an error response immediately followed by an autonomous turn cannot clear its permission', async (t) => {
  for (const gem of [true, false]) {
    const { a, sent, put, tell } = fixture(t, gem);
    await a.ready;
    const sending = a.send('first');
    put({ id: sent.at(-1).id, error: { code: -32602, message: 'first failed' } });
    if (gem) {
      tell('session/request_permission', { toolCall: { toolCallId: 't', kind: 'execute', rawInput: { CommandLine: 'echo new' } },
        options: [{ optionId: 'no', name: 'no', kind: 'reject_once' }] }, 82);
      await sending;
    } else {
      tell('turn/started', { turnId: 'auto', turn: { id: 'auto' } });
      tell('item/commandExecution/requestApproval', { turnId: 'auto', command: 'echo new' }, 82);
      await assert.rejects(sending, /first failed/);
    }
    assert.equal(a.state().busy, true);
    assert.match(a.state().ask.detail, /echo new/);
    a.answer(a.state().ask.key, gem ? 'no' : 'decline');
    assert.equal(sent.at(-1).id, 82);
  }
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

test('ACP edit permission shows the actual changes and never grants a missing, stale or clipped diff', async (t) => {
  const { a, sent, tell, update } = fixture(t, true);
  await a.ready; await a.send('edit');
  const options = ['allow_once', 'reject_once'].map((kind) => ({ kind, name: kind, optionId: kind }));
  const tool = { kind: 'edit', title: 'Edit a.js', toolCallId: 'edit', locations: [{ path: 'a.js' }] };
  const diff = { type: 'diff', path: 'a.js', oldText: 'before', newText: 'after' };
  const ask = (fields) => {
    tell('session/request_permission', { toolCall: { ...tool, ...fields }, options }, 'req');
    return a.state().ask;
  };
  for (const fields of [{},
    { content: [{ ...diff, path: 'other.js' }] }, { content: [{ ...diff, newText: undefined }] }]) {
    const card = ask(fields);
    assert.ok(!card.options.some((o) => o.allow));
    assert.throws(() => a.answer(card.key, 'allow_once'));
    a.answer(card.key, 'reject_once');
  }
  update('tool_call', { ...tool, content: [{ ...diff, newText: 'previous' }] });
  update('tool_call_update', { toolCallId: 'edit', content: [] });
  const cleared = ask({});
  assert.throws(() => a.answer(cleared.key, 'allow_once'));
  a.answer(cleared.key, 'reject_once');
  update('tool_call_update', { ...tool, content: [{ ...diff, newText: 'previous' }] });
  const prior = ask({ content: [diff], rawInput: { file: 'a.js' } });
  assert.match(prior.detail, /a\.js[\s\S]*-before\n\+after/);
  assert.doesNotMatch(prior.detail, /previous/);
  assert.equal(a.snapshot().ask.detail, prior.detail);
  a.answer(prior.key, 'allow_once');
  assert.equal(sent.at(-1).result.outcome.optionId, 'allow_once');
  update('tool_call_update', { toolCallId: 'edit', status: 'completed' });
  assert.equal(a.snapshot().items.at(-1).patch, '-before\n+after');
});

test('ACP uses the complete patch, resolves equivalent targets and blocks undisclosed edits or commands', async (t) => {
  const { a, tell, update } = fixture(t, true);
  await a.ready; await a.send('go');
  const options = ['allow_once', 'reject_once'].map((kind) => ({ kind, name: kind, optionId: kind }));
  let n = 0;
  function check(fields, allowed) {
    tell('session/request_permission', { toolCall: { toolCallId: String(++n), ...fields }, options }, 9);
    const card = a.state().ask;
    if (!allowed) assert.throws(() => a.answer(card.key, 'allow_once'));
    a.answer(card.key, allowed ? 'allow_once' : 'reject_once');
    return card.detail;
  }
  const newText = 'one two three\n'.repeat(250) + 'z'.repeat(40000) + 'END';
  const edit = { kind: 'edit', locations: [{ path: 'C:\\work\\a.js' }] };
  const diff = (path) => [{ type: 'diff', path, newText }];
  for (const p of ['C:/work/a.js', '/C:/work/a.js', 'c:/WORK/./A.js']) {
    const detail = check({ ...edit, content: diff(p) }, true);
    assert.ok(detail.endsWith('END') && !detail.includes('已截断'));
    update('tool_call_update', { toolCallId: String(n), status: 'completed' });
    assert.ok(a.snapshot().items.at(-1).clipped);
  }
  check({ kind: 'edit', locations: [{ path: process.cwd() + '/a.js' }], content: diff('./a.js') }, true);
  const write = check({ ...edit, rawInput: { Path: 'C:/work/a.js', Content: newText, Overwrite: true } }, true);
  assert.match(write, /替换整个文件/);
  assert.equal(write.split('END').length, 2);
  const both = { ...edit, title: 'File a.js', rawInput: { Path: 'C:\\work\\a.js', Content: 'OK' },
    content: [{ type: 'diff', path: '/C:/work/a.js', newText: 'OK' }] };
  assert.equal(check(both, true).split('OK').length, 2);
  check({ ...both, rawInput: { ...both.rawInput, Content: 'different' } }, false);
  update('tool_call', { toolCallId: 'stale', ...edit, rawInput: { Path: 'C:/work/a.js', Content: 'old' } });
  update('tool_call_update', { toolCallId: 'stale', content: [] });
  check({ toolCallId: 'stale' }, false);
  check({ ...edit, content: diff('C:/other/a.js') }, false);
  for (const fields of [{ title: 'Create a.js' }, { title: 'Replace text in a.js' }, { kind: 'other', title: 'Update a.js', locations: edit.locations },
    { kind: 'other', title: 'Unknown' }, { kind: 'execute', title: 'Run command' }, { kind: 'execute', rawInput: { CommandLine: ' ' } }]) check(fields, false);
  update('tool_call', { toolCallId: 'run', kind: 'execute', rawInput: { CommandLine: 'echo OK' } });
  assert.match(check({ toolCallId: 'run' }, true), /echo OK/);
  check({ toolCallId: 'run', rawInput: {} }, false);
  const mcp = { name: 'call_mcp_tool', title: 'MCP Tool echo_marker', kind: 'execute',
    rawInput: { ServerName: 'cmprobe', ToolName: 'echo_marker', Arguments: { marker: 'CM_MCP_OK' } } };
  for (const kind of ['execute', 'other', undefined])
    assert.match(check({ ...mcp, kind }, true), /cmprobe[\s\S]*echo_marker[\s\S]*CM_MCP_OK/);
  check({ kind: 'other', title: 'files.read', rawInput: { path: 'file.txt' } }, true);
  check({ ...mcp, name: 'run_command' }, false);
  check({ ...mcp, rawInput: null, args: mcp.rawInput }, false);
  for (const k of ['ServerName', 'ToolName', 'Arguments']) check({ ...mcp, rawInput: { ...mcp.rawInput, [k]: undefined } }, false);
  update('tool_call', { ...mcp, toolCallId: 'mcp' });
  check({ toolCallId: 'mcp' }, true);
  update('tool_call_update', { toolCallId: 'mcp', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ECHOED' } }] });
  assert.equal(a.snapshot().items.at(-1).output, 'ECHOED');
});

test('ACP approvals follow current arguments and stale buttons cannot authorize a changed command', async (t) => {
  const { a, tell, update, sent } = fixture(t, true);
  await a.ready; await a.send('test');
  const toolCallId = 'tool', args = { CommandLine: 'echo old' };
  const options = ['allow_once', 'reject_once'].map((kind) => ({ kind, optionId: kind, name: kind }));
  update('tool_call', { toolCallId, kind: 'execute', rawInput: args, args });
  tell('session/request_permission', { toolCall: { toolCallId, args: { CommandLine: 'echo new' } }, options }, 42);
  const card = a.state().ask;
  assert.match(card.detail, /echo new/);
  assert.doesNotMatch(card.detail, /echo old/);
  update('tool_call_update', { toolCallId, status: 'pending' });
  assert.equal(a.state().ask.key, card.key);
  update('tool_call_update', { toolCallId, rawInput: { CommandLine: 'echo changed' } });
  assert.throws(() => a.answer(card.key, 'allow_once'));
  assert.ok(!a.state().ask.options.some((o) => o.allow));
  a.answer(a.state().ask.key, 'reject_once');
  tell('session/request_permission', { toolCall: { toolCallId, args, rawInput: { CommandLine: 'different' } }, options }, 43);
  assert.throws(() => a.answer(a.state().ask.key, 'allow_once'));
  update('tool_call_update', { toolCallId, status: 'failed' });
  assert.equal(sent.at(-1).result.outcome.outcome, 'cancelled');
  assert.ok(!a.state().ask);
  const again = { toolCallId: 'retry', kind: 'execute', args };
  tell('session/request_permission', { toolCall: again, options }, 44);
  const first = a.state().ask.key;
  tell('session/request_permission', { toolCall: { ...again, args: { CommandLine: 'echo newer' } }, options }, 45);
  assert.throws(() => a.answer(first, 'allow_once'));
  a.answer(a.state().ask.key, 'reject_once');
  assert.match(a.state().ask.detail, /echo newer/);
  a.answer(a.state().ask.key, 'allow_once');
  assert.equal(sent.at(-1).id, 45);
});

test('ACP retains edit scope across partial updates and rejects a diff for the previous target', async (t) => {
  const { a, tell, update } = fixture(t, true);
  await a.ready; await a.send('edit');
  const toolCall = { toolCallId: 'e' };
  const options = ['allow_once', 'reject_once'].map((kind) => ({ kind, name: kind, optionId: kind }));
  update('tool_call', { ...toolCall, title: 'a.js', locations: [{ path: 'a.js' }] });
  update('tool_call_update', { ...toolCall, kind: 'edit' });
  tell('session/request_permission', { toolCall, options }, 1);
  assert.match(a.state().ask.detail, /a\.js/);
  assert.throws(() => a.answer(a.state().ask.key, 'allow_once'));
  a.answer(a.state().ask.key, 'reject_once');
  const diff = { type: 'diff', path: 'a.js', oldText: 'a', newText: 'b' };
  update('tool_call_update', { ...toolCall, content: [diff] });
  update('tool_call_update', { ...toolCall, locations: [{ path: 'b.js' }] });
  tell('session/request_permission', { toolCall, options }, 2);
  assert.throws(() => a.answer(a.state().ask.key, 'allow_once'));
  a.answer(a.state().ask.key, 'reject_once');
  update('tool_call_update', { ...toolCall, content: [{ ...diff, path: 'b.js' }] });
  tell('session/request_permission', { toolCall, options }, 3);
  assert.match(a.state().ask.detail, /b\.js\n-a\n\+b/);
  a.answer(a.state().ask.key, 'allow_once');
});

test('non-adjacent edits count only changed lines and show both hunks', () => {
  const a = Array.from({ length: 100 }, (_, n) => 'line' + n), b = [...a];
  b[0] = 'first'; b[99] = 'last';
  const e = textEdit('a', a.join('\n'), b.join('\n'));
  assert.deepEqual([e.add, e.del], [2, 2]);
  assert.match(e.patch, /-line0\n\+first[\s\S]*-line99\n\+last/);
  assert.doesNotMatch(e.patch, /line50/);
  b.splice(30, 0, 'extra');
  assert.equal(textEdit('a', a.join('\n'), b.join('\n')).add, 3);
  const middle = 'unchanged\n'.repeat(5000);
  assert.equal(textEdit('a', 'a\n' + middle + 'b', 'x\n' + middle + 'y').add, 2);
});

test('ACP wakes after prompt completion, keeps approvals live and can cancel without a prompt RPC', async (t) => {
  const { a, put, tell, sent, update, events } = fixture(t, true);
  await a.ready; await a.send('start');
  const first = a.state().token;
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  update('usage_update', { used: 1, size: 5 });
  tell('session/update', { sessionId: 'foreign', update: { sessionUpdate: 'tool_call' } });
  assert.equal(a.state().busy, false);
  update('agent_message_chunk', { content: { type: 'text', text: 'woken' } });
  const key = a.state().token;
  assert.ok(key && key !== first && events.at(-1).busy);
  const toolCall = { toolCallId: 'tool', kind: 'execute', rawInput: { CommandLine: 'echo OK' } };
  const options = ['allow_once', 'reject_once'].map((kind) => ({ kind, name: kind, optionId: kind }));
  update('tool_call', toolCall);
  tell('session/request_permission', { toolCall, options }, 10);
  a.answer(a.state().ask.key, 'allow_once');
  assert.equal(sent.at(-1).result.outcome.optionId, 'allow_once');
  update('tool_call_update', { toolCallId: 'tool', status: 'completed' });
  update('agent_message_chunk', { content: { type: 'text', text: 'finished' } });
  update('usage_update', { used: 2, size: 5 });
  await sleep(600);
  assert.deepEqual(a.snapshot().items.map((m) => m.role), ['user', 'done', 'claude', 'tool', 'claude', 'done']);
  assert.equal(a.state().busy, false);
  assert.equal(a.sent, 1);
  tell('session/request_permission', { toolCall, options }, 11);
  assert.ok(a.state().busy && a.state().ask);
  await a.stop(a.state().token);
  assert.equal(sent.at(-2).method, 'session/cancel');
  assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', id: 11, result: { outcome: { outcome: 'cancelled' } } });
  assert.equal(a.state().busy, false);
  assert.ok(a.snapshot().items.at(-1).stopped);
});

test('progress from a known ACP daemon never starts a turn or queues the next prompt', async (t) => {
  const { a, update, put, sent, events } = fixture(t, true);
  await a.ready; await a.send('start');
  const tool = { toolCallId: 'server', kind: 'execute', rawInput: { IsDaemon: true, CommandLine: 'npm start' } };
  update('tool_call', { ...tool, status: 'in_progress' });
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  const row = a.snapshot().items.find((m) => m.role === 'tool');
  for (const fields of [{ toolCallId: tool.toolCallId }, tool]) {
    update('tool_call_update', { ...fields, status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: 'GET /' } }] });
    assert.equal(a.state().busy, false);
    assert.equal(row.output, 'GET /');
    assert.equal(row.status, 'background');
  }
  assert.equal(events.flatMap((f) => f.items).filter((m) => m.role === 'done').length, 1);
  await a.send('next');
  assert.equal(sent.at(-1).params.prompt[0].text, 'next');
  update('tool_call_update', { toolCallId: tool.toolCallId, status: 'in_progress' });
  assert.equal(row.status, 'background');
});

test('cancelling an ACP wake discards the tail and rejects its late permission, then accepts new work', async (t) => {
  const { a, tell, update, sent, put } = fixture(t, true);
  await a.ready;
  const say = (text) => update('agent_message_chunk', { content: { type: 'text', text } });
  say('woken');
  await a.stop(a.state().token);
  say('tail');
  update('agent_thought_chunk', { content: { type: 'text', text: 'late' } });
  tell('session/request_permission', { toolCall: { toolCallId: 'late' }, options: [] }, 91);
  assert.equal(sent.at(-1).result.outcome.outcome, 'cancelled');
  update('usage_update', { size: 100, used: 15 });
  await sleep(600);
  assert.equal(a.state().busy, false);
  assert.deepEqual(a.snapshot().items.map((m) => m.role), ['claude', 'done']);
  assert.equal(a.snapshot().items.at(-1).stopped, true);
  say('next wake');
  assert.equal(a.state().busy, true);
  await a.stop(a.state().token);
  await a.send('next prompt');
  const id = sent.at(-1).id;
  say('yes'); put({ id, result: { stopReason: 'end_turn' } });
  assert.equal(a.snapshot().items.at(-2).text, 'yes');
});

test('Gemini questions offer the actual ACP choices and send a selection instead of enqueueing text', async (t) => {
  const { a, tell, sent } = fixture(t, true);
  await a.ready; await a.send('ask');
  const options = ['甲', '乙', '跳过'].map((name, i) => ({ kind: i === 2 ? 'reject_once' : 'allow_once', name, optionId: String(i) }));
  const title = '选哪种方案？';
  for (const fields of [{ name: 'ask_question', title: 'ask_question', args: { Question: title } }, { kind: 'other', rawInput: { Question: title } }, { kind: 'think' }, {}]) {
    tell('session/request_permission', { toolCall: { toolCallId: 'q', title, ...fields }, options }, 51);
    const card = a.state().ask;
    assert.equal(card.title, title);
    assert.ok(!card.detail);
    assert.deepEqual(card.options.map((o) => o.label), ['甲', '乙', '跳过']);
    await assert.rejects(a.send('乙', a.state().token));
    a.answer(card.key, '1');
    assert.equal(sent.at(-1).result.outcome.optionId, '1');
    assert.equal(a.snapshot().queue.length, 0);
  }
  for (const fields of [{ title: 'Create a.js?' }, { title, kind: 'execute' }, { title, name: 'delete' }, { title, rawInput: { Path: 'a' } }]) {
    tell('session/request_permission', { toolCall: { toolCallId: 'unsafe', ...fields }, options }, 52);
    assert.throws(() => a.answer(a.state().ask.key, '1'));
    a.answer(a.state().ask.key, '2');
  }
});

test('an ACP edit with only args still contributes the file to the changes card', async (t) => {
  const { a, update } = fixture(t, true);
  await a.ready; await a.send('edit');
  update('tool_call', { toolCallId: 'write', kind: 'edit', args: { Path: 'a.js', Content: 'hello' } });
  update('tool_call_update', { toolCallId: 'write', status: 'completed' });
  assert.equal(a.snapshot().items.at(-1).patch, '+hello');
});

test('unchanged approvals send only the key while reconnect snapshots retain the full patch', async (t) => {
  const { a, tell, events } = fixture(t);
  await a.ready; await a.send('patch');
  const diff = 'a'.repeat(500000);
  tell('item/started', { item: { type: 'fileChange', id: 'big', changes: [{ path: 'a', kind: { type: 'add' }, diff }] } });
  tell('item/fileChange/requestApproval', { itemId: 'big' }, 40);
  const card = events.at(-1).ask;
  assert.ok(card.detail.endsWith(diff));
  tell('turn/plan/updated', { plan: [{ step: 'waiting', status: 'inProgress' }] });
  assert.deepEqual(events.at(-1).ask, { key: card.key });
  assert.deepEqual(a.snapshot().ask, card);
  a.answer(card.key, 'decline');
  assert.equal(events.at(-1).ask, null);
});

test('late tool output cannot reopen a completed ACP tool or block a queued follow-up', async (t) => {
  const { a, sent, update } = fixture(t, true);
  await a.ready;
  const toolCallId = 'cmd';
  update('tool_call', { toolCallId, kind: 'execute', title: 'echo', status: 'in_progress' });
  await a.send('next', a.state().token);
  update('tool_call_update', { toolCallId, status: 'completed' });
  update('tool_call_update', { toolCallId, content: [{ type: 'content', content: { type: 'text', text: 'late' } }] });
  update('agent_message_chunk', { content: { type: 'text', text: 'done' } });
  update('usage_update', { size: 100, used: 4 });
  await sleep(600);
  assert.equal(sent.at(-1).method, 'session/prompt');
  assert.equal(sent.at(-1).params.prompt[0].text, 'next');
  const rows = a.snapshot().items.filter((m) => m.role === 'tool');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'completed');
  assert.equal(rows[0].output, 'late');
});

test('late ACP output for a tool evicted from a long turn cannot revive its row', async (t) => {
  const { a, update, events } = fixture(t, true);
  await a.ready; await a.send('start');
  for (let i = 0; i < 1001; i++) update('tool_call', { toolCallId: String(i), kind: 'execute', status: 'completed' });
  assert.ok(a.snapshot().items.length < 1000);
  const n = events.length;
  update('tool_call_update', { toolCallId: '0', content: [{ type: 'content', content: { type: 'text', text: 'late' } }] });
  assert.equal(events.length, n);
});

test('an ACP wake may launch another daemon without blocking the next prompt', async (t) => {
  const { a, update, sent } = fixture(t, true);
  await a.ready;
  const toolCallId = 'second';
  update('tool_call', { toolCallId, kind: 'execute', rawInput: { IsDaemon: true, CommandLine: 'probe' }, status: 'in_progress' });
  update('agent_message_chunk', { content: { type: 'text', text: 'STARTED' } });
  update('usage_update', { used: 10, size: 80 });
  await sleep(600);
  assert.equal(a.state().busy, false);
  assert.equal(a.snapshot().items[0].status, 'background');
  await a.send('next');
  assert.equal(sent.at(-1).method, 'session/prompt');
  update('tool_call_update', { toolCallId, status: 'completed' });
  assert.equal(a.snapshot().items[0].status, 'completed');
});

test('agy daemon completion wakes the session and updates its original tool after an intervening prompt', async (t) => {
  const status = { going: 'busy', lastAt: Date.now() };
  const { a, put, sent, update } = fixture(t, true, null, false, null, () => status);
  await a.ready; await a.send('background');
  const tool = { toolCallId: 'daemon', kind: 'execute', title: 'probe', rawInput: { CommandLine: 'probe', IsDaemon: true } };
  update('tool_call', { ...tool, status: 'in_progress' });
  update('agent_message_chunk', { content: { type: 'text', text: 'STARTED' } });
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  const original = a.snapshot().items.find((m) => m.role === 'tool');
  assert.equal(original.status, 'background');
  await a.send('another');
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  assert.equal(a.state().busy, false);
  update('tool_call_update', { ...tool, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'CM_WAKE_OK' } }] });
  assert.equal(a.state().busy, true);
  const rows = a.snapshot().items.filter((m) => m.role === 'tool');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].call, original.call);
  assert.equal(rows[0].status, 'completed');
  assert.equal(rows[0].output, 'CM_WAKE_OK');
  update('agent_message_chunk', { content: { type: 'text', text: 'Working…' } });
  update('usage_update', { used: 11, size: 80 });
  await sleep(600);
  assert.equal(a.state().busy, true);
  status.going = null;
  update('agent_message_chunk', { content: { type: 'text', text: 'COMPLETED' } });
  update('usage_update', { used: 12, size: 80 });
  await sleep(600);
  assert.equal(a.state().busy, false);
  assert.equal(a.snapshot().items.at(-2).text, 'Working…COMPLETED');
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
    assert.equal(a.snapshot().items.at(-1).stopped, true);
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

test('explicit close is silent while quota errors retain the provider reason', async (t) => {
  const { a, sent, put } = fixture(t, true);
  await a.ready; await a.send('check');
  put({ id: sent.at(-1).id, error: { code: -32000, message: 'RESOURCE_EXHAUSTED quota' } });
  await sleep(0);
  const failure = a.snapshot().items.at(-1);
  assert.equal(failure.error, 'RESOURCE_EXHAUSTED quota');
  assert.equal(failure.stopped, undefined);
  await a.send('next'); await a.close(true);
  assert.equal(a.snapshot().items.at(-1).stopped, true);
  assert.equal(a.snapshot().items.at(-1).status, 'interrupted');
});

test('an explicit rejection differs from losing the connection before the turn acknowledgement', async (t) => {
  for (const cancelled of [true, false]) {
    const { a, sent, put, proc } = fixture(t);
    await a.ready;
    const sending = a.send('ticket');
    if (cancelled) put({ id: sent.at(-1).id, error: { code: -32602, message: 'invalid request' } });
    else proc.emit('close');
    await assert.rejects(sending, (e) => e.uncertain === !cancelled);
  }
});

test('CLI exit releases close while a descendant still has the output pipe', async (t) => {
  const { a, proc } = fixture(t);
  await a.ready;
  proc.stdin.removeAllListeners('finish');
  const closed = a.close();
  proc.emit('exit', 0);
  await closed;
  assert.equal(proc.stdout.destroyed, false);
  proc.stdout.write('background output\n');
  proc.emit('close', 0);
  assert.deepEqual(a.snapshot().items, []);
});

test('wrong resume id, malformed stdio and early exit fail closed', async (t) => {
  await assert.rejects(fixture(t, false, 'wrong').a.ready, /编号/);
  const auth = fixture(t, true);
  auth.put({ id: auth.sent[0].id, error: { code: -32000, message: 'Authentication required' } });
  await assert.rejects(auth.a.ready, /claude-multi new gemini/);
  const { a, proc } = fixture(t, true);
  await a.ready; await a.send('test');
  proc.stdout.write('{"id":1,broken\n');
  assert.equal(a.snapshot().items.at(-1).status, 'failed');
  await assert.rejects(a.send('no'));
  const f = fixture(t);
  f.proc.emit('close', 1);
  await assert.rejects(f.a.ready, /退出/);
});

test('CLI notices and incomplete item notifications do not kill an otherwise valid turn', async (t) => {
  const { a, proc, tell } = fixture(t);
  await a.ready; await a.send('go');
  proc.stdout.write('Update available\n');
  tell('item/started', { item: { type: 'fileChange', id: 'p' } });
  tell('item/fileChange/requestApproval', { itemId: 'p' }, 17);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  a.answer(a.state().ask.key, 'decline');
  tell('item/completed', { item: { type: 'agentMessage', text: 'still running' } });
  assert.equal(a.snapshot().items.at(-1).text, 'still running');
  assert.equal(a.state().busy, true);
});

test('a plan can add new steps after the original ones finished', async (t) => {
  const { a, tell } = fixture(t);
  await a.ready; await a.send('go');
  const plan = [{ step: '甲', status: 'completed' }];
  tell('turn/plan/updated', { plan });
  tell('turn/plan/updated', { plan: [...plan, { step: '乙', status: 'inProgress' }] });
  const tools = a.snapshot().items.filter((m) => m.role === 'tool');
  assert.equal(tools.length, 1);
  assert.match(tools[0].output, /乙/);
  assert.equal(tools[0].status, 'running');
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

test('a live child can ask after its parent finishes, across another turn, until it exits', async (t) => {
  const { a, tell, sent, events } = fixture(t);
  await a.ready; await a.send('review');
  const item = { type: 'subAgentActivity', agentThreadId: 'child', agentPath: 'helper' };
  const child = { threadId: 'child', turnId: 'subturn' };
  tell('item/completed', { item: { ...item, kind: 'started' } });
  tell('turn/started', { ...child, turn: { id: 'subturn' } });
  tell('item/started', { ...child, item: { type: 'fileChange', id: 'edit', changes: [{ path: 'p.js', kind: { type: 'add' }, diff: 'code' }] } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  const row = a.snapshot().items.find((m) => m.agentPath);
  assert.ok(a.hasChildren);
  assert.equal(row.status, 'background');
  tell('item/fileChange/requestApproval', { ...child, itemId: 'edit' }, 31);
  assert.equal(a.state().busy, false);
  assert.match(events.at(-1).ask.title, /helper/);
  assert.match(a.snapshot().ask.detail, /p\.js\n\+code/);
  assert.equal(row.wait, true);
  await assert.rejects(a.send('pending'), /先回答/);
  a.answer(a.state().ask.key, 'decline');
  assert.deepEqual(sent.at(-1), { id: 31, result: { decision: 'decline' } });
  tell('turn/started', { turnId: 'turn-2', turn: { id: 'turn-2' } });
  assert.ok(a.state().busy);
  tell('item/commandExecution/requestApproval', { ...child, command: 'npm test' }, 32);
  const key = a.state().ask.key;
  tell('turn/completed', { turnId: 'turn-2', turn: { id: 'turn-2', status: 'completed' } });
  assert.equal(a.state().busy, false);
  assert.equal(a.state().ask.key, key);
  tell('item/commandExecution/requestApproval', { ...child, turnId: 'old', command: 'stale' }, 33);
  assert.equal(sent.at(-1).error.code, -32600);
  tell('item/completed', { item: { ...item, kind: 'completed' } });
  assert.equal(row.status, 'completed');
  assert.equal(a.hasChildren, false);
  assert.equal(a.state().ask, null);
  assert.throws(() => a.answer(key, 'accept'));
  tell('item/commandExecution/requestApproval', { ...child, command: 'late' }, 34);
  assert.equal(sent.at(-1).error.code, -32600);
});

test("a child's own child can ask, without cutting the parent's sentence or registering the parent as a child", async (t) => {
  const { a, id, tell, sent } = fixture(t);
  await a.ready; await a.send('review');
  const item = { type: 'subAgentActivity', agentThreadId: 'sub', agentPath: '/root/helper/sub' };
  const child = { threadId: 'child', turnId: 'c1' }, sub = { threadId: 'sub', turnId: 's1' };
  const rows = () => a.snapshot().items.filter((m) => m.agentPath).map((m) => [m.agentPath, m.status]);
  tell('item/started', { ...child, item: { ...item, kind: 'started' } }); // an unknown thread can't bring in its own
  assert.equal(a.hasChildren, false);
  tell('item/started', { item: { ...item, agentThreadId: 'child', agentPath: '/root/helper', kind: 'started' } });
  tell('turn/started', { ...child, turn: { id: 'c1' } });
  tell('item/agentMessage/delta', { delta: '前半' });
  tell('item/started', { ...child, item: { ...item, kind: 'started' } });
  tell('item/completed', { ...child, item: { ...item, agentThreadId: id, agentPath: '/root', kind: 'interacted' } });
  tell('item/agentMessage/delta', { delta: '后半' });
  tell('item/completed', { item: { type: 'agentMessage', text: '前半后半' } });
  assert.deepEqual(a.snapshot().items.filter((m) => m.role === 'claude').map((m) => m.text), ['前半后半']);
  assert.deepEqual(rows(), [['/root/helper', 'running'], ['/root/helper/sub', 'running']]);
  tell('turn/started', { ...sub, turn: { id: 's1' } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  tell('turn/completed', { ...child, turn: { id: 'c1', status: 'completed' } });
  tell('item/commandExecution/requestApproval', { ...sub, command: 'npm test' }, 41);
  assert.match(a.state().ask.title, /子任务 \/root\/helper\/sub · /);
  a.answer(a.state().ask.key, 'accept');
  assert.deepEqual(sent.at(-1), { id: 41, result: { decision: 'accept' } });
  tell('turn/completed', { ...sub, turn: { id: 's1', status: 'completed' } });
  assert.deepEqual(rows(), [['/root/helper', 'completed'], ['/root/helper/sub', 'completed']]);
  assert.equal(a.hasChildren, false);
});

test('a child started while the parent is idle is in the background, and its parent can report its end', async (t) => {
  const { a, tell } = fixture(t);
  await a.ready; await a.send('review');
  const item = { type: 'subAgentActivity', agentThreadId: 'sub', agentPath: 'sub' }, child = { threadId: 'child', turnId: 'c1' };
  tell('item/started', { item: { ...item, agentThreadId: 'child', agentPath: 'helper', kind: 'started' } });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  tell('item/started', { ...child, item: { ...item, kind: 'started' } });
  const row = a.snapshot().items.at(-1);
  assert.deepEqual([row.agentPath, row.status, a.state().busy], ['sub', 'background', false]);
  tell('item/completed', { ...child, item: { ...item, kind: 'completed' } });
  assert.equal(a.snapshot().items.find((m) => m.agentPath === 'sub').status, 'completed');
});

test('停止 also stops the children, theirs, and the commands they started', async (t) => {
  const { a, put, tell, sent } = fixture(t);
  await a.ready; await a.send('review');
  const start = (threadId, on) => {
    tell('item/started', { ...on, item: { type: 'subAgentActivity', agentThreadId: threadId, agentPath: threadId, kind: 'started' } });
    tell('turn/started', { threadId, turnId: threadId + '-1', turn: { id: threadId + '-1' } });
  };
  start('child'); start('sub', { threadId: 'child', turnId: 'child-1' });
  tell('item/started', { threadId: 'sub', turnId: 'sub-1', item: { type: 'commandExecution', id: 'cmd', command: 'npm start', processId: '22' } });
  const asked = async (method) => { for (let i = 0; i < 200 && sent.at(-1).method !== method; i++) await sleep(5); assert.equal(sent.at(-1).method, method); };
  const stopping = a.stop(a.state().token);
  tell('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
  await asked('thread/backgroundTerminals/list');
  assert.deepEqual(sent.filter((m) => m.method === 'turn/interrupt').map((m) => m.params),
    [{ threadId: 'session-1', turnId: 'turn-1' }, { threadId: 'child', turnId: 'child-1' }, { threadId: 'sub', turnId: 'sub-1' }]);
  assert.equal(sent.at(-1).params.threadId, 'sub');
  put({ id: sent.at(-1).id, result: { data: [{ itemId: 'cmd', processId: '22' }, { itemId: 'other', processId: '23' }], nextCursor: null } });
  await asked('thread/backgroundTerminals/terminate');
  assert.deepEqual(sent.at(-1).params, { threadId: 'sub', processId: '22' });
  put({ id: sent.at(-1).id, result: { terminated: true } });
  await stopping;
  assert.equal(a.state().busy, false);
  assert.ok(!a.snapshot().items.some((m) => m.role === 'note'));
});

test('finishing normally leaves live commands in the background and unfinished plans incomplete', async (t) => {
  const { a, tell } = fixture(t);
  await a.ready; await a.send('work');
  tell('item/started', { item: { type: 'commandExecution', id: 'cmd', command: 'npm start', processId: '22' } });
  tell('turn/plan/updated', { plan: [{ step: 'check', status: 'inProgress' }] });
  tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  assert.deepEqual(a.snapshot().items.filter((m) => m.role === 'tool').map((m) => m.status), ['background', 'incomplete']);
});

test('only a known live child can request approval, and its questions expire when it ends', async (t) => {
  const { a, tell, sent } = fixture(t);
  await a.ready; await a.send('review');
  const item = { type: 'subAgentActivity', agentThreadId: 'child', agentPath: 'tester' };
  const request = (n) => tell('item/commandExecution/requestApproval', { threadId: 'child', turnId: 'subturn', command: 'npm test' }, n);
  request(1);
  assert.equal(sent.at(-1).error.code, -32600);
  tell('item/completed', { item: { ...item, kind: 'started' } });
  request(2);
  assert.match(a.state().ask.title, /tester/);
  a.answer(a.state().ask.key, 'decline');
  assert.deepEqual(sent.at(-1), { id: 2, result: { decision: 'decline' } });
  request(3);
  const old = a.state().ask.key;
  tell('item/completed', { item: { ...item, kind: 'completed' } });
  assert.equal(a.state().ask, null);
  assert.throws(() => a.answer(old, 'accept'));
  request(4);
  assert.equal(sent.at(-1).error.code, -32600);
  tell('item/completed', { item: { ...item, kind: 'interacted' } });
  request(5);
  assert.match(a.state().ask.title, /tester/);
  assert.throws(() => a.answer(old, 'accept'));
  a.answer(a.state().ask.key, 'accept');
  assert.deepEqual(sent.at(-1), { id: 5, result: { decision: 'accept' } });
});

test('MCP confirmation is visible and cannot be accepted for a form that needs more information', async (t) => {
  const { a, tell, sent } = fixture(t);
  await a.ready; await a.send('review');
  const ask = (properties, tool_params, persist) => tell('mcpServer/elicitation/request', { serverName: 'files', mode: 'form', message: 'Allow?',
    _meta: { tool_name: 'delete_path', tool_params, persist }, requestedSchema: { type: 'object', properties } }, 10);
  for (const missing of [undefined, null, 'hidden', [], { path: 'x'.repeat(33000) }]) {
    ask({}, missing);
    assert.throws(() => a.answer(a.state().ask.key, 'accept'));
    a.answer(a.state().ask.key, 'decline');
  }
  ask({}, { path: 'C:/SECRET_TARGET', options: { recursive: true } });
  assert.match(a.state().ask.title, /files/);
  assert.match(a.state().ask.detail, /Allow[\s\S]*delete_path[\s\S]*C:\/SECRET_TARGET[\s\S]*"recursive": true/);
  assert.throws(() => a.answer(a.state().ask.key, 'session'));
  a.answer(a.state().ask.key, 'accept');
  assert.deepEqual(sent.at(-1), { id: 10, result: { action: 'accept', content: {} } });
  ask({}, { path: 'test' }, ['session']);
  assert.throws(() => a.answer(a.state().ask.key, 'always'));
  a.answer(a.state().ask.key, 'session');
  assert.deepEqual(sent.at(-1).result, { action: 'accept', content: {}, _meta: { persist: 'session' } });
  ask({ address: { type: 'string' } }, {});
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
  a.answer(a.state().ask.key, 'decline');
  assert.equal(sent.at(-1).result.action, 'decline');
  const server = { serverName: 'files', mode: 'form', message: 'Proceed?', requestedSchema: { type: 'object', properties: {} } };
  for (const _meta of [null, undefined]) {
    tell('mcpServer/elicitation/request', { ...server, _meta }, 11);
    assert.equal(a.state().ask.detail, 'Proceed?');
    assert.throws(() => a.answer(a.state().ask.key, 'session'));
    a.answer(a.state().ask.key, 'accept');
    assert.deepEqual(sent.at(-1).result, { action: 'accept', content: {} });
  }
  tell('mcpServer/elicitation/request', { ...server, mode: 'url' }, 12);
  assert.throws(() => a.answer(a.state().ask.key, 'accept'));
});

test('an ACP wake already recorded on disk cannot join both the saved prefix and the live tail', async (t) => {
  const { a, update, put, sent } = fixture(t, true, null, false, () => 41);
  await a.ready; await a.send('start');
  update('agent_message_chunk', { content: { type: 'text', text: 'x'.repeat(1 << 20) } });
  put({ id: sent.at(-1).id, result: { stopReason: 'end_turn' } });
  update('agent_message_chunk', { content: { type: 'text', text: 'late reply' } });
  update('tool_call', { toolCallId: 'next', kind: 'read', title: 'file' });
  assert.equal(a.before, 0);
  assert.equal(a.snapshot().items.filter((m) => m.text === 'late reply').length, 1);
});

test('a growing history cursor alone never discards messages that have not reached disk', async (t) => {
  let persisted = 0;
  const { a, tell } = fixture(t, false, undefined, false, () => persisted);
  await a.ready; await a.send('first');
  tell('item/completed', { item: { type: 'agentMessage', text: 'x'.repeat(1 << 20) } });
  tell('item/completed', { item: { type: 'commandExecution', id: 'late', command: 'test', aggregatedOutput: 'latest result' } });
  tell('item/completed', { item: { type: 'agentMessage', text: 'last answer' } });
  const done = () => tell('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
  done();
  await a.send('second');
  const snap = a.snapshot();
  assert.equal(snap.before, 0);
  assert.equal(snap.items.find((m) => m.role === 'tool').output, 'latest result');
  assert.deepEqual(snap.items.slice(-3).map((m) => m.role), ['claude', 'done', 'user']);
  assert.equal(snap.items.at(-3).text, 'last answer');
  done(); persisted = 49;
  await a.send('third');
  assert.equal(a.before, 49);
  assert.deepEqual(a.snapshot().items.map((m) => m.text), ['third']);
});

test('command fragments are batched, a long turn has a bounded replay and reconnect moves on to disk', async (t) => {
  const { a, tell, events } = fixture(t, false, undefined, false, () => 37);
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
