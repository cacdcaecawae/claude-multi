'use strict';

// One CLI per web conversation. Only the CLI speaks to the provider. No RPC forwarding to the browser.
const { randomUUID } = require('crypto');
const limit = (s, n = 8192) => typeof s !== 'string' ? '' : s.length <= n ? s : s.slice(0, n) + '\n…（已截断）';
const lineCount = (s) => (s ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0);
const signed = (s, sign) => s ? s.replace(/\n$/, '').split('\n').map((l) => sign + l).join('\n') : '';
function codexEdit(c, preview = false) {
  const diff = String(c?.diff ?? ''), kind = c?.kind?.type;
  let add = 0, del = 0, hunk = false, patch = diff;
  if (kind === 'add' || kind === 'delete') {
    if (kind === 'add') add = lineCount(diff); else del = lineCount(diff);
    if (preview) patch = signed(limit(diff), kind === 'add' ? '+' : '-');
  } else {
    for (const l of diff.split('\n')) { if (l.startsWith('@@')) hunk = true; else if (hunk && l[0] === '+') add++; else if (hunk && l[0] === '-') del++; }
  }
  const moved = c?.kind?.move_path;
  if (moved && preview) patch = `原路径 ${c.path}\n${patch}`;
  const edit = { text: String(moved ?? c?.path ?? ''), add, del };
  if (preview) {
    edit.action = moved ? '移动到' : { add: '创建', delete: '删除', update: '修改' }[kind];
    edit.patch = limit(patch);
    if (patch.length > 8192) edit.clipped = true;
  }
  return edit;
}
// ACP supplies the before and after text. Show the changed range without the common prefix and suffix.
function textEdit(file, before, after) {
  const lines = (s) => s ? s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const a = lines(before), b = lines(after);
  let lo = 0, i = a.length, j = b.length;
  while (lo < i && lo < j && a[lo] === b[lo]) lo++;
  while (i > lo && j > lo && a[i - 1] === b[j - 1]) { i--; j--; }
  const patch = [];
  for (let k = lo; k < i && patch.length < 200; k++) patch.push('-' + a[k]);
  for (let k = lo; k < j && patch.length < 200; k++) patch.push('+' + b[k]);
  if (i + j - 2 * lo > patch.length) patch.push('…（已截断）');
  return { text: file, add: j - lo, del: i - lo, patch: limit(patch.join('\n')) };
}
// Codex often wraps even a short command in a long PowerShell invocation. Keep it intact in the expanded row.
function codexCommand(raw, actions) {
  const a = actions?.length === 1 ? actions[0] : null;
  const name = { read: 'Read', listFiles: 'Glob', search: 'Grep' }[a?.type] ?? 'Bash';
  const summary = a?.query || a?.path || a?.command || String(raw ?? '').replace(/^"[^"]*\\(?:powershell|pwsh)\.exe" -Command '(.*)'$/i, '$1');
  const label = summary.split('\n')[0].slice(0, 160);
  return { text: `${name}  ${label}`, ...(raw && label !== raw && { script: limit(raw) }) };
}

function connectAgent(proc, { gem, cwd, resume, emit, historyEnd }) {
  const pending = new Map(), questions = new Map(), calls = new Map(), changes = new Map(), dirty = new Set(), items = [], queue = [];
  let seq = 0, id, turn, started, token, stopping = false, closed = false, before = 0, bytes = 0, clipped = false;
  let part, buffer = '', timer, output = '', title = '', sent = 0, commands = [], initialCommands, model, ctx;
  const current = () => questions.values().next().value?.card;
  const state = () => ({ id, token, busy: !!started, stopping, ask: current() ?? null });
  const publish = (...items) => emit({ ...state(), items });
  function write(message) {
    if (closed || !proc.stdin.writable) throw new Error('对话进程已退出');
    proc.stdin.write(JSON.stringify(gem ? { ...message, jsonrpc: '2.0' } : message) + '\n');
  }
  function request(method, params, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      write({ id, method, params });
      const timer = timeout && setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} 等待超时，请重新打开对话`));
        close(); // the CLI could still be writing this turn
      }, timeout);
      pending.set(id, { resolve, reject, timer });
    });
  }
  const size = (m) => m.text.length + (m.patch?.length ?? 0) + (m.output?.length ?? 0);
  function record(m) {
    if (m.at == null) m.at = Date.now();
    items.push(m);
    bytes += size(m);
    publish(m);
    // Bound reconnect memory even during one huge turn or while the CLI's history store is behind.
    if (items.length > 1000 || bytes > 2 << 20) {
      let keep = items.length;
      bytes = 0;
      do { bytes += size(items[--keep]); } while (keep && bytes < 1 << 20 && items.length - keep < 500);
      if (keep) { clipped = true; items.splice(0, keep); }
    }
  }
  function flush() {
    clearTimeout(timer); timer = null;
    if (buffer) publish({ role: 'chunk', text: buffer });
    buffer = '';
    if (dirty.size) { publish(...dirty); dirty.clear(); }
  }
  function chunk(text) {
    if (!text || typeof text !== 'string') return;
    if (!part) part = { role: 'chunk', text: '', at: Date.now() };
    part.text += text; buffer += text;
    timer ??= setTimeout(flush, 45);
  }
  function reply(text = part?.text) {
    buffer = ''; flush(); // a final message replaces the streamed text
    if (text || part) record({ role: 'claude', text: text || part.text, at: part?.at });
    part = null;
  }
  function tool(key, fields, edits) {
    const prev = calls.get(key);
    if (prev === null) return;
    if (!prev) reply();
    const m = prev ?? { role: 'tool', call: randomUUID(), at: Date.now(), status: 'running', text: 'Tool' };
    Object.assign(m, fields);
    if (edits?.length) changes.set(key, edits);
    dirty.delete(m);
    if (m.status !== 'running') { m.ms ??= Date.now() - m.at; if (prev) bytes += m.output?.length ?? 0; }
    if (prev) publish(m); else { calls.set(key, m); record(m); }
    if (m.status === 'completed') for (const e of changes.get(key) ?? []) record({ role: 'edit', ...e });
    if (m.status !== 'running') { changes.delete(key); calls.set(key, null); }
  }
  function finish(status, error) {
    if (!started) return;
    if (stopping && status === 'completed') status = 'interrupted'; // cancellation can race the last token
    reply();
    for (const m of calls.values()) if (m?.status === 'running') {
      m.status = status === 'completed' && m.text.startsWith('Agent ') ? 'background' : 'stopped'; publish(m);
    }
    const ms = Date.now() - started;
    token = started = turn = null; stopping = false; questions.clear(); calls.clear(); changes.clear();
    if (error) record({ role: 'note', text: limit(error, 1000) });
    record({ role: 'done', text: String(ms), status, continuing: status === 'completed' && queue.length > 0 });
    if (queue.length) {
      // Never run a follow-up after an interrupted/failed prompt.
      const next = status === 'completed' && queue.shift();
      if (!next) for (const q of queue.splice(0)) record({ role: 'note', text: '排队消息未发送\n' + q.text });
      emit({ ...state(), items: [], queue });
      if (next) send(next.text).catch((e) => record({ role: 'note', text: '未发送：' + e.message + '\n' + next.text }));
    }
  }
  function ask(rpc, p, method) {
    const card = { key: randomUUID() };
    const m = calls.get(gem ? p.toolCall?.toolCallId : p.itemId);
    let decide, incomplete;
    if (method === 'session/request_permission' && gem) {
      const t = p.toolCall ?? {};
      card.title = t.title || m?.text || 'Gemini 请求授权';
      card.detail = JSON.stringify(t.rawInput ?? t.locations, null, 2) ?? '';
      incomplete = !t.title && !m && !card.detail;
      const options = p.options.filter((o) => ['allow_once', 'reject_once'].includes(o.kind));
      card.options = options.map((o) => ({ value: o.optionId, label: o.name, allow: o.kind === 'allow_once' }));
      decide = (v) => ({ outcome: v == null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: v } });
    } else if (method === 'item/tool/requestUserInput' && !gem) {
      card.title = 'GPT 需要你补充信息';
      card.questions = p.questions.map((q) => ({ id: q.id, text: q.question, options: q.options, secret: !!q.isSecret, other: q.isOther }));
      decide = (v) => ({ answers: Object.fromEntries(card.questions.map((q, i) => {
        const text = v?.[i];
        if (!text?.trim() || text.length > 8192 || (q.options?.length && !q.other && !q.options.some((o) => o.label === text))) throw new Error('请完整回答问题');
        return [q.id, { answers: [text] }];
      })) });
    } else if (!gem && ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(method)) {
      const permission = method === 'item/permissions/requestApproval', file = method === 'item/fileChange/requestApproval';
      const edits = file && changes.get(p.itemId);
      card.title = permission ? 'GPT 请求本轮权限' : file ? '允许修改文件？' : p.kind === 'writeStdin' ? '允许向终端输入？' : '允许执行命令？';
      const scope = permission ? JSON.stringify(p.permissions, null, 2) : file ? edits?.map((e) => e.action + ' ' + e.text + '\n' + e.patch).join('\n')
        : [p.command, p.networkApprovalContext && JSON.stringify(p.networkApprovalContext)].filter(Boolean).join('\n');
      incomplete = !scope?.trim() || file && edits.some((e) => e.clipped || !e.action || !e.text);
      card.detail = [p.reason, p.environmentId, p.cwd, p.grantRoot && '请求在本次会话中写入目录 ' + p.grantRoot, scope].filter(Boolean).join('\n');
      card.options = [{ value: 'accept', label: permission ? '本轮允许' : '允许一次', allow: true }, { value: 'decline', label: '拒绝' }];
      if (p.availableDecisions) card.options = card.options.filter((o) => p.availableDecisions.includes(o.value));
      decide = (v) => permission ? { permissions: v === 'accept' ? p.permissions : {}, scope: 'turn' } : { decision: v ?? 'cancel' };
    } else return write({ id: rpc, error: { code: -32601, message: 'Unsupported client request' } });
    if (card.options) {
      if (incomplete || card.detail.length > 32768 || card.title.length > 4096) {
        card.options = card.options.filter((o) => !o.allow);
        card.title = '无法完整显示授权范围，请拒绝或停止本轮';
        card.detail = limit(card.detail, 32768);
      }
      if (card.options.every((o) => o.allow)) card.options.push({ value: null, label: gem ? '取消' : '取消本轮' });
    }
    questions.set(rpc, { card, decide, m });
    if (m) m.wait = true;
    publish(...(m ? [m] : []));
  }
  function resolved(rpc) {
    const q = questions.get(rpc);
    if (!q) return;
    questions.delete(rpc);
    if (q.m) q.m.wait = false;
    publish(...(q.m ? [q.m] : []));
  }
  function answer(key, value) {
    const [rpc, q] = questions.entries().next().value ?? [];
    if (!q || key !== q.card.key || stopping) throw new Error('问题已失效，请刷新后重试');
    if (q.card.options ? !q.card.options.some((o) => o.value === value) : !Array.isArray(value) || !value.every((v) => typeof v === 'string')) throw new Error('选项无效');
    write({ id: rpc, result: q.decide(value) });
    resolved(rpc);
  }
  function codexEvent(method, p) {
    if (method === 'turn/started') { turn = p.turn.id; return; }
    if (method === 'turn/completed') return finish(p.turn.status, p.turn.error?.message);
    if (method === 'serverRequest/resolved') return resolved(p.requestId);
    if (method === 'item/agentMessage/delta') return chunk(p.delta);
    if (method === 'item/commandExecution/outputDelta') {
      const t = calls.get(p.itemId);
      if (t?.status === 'running' && !(t.output?.length >= 8192)) {
        t.output = limit((t.output ?? '') + p.delta);
        dirty.add(t);
        timer ??= setTimeout(flush, 70);
      }
      return;
    }
    if (method === 'turn/plan/updated') return tool('$plan', { text: 'Plan  执行计划', status: p.plan.every((s) => s.status === 'completed') ? 'completed' : 'running',
      output: limit(p.plan.map((s) => (s.status === 'completed' ? '✓ ' : s.status === 'inProgress' ? '▶ ' : '○ ') + s.step).join('\n')) });
    if (method !== 'item/started' && method !== 'item/completed') return;
    const i = p.item, done = method === 'item/completed';
    if (i.type === 'agentMessage') { if (done) reply(i.text); return; }
    if (i.type === 'contextCompaction' && done) return record({ role: 'note', text: '更早的内容已压缩' });
    let text, output, edits, script;
    switch (i.type) {
      case 'commandExecution': ({ text, script } = codexCommand(i.command, i.commandActions)); output = i.aggregatedOutput; break;
      case 'fileChange':
        text = 'Edit  ' + i.changes.map((c) => c.path).join(', ');
        edits = i.changes.map((c) => codexEdit(c, true)); break;
      case 'webSearch': text = 'WebSearch  ' + i.query; break;
      case 'imageView': text = 'Read  ' + i.path; break;
      case 'mcpToolCall': text = `MCP  ${i.server}.${i.tool}`; output = i.error?.message; break;
      case 'dynamicToolCall': text = 'Tool  ' + i.tool; break;
      case 'subAgentActivity':
        return tool('$agent:' + i.agentThreadId, { text: 'Agent  ' + i.agentPath,
          status: i.kind === 'completed' ? 'completed' : i.kind === 'interrupted' ? 'stopped' : 'running' });
      case 'collabAgentToolCall':
        text = 'Agent  ' + [i.tool, i.prompt].filter(Boolean).join(' · ');
        output = Object.entries(i.agentsStates ?? {}).map(([k, s]) => `${k} · ${s.status} ${s.message ?? ''}`).join('\n'); break;
      default: return;
    }
    const failed = ['failed', 'declined', 'denied'].includes(i.status) || i.exitCode != null && i.exitCode !== 0;
    tool(i.id, { text: limit(text, 512), status: !done ? 'running' : failed ? 'failed' : 'completed',
      ms: i.durationMs, code: i.exitCode, script, ...(output && { output: limit(output) }) }, edits);
  }
  function acpEvent(u) {
    const event = u.sessionUpdate;
    if (event === 'agent_message_chunk' && u.content.type === 'text') return chunk(u.content.text);
    if (event === 'plan') return codexEvent('turn/plan/updated', { plan: u.entries.map((e) => ({ step: e.content, status: e.status === 'in_progress' ? 'inProgress' : e.status })) });
    if (event !== 'tool_call' && event !== 'tool_call_update') return;
    const key = u.toolCallId, prev = calls.get(key);
    const name = { read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', execute: 'Bash', search: 'Grep', fetch: 'WebFetch', think: 'Plan' }[u.kind] ?? prev?.text.split(' ')[0] ?? 'Tool';
    const content = u.content ?? [], edits = content.filter((c) => c.type === 'diff' && c.path).map((c) => textEdit(c.path, c.oldText, c.newText));
    const output = name === 'Bash' || u.status === 'failed' ? content.filter((c) => c.type === 'content' && c.content?.type === 'text').map((c) => c.content.text).join('\n') : '';
    tool(key, { text: limit(u.title || !prev ? name + '  ' + (u.title ?? '') : prev.text, 512),
      status: ['completed', 'failed'].includes(u.status) ? u.status : 'running', ...(output && { output: limit(output) }) }, edits);
  }
  function receive(message) {
    const { id: rpc, method, params: p, result, error } = message;
    if (!method) {
      const req = pending.get(rpc);
      if (!req) return;
      clearTimeout(req.timer); pending.delete(rpc);
      if (gem && error?.code === -32000) req.reject(new Error('Gemini 需要登录，请在电脑上运行 claude-multi new gemini，重新登录这个 Google 账号'));
      else if (error) req.reject(new Error(limit(error.message, 500) || '请求失败'));
      else req.resolve(result);
      return;
    }
    // The command list can arrive in the same read as session/new, before init resumes.
    if (gem && method === 'session/update' && !id && p?.update?.sessionUpdate === 'available_commands_update') {
      initialCommands = message;
      return;
    }
    if (gem && method === 'session/update' && id && p?.sessionId === id) {
      const u = p.update;
      if (u.sessionUpdate === 'available_commands_update') {
        commands = u.availableCommands.map((c) => ({ name: c.name, hint: c.input?.hint ?? '', desc: c.description }));
        return emit({ ...state(), items: [], commands });
      }
      if (u.sessionUpdate === 'config_option_update') model = u.configOptions.find((o) => o.category === 'model')?.currentValue ?? model;
      if (u.sessionUpdate === 'usage_update' && u.size > 0) ctx = Math.round(100 * u.used / u.size);
    }
    if (!started || !id || (gem ? p?.sessionId : p?.threadId) !== id || !gem && turn && (p.turnId ?? p.turn?.id ?? turn) !== turn) {
      if (rpc != null) write({ id: rpc, error: { code: -32600, message: 'Inactive session' } });
      return;
    }
    if (rpc != null) {
      if (stopping && gem && method === 'session/request_permission') return write({ id: rpc, result: { outcome: { outcome: 'cancelled' } } });
      return ask(rpc, p, method);
    }
    if (!gem) codexEvent(method, p);
    else if (method === 'session/update') acpEvent(p.update);
  }
  const exited = new Promise((resolve) => proc.once('close', resolve));
  function failed(e) {
    if (closed) return;
    closed = true;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(e); }
    pending.clear();
    finish('failed', e.message);
  }
  function close() {
    if (!closed) {
      failed(new Error('对话进程已退出'));
      proc.stdin.end();
      const kill = setTimeout(() => proc.kill(), 2500);
      exited.then(() => clearTimeout(kill));
    }
    return exited;
  }
  proc.once('error', failed);
  proc.stdin.on('error', close);
  proc.stderr.resume(); // stderr can contain local paths and auth diagnostics
  proc.once('close', () => failed(new Error('对话进程已退出，请检查 CLI 版本和登录状态')));
  proc.stdout.setEncoding('utf8').on('data', (data) => {
    if (closed) return;
    output += data;
    let start = 0, end;
    try {
      while ((end = output.indexOf('\n', start)) >= 0) {
        const line = output.slice(start, end).trim(); start = end + 1;
        if (line) receive(JSON.parse(line));
      }
      output = output.slice(start);
      if (output.length > 16 << 20) close();
    } catch { close(); }
  });
  async function init() {
    const clientInfo = { name: 'claude_multi', version: '1.0.0' };
    if (gem) {
      const info = await request('initialize', { clientInfo, protocolVersion: 1, clientCapabilities: {} });
      if (info.protocolVersion !== 1) throw new Error('当前 agy 版本不支持 ACP v1');
      const cap = info.agentCapabilities;
      const method = !resume ? 'session/new' : cap?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
      if (method === 'session/load' && !cap?.loadSession) throw new Error('当前 agy 版本不支持恢复对话');
      const session = await request(method, { cwd, mcpServers: [], ...(resume && { sessionId: resume }) });
      id = session?.sessionId ?? resume;
      model = session?.configOptions?.find((o) => o.category === 'model')?.currentValue;
    } else {
      await request('initialize', { clientInfo });
      write({ method: 'initialized', params: {} });
      const r = await request(resume ? 'thread/resume' : 'thread/start', { cwd, ...(resume && { threadId: resume, excludeTurns: true }) });
      id = r.thread.id;
      model = r.model;
    }
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || resume && id !== resume) throw new Error('对话编号不匹配');
    if (resume) before = historyEnd(id);
    if (initialCommands) { receive(initialCommands); initialCommands = null; }
    return id;
  }
  async function send(text, active) {
    if (closed || !id) throw new Error('对话还没连接好');
    if (typeof text !== 'string' || !text.trim() || text.length > 1 << 20) throw new Error('消息为空或过长');
    if (active && token !== active) throw new Error('对话轮次已变化，请确认后再发');
    if (started) {
      if (!active || stopping || questions.size) throw new Error('上条消息还在处理中，等完成后再发送');
      if (gem) {
        if (queue.length >= 20 || queue.reduce((n, q) => n + q.text.length, text.length) > 1 << 20) throw new Error('排队的消息太多，请稍后再试');
        queue.push({ text, at: Date.now() });
        emit({ ...state(), items: [], queue });
      } else {
        if (!turn) throw new Error('对话正在启动，请稍后再试');
        await request('turn/steer', { threadId: id, expectedTurnId: turn, input: [{ type: 'text', text, text_elements: [] }] });
        record({ role: 'user', text });
      }
      return;
    }
    // Reconnect replays the saved prefix and this live tail once. A page already connected keeps its own older items.
    if (clipped || items.length > 500 || bytes > 1 << 20) {
      const end = historyEnd(id);
      if (end > before) { before = end; items.length = 0; bytes = 0; clipped = false; }
    }
    const key = token = randomUUID();
    started = Date.now(); sent++; title ||= limit(text.split('\n')[0], 100);
    record({ role: 'user', text });
    try {
      if (gem) {
        request('session/prompt', { sessionId: id, prompt: [{ type: 'text', text }] }, 0).then(({ stopReason }) => {
          if (stopReason === 'cancelled') finish('interrupted');
          else if (stopReason === 'end_turn') finish('completed');
          else finish('failed', '本轮提前结束：' + stopReason);
        }).catch((e) => finish('failed', e.message));
      } else {
        const r = await request('turn/start', { threadId: id, input: [{ type: 'text', text, text_elements: [] }] });
        if (token === key) { turn = r.turn.id; publish(); }
      }
    } catch (e) { if (token === key) finish('failed', e.message); throw e; }
  }
  async function stop(key) {
    if (!started || stopping) return;
    if (key !== token) throw new Error('对话已进入下一轮，请重试');
    if (!gem && !turn) throw new Error('对话正在启动，请稍后再试');
    stopping = true; publish();
    try {
      if (gem) {
        write({ method: 'session/cancel', params: { sessionId: id } });
        for (const rpc of questions.keys()) write({ id: rpc, result: { outcome: { outcome: 'cancelled' } } });
        questions.clear(); publish();
      } else await request('turn/interrupt', { threadId: id, turnId: turn });
    } catch (e) { stopping = false; publish(); throw e; }
  }
  function snapshot() {
    const tail = items.slice();
    if (clipped) tail.unshift({ role: 'note', text: '本轮过程很长，重连时只显示最近的部分' });
    if (part) tail.push({ ...part, text: part.text.slice(0, part.text.length - buffer.length) });
    return { ...state(), before, queue, commands, items: tail, reset: true };
  }
  return { ready: init().catch((e) => { close(); throw e; }), close, send, stop, answer, state, snapshot,
    get before() { return before; }, get title() { return title; }, get sent() { return sent; }, get line() { return { model, ctx }; } };
}

module.exports = { connectAgent, codexCommand, codexEdit, textEdit, limit };
