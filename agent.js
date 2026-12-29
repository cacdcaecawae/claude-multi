'use strict';

// One CLI per web conversation. Only the CLI speaks to the provider. No RPC forwarding to the browser.
const { randomUUID } = require('crypto');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const limit = (s, n = 8192) => typeof s !== 'string' ? '' : s.length <= n ? s : s.slice(0, n) + '\n…（已截断）';
const lineCount = (s) => (s ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0);
const signed = (s, sign) => s ? s.replace(/\n$/, '').split('\n').map((l) => sign + l).join('\n') : '';
function codexEdit(c, preview = false, full = false) {
  const diff = String(c?.diff ?? ''), kind = c?.kind?.type;
  let add = 0, del = 0, hunk = false, patch = diff;
  if (kind === 'add' || kind === 'delete') {
    if (kind === 'add') add = lineCount(diff); else del = lineCount(diff);
    if (preview) patch = signed(full ? diff : limit(diff), kind === 'add' ? '+' : '-');
  } else {
    for (const l of diff.split('\n')) { if (l.startsWith('@@')) hunk = true; else if (hunk && l[0] === '+') add++; else if (hunk && l[0] === '-') del++; }
  }
  const moved = c?.kind?.move_path;
  if (moved && preview) patch = `原路径 ${c.path}\n${patch}`;
  const edit = { text: String(moved ?? c?.path ?? ''), add, del };
  if (preview) {
    edit.action = moved ? '移动到' : { add: '创建', delete: '删除', update: '修改' }[kind];
    edit.patch = full ? patch : limit(patch);
    if (typeof c?.diff !== 'string' || typeof c.path !== 'string' || !c.path.trim()
      || !full && patch.length > 8192 || kind === 'update' && !moved && !diff) edit.clipped = true;
  }
  return edit;
}
// Trim the common ends, then find matching lines inside the change. Bound the work for large rewrites.
function textEdit(file, before, after, full = false) {
  const lines = (s) => s ? s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const a = lines(before), b = lines(after);
  let lo = 0, i = a.length, j = b.length;
  while (lo < i && lo < j && a[lo] === b[lo]) lo++;
  while (i > lo && j > lo && a[i - 1] === b[j - 1]) { i--; j--; }
  const w = j - lo + 1, cells = (i - lo + 1) * w;
  const match = i > lo && j > lo && cells <= 1 << 20 ? new Uint16Array(cells) : null;
  if (match) for (let x = i - 1; x >= lo; x--) for (let y = j - 1; y >= lo; y--) {
    const k = (x - lo) * w + y - lo;
    match[k] = a[x] === b[y] ? 1 + match[k + w + 1] : Math.max(match[k + w], match[k + 1]);
  }
  let add = 0, del = 0, gap = false, patch = '', clipped = false;
  for (let x = lo, y = lo; x < i || y < j;) {
    if (x < i && y < j && a[x] === b[y]) { gap = true; x++; y++; continue; }
    if (gap && !clipped) patch += `@@ -${x + 1} +${y + 1} @@\n`;
    gap = false;
    const k = (x - lo) * w + y - lo;
    const minus = x < i && (y === j || (match ? match[k + w] >= match[k + 1] : i - x >= j - y));
    const line = minus ? a[x++] : b[y++];
    if (minus) del++; else add++;
    if (!full && (add + del > 200 || patch.length + line.length + 1 > 8192)) clipped = true;
    if (!clipped) patch += (minus ? '-' : '+') + line + '\n';
  }
  if (clipped) patch += '…（已截断）\n';
  if (full && before && after && before.endsWith('\n') !== after.endsWith('\n')) patch += after.endsWith('\n') ? '+（文件末尾换行）\n' : '-（文件末尾换行）\n';
  return { text: file, add, del, patch: patch.slice(0, -1), ...(clipped && { clipped }) };
}
// agy sends args and rawInput together or separately. Never pair the old copy with new arguments.
function acpTool(prev, update) {
  const { args, rawInput = args, ...fields } = update ?? {};
  if (rawInput === undefined) return { ...prev, ...fields };
  return { ...prev, ...fields, rawInput, conflicting: args !== undefined && !isDeepStrictEqual(args, rawInput) };
}
function acpDiffs(t) {
  const diffs = t.content?.filter((c) => c?.type === 'diff') ?? [];
  const { rawInput: raw = t.args } = t;
  if (t.content == null && typeof raw?.Path === 'string' && typeof raw.Content === 'string') {
    diffs.push({ path: raw.Path, newText: raw.Content });
  }
  return diffs;
}
function acpEdit(c, full = false) {
  return typeof c.path === 'string' && typeof c.newText === 'string' && (c.oldText == null || typeof c.oldText === 'string')
    ? textEdit(c.path, c.oldText, c.newText, full) : { text: '', patch: '', clipped: true };
}
function acpPath(cwd, file) {
  if (typeof file !== 'string' || !file.trim()) return '';
  // agy reports both C:\dir\file and /C:/dir/file for the same edit.
  const clean = (s) => s.replace(/^\/(?=[a-z]:[\\/])/i, '');
  if (process.platform === 'win32' || /^\/?[a-z]:[\\/]/i.test(file) || /^\/?[a-z]:[\\/]/i.test(cwd))
    return path.win32.resolve(clean(cwd), clean(file)).toLowerCase();
  return path.posix.resolve(cwd, file);
}
// Codex often wraps even a short command in a long PowerShell invocation. Keep it intact in the expanded row.
function codexCommand(raw, actions) {
  const a = actions?.length === 1 ? actions[0] : null;
  const name = { read: 'Read', listFiles: 'Glob', search: 'Grep' }[a?.type] ?? 'Bash';
  const summary = a?.query || a?.path || a?.command || String(raw ?? '').replace(/^"[^"]*\\(?:powershell|pwsh)\.exe" -Command '(.*)'$/i, '$1');
  const label = String(summary).split('\n')[0].slice(0, 160);
  return { text: `${name}  ${label}`, ...(raw && label !== raw && { script: limit(raw) }) };
}

// Only named profiles. The browser never supplies a policy or handles automatic approvals.
const CODEX_MODES = [
  { value: 'ask', name: '请求批准', description: '默认只读。改文件、联网或执行需要额外权限的命令前先问你。',
    params: { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' } },
  { value: 'auto', name: '帮我批准', description: '由 Codex 评估风险并处理审批，仍可能需要你确认。',
    params: { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' } },
  { value: 'full', name: '完全访问', description: '可以修改任意文件、联网和执行命令，不再逐次询问。',
    params: { permissions: ':danger-full-access', approvalPolicy: 'never' } },
];
const GEM_MODES = new Map([
  ['default', ['请求批准', '改文件或执行命令前先问你。已经允许的操作会直接执行。']],
  ['accept-edits', ['允许编辑', '自动批准文件编辑，其他需要权限的操作仍会问你。']],
  ['auto', ['帮我批准', '由 Gemini 审核权限请求，敏感操作仍需确认。']],
  ['full', ['完全访问', '允许 Gemini 自动改文件和执行命令，不再逐次询问。']],
]);
const catalogReads = ['model/list', 'permissionProfile/list', 'configRequirements/read', 'collaborationMode/list'];
function connectAgent(proc, { gem, cwd, resume, emit: sendFrame, historyEnd, savedThrough, wakeStatus, restartGem, resumeQuestions, dismissQuestion }) {
  const pending = new Map(), questions = new Map(), calls = new Map(), changes = new Map(), dirty = new Set(), items = [], queue = [];
  let seq = 0, id, turn, started, token, stopping = false, closed = false, before = 0, bytes = 0, clipped = false;
  let part, buffer = '', timer, output = '', title = '', sent = 0, commands = [], initialCommands, model, ctx;
  let settings, updating = false, onSettings, threadSettings, models = [], modes = [], canPlan = false;
  let available = [], nextMode, gemFull = false, nativeMode, canResume = false;
  // Codex may keep working or finish without sleeping after an async question.
  const followUps = [];
  let steering;
  let lastTurn, saved = 0, pushed, quiet, cancelledWake = false, sentAsk;
  const processes = new Map(), acpTools = new Map(), children = new Map();
  let draining;
  const current = () => closed ? null : questions.size ? questions.values().next().value.card ?? null : followUps[0] ?? null;
  function addQuestion(item) {
    const qs = item?.questions;
    if (!Array.isArray(qs) || !qs.length || !qs.every((q) => typeof q?.title === 'string' && q.title.trim() &&
      (q.options == null || Array.isArray(q.options) && q.options.every((v) => typeof v === 'string')))) return;
    if (item.id && followUps.some((a) => a.itemId === item.id)) return;
    followUps.push({ key: randomUUID(), itemId: item.id, async: true, title: 'GPT 需要你补充信息', questions: qs.map((q) =>
      ({ text: q.title, options: q.options?.map((label) => ({ label })), other: true })) });
  }
  const state = () => ({ id, token, busy: !!started, stopping, ask: current() });
  function emit(frame) {
    // Cards are immutable per key. A new connection always gets the full card in snapshot().
    const key = frame.ask?.key;
    if (key && key === sentAsk) frame.ask = { key };
    sentAsk = key;
    sendFrame(frame);
  }
  const publish = (...items) => emit({ ...state(), items });
  function write(message) {
    if (closed || !proc.stdin.writable) throw new Error('对话进程已退出');
    proc.stdin.write(JSON.stringify(gem ? { ...message, jsonrpc: '2.0' } : message) + '\n');
  }
  function request(method, params, timeout = 30000, onResult) {
    const id = ++seq;
    write({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = timeout && setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error(`${method} 等待超时，请重新打开对话`), { uncertain: true }));
        if (!catalogReads.includes(method) && !method.startsWith('thread/backgroundTerminals/') && !(method === 'thread/resume' && id)) close(); // the CLI could still be writing this turn
      }, timeout);
      pending.set(id, { method, resolve, reject, timer, onResult, token });
    });
  }
  // Send the catalog only on changes and reconnect. An open picker on another device may be stale.
  function showSettings(controls = available) {
    available = controls;
    if (nextMode) controls = controls.map((c) => c.field !== 'mode' || c.value === nextMode ? c :
      { ...c, activeValue: c.value ?? '', activeName: c.options.find((o) => o.value === c.value)?.name ?? c.name, value: nextMode });
    if (closed || isDeepStrictEqual(settings?.controls, controls)) return;
    settings = { rev: (settings?.rev ?? 0) + 1, controls };
    emit({ ...state(), items: [], settings });
    onSettings?.();
  }
  function acpSettings(options) {
    if (!Array.isArray(options)) return;
    nativeMode = undefined;
    const controls = [];
    for (const o of options) {
      const field = o?.category ?? o?.id;
      if (field === 'model') model = o.currentValue;
      if (!['model', 'thought_level', 'mode'].includes(field) || typeof o.id !== 'string' ||
          o.type !== 'select' || !Array.isArray(o.options)) continue;
      let choices = o.options.flatMap((group) => Array.isArray(group?.options) ? group.options : [group])
        .filter((x) => typeof x?.value === 'string').map(({ value, name, description }) => ({ value, name, description }));
      if (field === 'mode') {
        nativeMode = o.currentValue;
        const offered = new Set(choices.map((c) => c.value));
        // agy's Full access is a process flag. It still reports the native selector as "default".
        choices = [...GEM_MODES].filter(([v]) => v === 'full' ? restartGem && canResume && offered.has('default') : offered.has(v))
          .map(([value, [name, description]]) => ({ value, name, description }));
        if (choices.length) controls.push({ field, id: o.id, value: gemFull ? 'full' : nativeMode, options: choices,
          ...(offered.has('plan') && { plan: true }), ...(nativeMode === 'plan' && { name: '规划模式' }) });
      } else if (choices.length) controls.push({ field, id: o.id, value: o.currentValue, options: choices });
    }
    showSettings(controls);
  }
  function codexSettings(s) {
    threadSettings = s;
    model = s.model;
    const active = models.find((m) => m.model === model), sandbox = s.sandboxPolicy ?? s.sandbox;
    const profile = s.activePermissionProfile?.id ?? (!sandbox?.networkAccess && !sandbox?.writableRoots?.length &&
      { readOnly: ':read-only', workspaceWrite: ':workspace', dangerFullAccess: ':danger-full-access' }[sandbox?.type]);
    const mode = CODEX_MODES.find(({ params: p }) => p.permissions === profile && p.approvalPolicy === s.approvalPolicy &&
      (p.approvalPolicy === 'never' || p.approvalsReviewer === s.approvalsReviewer));
    const controls = [{ field: 'model', value: model, options: models.map((m) => ({ value: m.model, name: m.displayName || m.model })) }];
    if (active?.supportedReasoningEfforts?.length) controls.push({ field: 'thought_level', value: s.effort ?? s.reasoningEffort ?? active.defaultReasoningEffort, defaultValue: active.defaultReasoningEffort,
      options: active.supportedReasoningEfforts.map((e) => ({ value: e.reasoningEffort, description: e.description })) });
    if (active?.serviceTiers?.some((tier) => tier.id === 'priority'))
      controls.push({ field: 'speed', value: s.serviceTier === 'priority' ? 'priority' : 'default', options: [{ value: 'default' }, { value: 'priority' }] });
    if (canPlan) controls.push({ field: 'plan', value: s.collaborationMode?.mode ?? 'default', options: [{ value: 'default' }, { value: 'plan' }] });
    controls.push({ field: 'mode', value: mode?.value, name: mode?.name ?? '自定义权限', options: modes });
    showSettings(controls);
  }
  async function loadCatalog() {
    // Optional discovery must never delay the first message or break an older CLI.
    const [list, profiles, config, collaboration] = await Promise.all(catalogReads.map((method) =>
      request(method, method === 'model/list' ? { limit: 100 } : {}, 10000).catch(() => null)));
    if (closed) return;
    canPlan = ['default', 'plan'].every((v) => collaboration?.data?.some((c) => c.mode === v));
    models = list?.data?.filter((m) => !m.hidden && typeof m.model === 'string') ?? [];
    const req = config?.requirements;
    if (config && profiles?.data) modes = CODEX_MODES.filter(({ params: p }) =>
      profiles.data.some((x) => x.id === p.permissions && x.allowed) &&
      (!req?.allowedApprovalPolicies || req.allowedApprovalPolicies.includes(p.approvalPolicy)) &&
      (!p.approvalsReviewer || !req?.allowedApprovalsReviewers || req.allowedApprovalsReviewers.includes(p.approvalsReviewer))
    ).map(({ value, name, description }) => ({ value, name, description }));
    codexSettings(threadSettings);
  }
  const offered = (control, value) => control?.options.some((o) => o.value === value) || control?.plan && value === 'plan';
  async function configure({ field, value, rev, confirmed }) {
    if (closed || !id || !settings || settings.rev !== rev) throw new Error('对话设置已变化，请重新选择');
    const busy = started || questions.size || children.size;
    if (updating || busy && field !== 'mode') throw new Error('请等对话和子任务空闲后再修改设置');
    const control = available.find((c) => c.field === field);
    if (typeof value !== 'string' || !offered(control, value))
      throw new Error('当前对话不支持这个选项');
    if (value === (field === 'mode' && nextMode || control.value)) return;
    if (field === 'mode' && confirmed !== true) throw new Error('请先确认权限变更');
    if (field === 'mode' && (busy || gem && (gemFull || value === 'full') || value === control.value)) {
      nextMode = value === control.value ? undefined : value;
      return showSettings();
    }
    if (field === 'mode') nextMode = undefined;
    return applySetting(control, value);
  }
  async function applySetting({ field, id: configId }, value) {
    const rev = settings.rev;
    updating = true;
    try {
      if (gem) {
        await setGemOption(configId, value);
      } else {
        let change;
        if (field === 'mode') change = CODEX_MODES.find((m) => m.value === value).params;
        else if (field === 'plan') change = { collaborationMode: { mode: value, settings: {
          model, reasoning_effort: threadSettings.effort ?? threadSettings.reasoningEffort ?? null, developer_instructions: null } } };
        else if (field === 'thought_level') change = { effort: value };
        else if (field === 'speed') change = { serviceTier: value === 'default' ? null : value };
        else {
          change = { model: value };
          // Codex can retain an incompatible effort (e.g. persistent) even after accepting a model change.
          const next = models.find((m) => m.model === value), effort = threadSettings.effort ?? threadSettings.reasoningEffort;
          if (effort && next.supportedReasoningEfforts?.length && !next.supportedReasoningEfforts.some((e) => e.reasoningEffort === effort))
            change.effort = next.defaultReasoningEffort;
          if (threadSettings.serviceTier === 'priority' && !next.serviceTiers?.some((tier) => tier.id === 'priority')) change.serviceTier = null;
        }
        await request('thread/settings/update', { threadId: id, ...change });
        // The acknowledgement is empty. The effective settings arrive in a separate notification.
        if (settings.rev === rev) await new Promise((resolve) => {
          const timer = setTimeout(resolve, 2500);
          onSettings = () => { clearTimeout(timer); resolve(); };
        });
      }
      if (!available.some((c) => c.field === field && c.value === value)) throw new Error('CLI 未确认这项更改，请核对当前设置');
    } finally { onSettings = null; updating = false; showSettings(); }
  }
  function setGemOption(configId, value) {
    return request('session/set_config_option', { sessionId: id, configId, value }, 30000, (r) => acpSettings(r?.configOptions));
  }
  async function reopenGem(value) {
    const full = value === 'full', old = available;
    updating = replacing = true;
    try {
      await terminate(); // never let two processes write the same session
      if (closed) throw new Error('对话已结束');
      proc = restartGem(full);
      replacing = false;
      attaching = true; output = ''; commands = []; nativeMode = undefined;
      gemFull = full;
      terminate = watch(proc);
      await init(id);
      for (const field of ['model', 'thought_level', 'mode']) {
        const control = available.find((c) => c.field === field);
        const wanted = field === 'mode' ? (full ? 'default' : value) : old.find((c) => c.field === field)?.value;
        const current = () => field === 'mode' ? nativeMode : available.find((c) => c.field === field)?.value;
        if (field === 'mode' && (!offered(control, wanted) || full && !offered(control, 'full')))
          throw new Error('Gemini 未返回所需的权限选项');
        if (!wanted || current() === wanted) continue;
        if (offered(control, wanted)) await setGemOption(control.id, wanted);
        if (current() !== wanted) throw new Error('Gemini 未能恢复模型或权限设置');
      }
    } catch (e) {
      close(); // never send under an unconfirmed launch or fall back to a terminal
      throw new Error('Gemini 权限切换失败，消息未发送：' + e.message);
    } finally { replacing = updating = false; }
  }
  async function applyNextMode() {
    const value = nextMode, control = available.find((c) => c.field === 'mode');
    if (children.size || gem && (gemFull || value === 'full') && [...calls.values()].some((m) => m?.status === 'background'))
      throw new Error('请等后台任务结束后再切换权限，或选回原来的权限');
    if (control?.value !== value) {
      if (!offered(control, value)) throw new Error('当前对话不再支持选定的权限，请重新选择');
      if (gem && (gemFull || value === 'full')) await reopenGem(value);
      else await applySetting(control, value);
    }
    // A refused downgrade must not let a retry silently use the old permissions.
    nextMode = undefined;
    showSettings();
  }
  const size = (m) => m.text.length + (m.patch?.length ?? 0) + (m.output?.length ?? 0);
  function record(m) {
    if (m.at == null) m.at = Date.now();
    // A steer may arrive halfway through a reply. Keep its first chunk's position on reconnect.
    if (part && m.role === 'claude') items.splice(part.index, 0, m);
    else { if (part && buffer) flush(); items.push(m); }
    bytes += size(m);
    publish(m);
    // Bound reconnect memory even during one huge turn or while the CLI's history store is behind.
    if (items.length > 1000 || bytes > 2 << 20) {
      let keep = items.length;
      bytes = 0;
      do { bytes += size(items[--keep]); } while (keep && bytes < 1 << 20 && items.length - keep < 500);
      if (keep) {
        clipped = true;
        const removed = items.splice(0, keep);
        if (part) part.index = Math.max(0, part.index - keep);
        if (gem) {
          const dropped = new Set(removed);
          for (const [k, m] of calls) if (dropped.has(m) && m.status !== 'running') calls.set(k, null);
        }
      }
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
    if (!part) part = { index: items.length, text: '', at: Date.now() };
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
    if (!key || prev === null) return;
    if (!prev && !fields.agentPath) reply(); // a child's own child can start while the parent is mid-sentence
    const m = prev ?? { role: 'tool', call: randomUUID(), at: Date.now(), status: 'running', text: 'Tool' };
    const oldSize = size(m);
    Object.assign(m, fields);
    if (edits?.length) changes.set(key, edits);
    dirty.delete(m);
    if (m.status !== 'running') m.ms ??= Date.now() - m.at;
    if (prev) { bytes += size(m) - oldSize; publish(m); } else { calls.set(key, m); record(m); }
    if (m.status === 'completed') for (const c of changes.get(key) ?? []) {
      const e = gem ? acpEdit(c) : codexEdit(c, true);
      if (e.text) record({ role: 'edit', ...e });
    }
    if (m.status !== 'running' && key !== '$plan') { changes.delete(key); if (!gem) calls.set(key, null); }
  }
  function begin(automatic) {
    if (automatic) followUps.length = 0; // never steer an unrelated autonomous turn with an old answer
    // Reconnect replays the saved prefix and this live tail once.
    // An unsolicited ACP reply may already be in the transcript with the same prompt count.
    if (lastTurn && !(gem && automatic) && !calls.size && (clipped || items.length > 500 || bytes > 1 << 20)) try {
      const end = savedThrough(id, before, lastTurn, sent - saved);
      if (end > before) { before = end; saved = sent; items.length = 0; bytes = 0; clipped = false; }
    } catch {} // a temporarily locked history database must not drop the tail or block a send
    token = randomUUID();
    started = Date.now();
    cancelledWake = false;
    pushed = automatic && gem;
    if (automatic) publish();
  }
  function finish(status, error) {
    if (!started) return;
    clearTimeout(quiet);
    if (stopping && status === 'completed') status = 'interrupted'; // cancellation can race the last token
    reply();
    for (const [key, m] of calls) {
      if (m?.agentPath && !closed) {
        if (m.status === 'running') { m.status = 'background'; publish(m); }
        continue;
      }
      if (m?.status === 'running') {
        m.status = 'stopped';
        if (status === 'completed') {
          if (key === '$plan') m.status = 'incomplete';
          else if (processes.has(key) || m.text.startsWith('Agent ') || acpTools.has(key)) m.status = 'background';
        }
        m.wait = false; publish(m);
      }
      // agy reports daemon results with the original tool ID, sometimes several turns later.
      if (!gem || m?.status !== 'background' || !items.includes(m)) calls.delete(key);
    }
    const ms = Date.now() - started;
    lastTurn = status === 'completed' && (gem ? !pushed : turn);
    pushed = false;
    const stopped = stopping;
    // A rejected turn/start never began and must leave the previous questions available for retry.
    if (status !== 'completed' && (turn || stopping || closed)) followUps.length = 0;
    processes.clear(); acpTools.clear();
    if (closed) children.clear();
    for (const [rpc, q] of questions) if (!children.has(q.thread)) questions.delete(rpc);
    token = started = turn = null; stopping = false; changes.clear();
    if (error) record({ role: 'note', text: limit(error, 1000) });
    record({ role: 'done', text: String(ms), status, continuing: status === 'completed' && queue.length > 0,
      ...(stopped && { stopped }), ...(error && { error: limit(error, 1000) }) });
    if (queue.length) {
      // Never run a follow-up after an interrupted/failed prompt.
      const next = status === 'completed' && queue.shift();
      if (!next) for (const q of queue.splice(0)) record({ role: 'note', text: '排队消息未发送\n' + q.text });
      emit({ ...state(), items: [], queue });
      if (next) send(next.text).catch((e) => {
        for (const q of [next, ...queue.splice(0)]) record({ role: 'note', text: '未发送：' + e.message + '\n' + q.text });
        emit({ ...state(), items: [], queue });
      });
    }
  }
  function ask(rpc, p, method, child, childPatch) {
    const card = { key: randomUUID() };
    const m = child ?? calls.get(gem ? p.toolCall?.toolCallId : p.itemId);
    let decide, incomplete, patch, approval;
    if (method === 'session/request_permission' && gem) {
      const t = approval = acpTool(acpTools.get(p.toolCall?.toolCallId), p.toolCall);
      if (t.toolCallId) checkAcpApprovals(p.toolCall);
      if (acpTools.has(t.toolCallId)) acpTools.set(t.toolCallId, t);
      card.title = t.title || m?.text || 'Gemini 请求授权';
      // ACP can attach the diff to the permission itself or to the preceding tool call.
      const diffs = acpDiffs(t), edits = diffs.map((c) => acpEdit(c, true));
      const { locations, rawInput: raw } = t;
      const command = raw?.CommandLine ?? raw?.command ?? raw?.Command;
      const hasCommand = typeof command === 'string' && command.trim();
      const unknown = !t.kind || t.kind === 'other';
      const ids = p.options.map((o) => o.optionId);
      const options = ids.every((v) => typeof v === 'string' && v) && new Set(ids).size === ids.length
        ? p.options.filter((o) => ['allow_once', 'reject_once'].includes(o.kind)) : [];
      // agy 1.6.4 calls MCP tools "execute" too. Their scope is the server, tool and arguments.
      const mcp = t.name === 'call_mcp_tool' || !t.name && (t.title === 'call_mcp_tool' || raw?.ServerName != null && raw?.ToolName != null);
      const namedTool = unknown && /^[\w-]+\.[\w.-]+(?:\s|$)/.test(t.title) && !t.name
        && raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length;
      const file = edits.length || ['edit', 'delete', 'move'].includes(t.kind)
        || unknown && (locations?.length || raw?.Path || /^(edit|write|delete|move|modify|patch|create|replace|update|remove|rename)\b/i.test(t.title));
      patch = edits.length > 0;
      const body = typeof raw?.Content === 'string' && diffs.find((c) => c.newText === raw.Content && acpPath(cwd, c.path) === acpPath(cwd, raw.Path));
      card.detail = [raw && JSON.stringify(body ? { ...raw, Content: undefined } : raw, null, 2), locations?.length && JSON.stringify(locations, null, 2),
        ...edits.map((e, i) => (diffs[i].type ? '' : '将替换整个文件（如已存在）\n') + e.text + '\n' + e.patch)].filter(Boolean).join('\n');
      incomplete = t.conflicting || !t.toolCallId || m !== undefined && m?.status !== 'running' || !t.title && !m && !card.detail;
      if (mcp) incomplete ||= ![raw?.ServerName, raw?.ToolName].every((v) => typeof v === 'string' && v.trim())
        || !raw.Arguments || typeof raw.Arguments !== 'object' || Array.isArray(raw.Arguments);
      else if (t.kind === 'execute') incomplete ||= !hasCommand;
      if (file) {
        const targets = new Set(edits.map((e) => acpPath(cwd, e.text)));
        incomplete ||= !patch || edits.some((e) => !e.text.trim() || !e.patch || e.clipped)
          || locations?.some((l) => !targets.has(acpPath(cwd, l?.path))) || raw?.Path != null && !targets.has(acpPath(cwd, raw.Path))
          || typeof raw?.Content === 'string' && !body;
      } else if (unknown && !hasCommand && !mcp && !namedTool) {
        // Some ACP questions omit the tool name. Only accept bare questions with explicit choices.
        const question = raw?.Question || t.title;
        const choices = !t.name && /[?？]\s*$/.test(question) && options.filter((o) => o.kind === 'allow_once').length > 1
          && !t.content?.length && (!raw || Object.keys(raw).every((k) => k === 'Question'));
        incomplete ||= t.name !== 'ask_question' && !choices;
        if (!incomplete && typeof question === 'string' && question.trim()) {
          card.title = question;
          if (raw?.Question === question && Object.keys(raw).length === 1) card.detail = '';
        }
      }
      card.options = options.map((o) => ({ value: o.optionId, label: o.name, allow: o.kind === 'allow_once' }));
      decide = (v) => {
        if (patch && options.some((o) => o.optionId === v && o.kind === 'allow_once')) changes.set(t.toolCallId, diffs);
        return { outcome: v == null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: v } };
      };
      // agy still sends some approvals with the flag. Never select answers, warnings or persistent grants.
      const once = options.filter((o) => o.kind === 'allow_once');
      if (gemFull && nativeMode === 'default' && !updating && !nextMode && !incomplete &&
          (file || hasCommand || mcp || namedTool) && t.name !== 'ask_question' && !raw?.Question && !raw?.Questions &&
          once.length === 1 && !p.options.some((o) => o._meta?.['agy.security.warning']))
        return write({ id: rpc, result: decide(once[0].optionId) });
    } else if (method === 'item/tool/requestUserInput' && !gem) {
      card.title = 'GPT 需要你补充信息';
      card.questions = p.questions.map((q) => ({ id: q.id, text: q.question, options: q.options, secret: !!q.isSecret, other: q.isOther }));
      decide = (v) => ({ answers: Object.fromEntries(card.questions.map((q, i) => {
        const text = v?.[i];
        if (!text?.trim() || text.length > 8192 || (q.options?.length && !q.other && !q.options.some((o) => o.label === text))) throw new Error('请完整回答问题');
        return [q.id, { answers: [text] }];
      })) });
    } else if (method === 'mcpServer/elicitation/request' && !gem) {
      const form = p.requestedSchema, args = p._meta?.tool_params;
      const confirm = p.mode === 'form' && form?.type === 'object' && form.properties && typeof form.properties === 'object'
        && !Array.isArray(form.properties) && !Object.keys(form.properties).length && !form.required?.length;
      card.title = `MCP · ${p.serverName} 请求确认`;
      const visible = args && typeof args === 'object' && !Array.isArray(args);
      card.detail = [p.message, p._meta?.tool_name, visible ? JSON.stringify(args, null, 2) : p._meta && '未收到工具参数，无法确认。',
        confirm ? '' : '此请求需要在终端里处理。请先拒绝，再点「在终端打开副本」重试。'].filter(Boolean).join('\n');
      card.options = [];
      if (confirm && (visible || p._meta == null) && p.message?.trim()) {
        card.options.push({ value: 'accept', label: '确认一次', allow: true });
        if (p._meta?.tool_name && Array.isArray(p._meta.persist)) {
          if (p._meta.persist.includes('session')) card.options.push({ value: 'session', label: '本次会话允许此工具', allow: true });
          if (p._meta.persist.includes('always')) card.options.push({ value: 'always', label: '始终允许此工具', allow: true });
        }
      }
      card.options.push({ value: 'decline', label: '拒绝' });
      decide = (v) => v === 'decline' ? { action: v, content: null }
        : { action: 'accept', content: {}, ...(v !== 'accept' && { _meta: { persist: v } }) };
    } else if (!gem && ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(method)) {
      const permission = method === 'item/permissions/requestApproval', file = method === 'item/fileChange/requestApproval';
      const edits = file ? (child ? childPatch : changes.get(p.itemId))?.map((c) => codexEdit(c, true, true)) : null;
      patch = file;
      card.title = permission ? 'GPT 请求权限' : file ? '允许修改文件？' : p.kind === 'writeStdin' ? '允许向终端输入？' : '允许执行命令？';
      const scope = permission ? JSON.stringify(p.permissions, null, 2) : file ? edits?.map((e) => e.action + ' ' + e.text + '\n' + e.patch).join('\n')
        : [p.command, p.networkApprovalContext && JSON.stringify(p.networkApprovalContext)].filter(Boolean).join('\n');
      incomplete = !scope?.trim() || file && edits.some((e) => e.clipped || !e.action || !e.text.trim());
      card.detail = [p.reason, p.environmentId, p.cwd, p.grantRoot && '请求在本次会话中写入目录 ' + p.grantRoot,
        p.additionalPermissions && JSON.stringify(p.additionalPermissions, null, 2), scope].filter(Boolean).join('\n');
      const offered = p.availableDecisions ?? (file || permission ? ['accept', 'acceptForSession', 'decline'] : ['accept', 'decline']);
      card.options = [{ value: 'accept', label: permission ? '本轮允许' : '允许一次', allow: true },
        { value: 'acceptForSession', label: file ? '本次会话允许修改这些文件' : '本次会话都允许', allow: true },
        { value: 'decline', label: '拒绝' }].filter((o) => offered.includes(o.value));
      if (!file && !permission) for (const [i, d] of offered.entries()) {
        const argv = d?.acceptWithExecpolicyAmendment?.execpolicy_amendment;
        const net = d?.applyNetworkPolicyAmendment?.network_policy_amendment;
        if (Array.isArray(argv) && argv.length && argv.every((v) => typeof v === 'string' && v))
          card.options.push({ value: i, label: '始终允许此前缀 ' + JSON.stringify(argv), allow: true });
        if (typeof net?.host === 'string' && net.host && ['allow', 'deny'].includes(net.action))
          card.options.push({ value: i, label: (net.action === 'allow' ? '始终允许访问 ' : '始终拒绝访问 ') + net.host, allow: true });
      }
      if (offered.includes('cancel')) card.options.push({ value: null, label: '取消本轮' });
      decide = (v) => permission ? { permissions: v === 'accept' || v === 'acceptForSession' ? p.permissions : {}, scope: v === 'acceptForSession' ? 'session' : 'turn' }
        : { decision: typeof v === 'number' ? offered[v] : v ?? 'cancel' };
    } else return write({ id: rpc, error: { code: -32601, message: 'Unsupported client request' } });
    if (card.options) {
      if (incomplete || !patch && card.detail.length > 32768 || card.title.length > 4096) {
        card.options = card.options.filter((o) => !o.allow);
        card.title = '无法完整显示授权范围，请拒绝或停止本轮';
        card.detail = limit(card.detail, 32768);
      }
      if (card.options.every((o) => o.allow)) card.options.push({ value: null, label: gem ? '取消' : '取消本轮' });
    }
    if (child) card.title = `子任务 ${child.agentPath} · ${card.title}`;
    questions.set(rpc, { card, decide, m, approval, thread: p.threadId });
    if (m) m.wait = true;
    publish(...(m ? [m] : []));
  }
  function resolved(rpc) {
    const q = questions.get(rpc);
    if (!q) return;
    questions.delete(rpc);
    if (q.m) q.m.wait = [...questions.values()].some((other) => other.m === q.m);
    publish(...(q.m ? [q.m] : []));
    if (pushed) settleWake();
  }
  function answer(key, value) {
    const [rpc, q] = questions.entries().next().value ?? [];
    const card = current();
    if (!card || key !== card.key || stopping || !q && (steering || updating)) throw new Error('问题已失效，请刷新后重试');
    if (card.async && value === null) {
      if (card.itemId) dismissQuestion?.(id, card.itemId);
      followUps.shift();
      return publish();
    }
    if (card.options ? !card.options.some((o) => o.value === value) : !Array.isArray(value) || value.length !== card.questions.length
      || !value.every((v) => card.async && v === null || typeof v === 'string' && v.trim() && v.length <= 8192)) throw new Error('选项无效');
    if (!q) {
      const text = value.length === 1 ? value[0] : value.map((v, i) => v && card.questions[i].text + '\n' + v).filter(Boolean).join('\n\n');
      if (!text) throw new Error('选项无效');
      return send(text, token);
    }
    write({ id: rpc, result: q.decide(value) });
    resolved(rpc);
  }
  // Each thread reports only the children it started itself, so a grandchild is announced on its parent's thread.
  function startChild(i, parent) {
    if (!i.agentThreadId || i.agentThreadId === id || !['started', 'interacted'].includes(i.kind)) return;
    if (!children.has(i.agentThreadId)) children.set(i.agentThreadId, { parent, edits: new Map(), running: new Map() });
    const key = '$agent:' + i.agentThreadId, agentPath = limit(i.agentPath || i.agentThreadId, 200);
    tool(key, { text: 'Agent  ' + agentPath, agentPath, status: 'running' });
    if (!started) { const m = calls.get(key); m.status = 'background'; publish(m); }
  }
  function endChild(threadId, status) {
    if (!children.delete(threadId)) return;
    for (const [rpc, q] of questions) if (q.thread === threadId) resolved(rpc);
    const key = '$agent:' + threadId;
    tool(key, { status, wait: false });
    calls.delete(key);
  }
  function codexEvent(method, p) {
    if (method === 'turn/completed') {
      if (draining) { draining.done = p.turn; return; }
      return finish(p.turn.status, p.turn.error?.message);
    }
    if (method === 'serverRequest/resolved') return resolved(p.requestId);
    if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') return chunk(p.delta);
    if (method === 'item/commandExecution/outputDelta') {
      const t = calls.get(p.itemId);
      if (t?.status === 'running' && !(t.output?.length >= 8192)) {
        const prev = t.output?.length ?? 0;
        t.output = limit((t.output ?? '') + p.delta);
        bytes += t.output.length - prev;
        dirty.add(t);
        timer ??= setTimeout(flush, 70);
      }
      return;
    }
    if (method === 'turn/plan/updated' && Array.isArray(p.plan)) return tool('$plan', { text: 'Plan  执行计划', ms: null, status: p.plan.every((s) => s.status === 'completed') ? 'completed' : 'running',
      output: limit(p.plan.map((s) => (s.status === 'completed' ? '✓ ' : s.status === 'inProgress' ? '▶ ' : '○ ') + s.step).join('\n')) });
    if (method !== 'item/started' && method !== 'item/completed') return;
    const i = p.item, done = method === 'item/completed';
    if (!i?.type) return;
    if (i.type === 'agentMessage' || i.type === 'plan') {
      if (!done) return;
      if (i.type === 'agentMessage' && !stopping) addQuestion(i);
      reply(i.text || (Array.isArray(i.questions) && i.questions.map((q) => q?.title).join('\n')));
      return;
    }
    if (i.type === 'contextCompaction' && done) return record({ role: 'note', text: '更早的内容已压缩' });
    let text, output, edits, script;
    switch (i.type) {
      case 'commandExecution':
        if (done) processes.delete(i.id);
        else if (i.processId && i.id && i.source !== 'unifiedExecInteraction') {
          processes.set(i.id, i.processId);
          draining?.running.set(i.id, i.processId); // the command can start while turn/interrupt is pending
        }
        ({ text, script } = codexCommand(i.command, i.commandActions)); output = i.aggregatedOutput; break;
      case 'fileChange':
        edits = Array.isArray(i.changes) ? i.changes : [];
        text = 'Edit  ' + edits.map((c) => c?.kind?.move_path ?? c?.path).join(', '); break;
      case 'webSearch': text = 'WebSearch  ' + i.query; break;
      case 'imageView': text = 'Read  ' + i.path; break;
      case 'mcpToolCall': text = `MCP  ${i.server}.${i.tool}`; output = i.error?.message; break;
      case 'dynamicToolCall': text = 'Tool  ' + i.tool; break;
      case 'subAgentActivity': return startChild(i, turn);
      case 'collabAgentToolCall':
        text = 'Agent  ' + [i.tool, i.prompt].filter(Boolean).join(' · ');
        output = Object.entries(i.agentsStates ?? {}).map(([k, s]) => `${k} · ${s.status} ${s.message ?? ''}`).join('\n'); break;
      default: return;
    }
    const failed = ['failed', 'declined', 'denied'].includes(i.status) || i.exitCode != null && i.exitCode !== 0;
    tool(i.id, { text: limit(text, 512), status: !done ? 'running' : failed ? 'failed' : 'completed',
      ms: i.durationMs, code: i.exitCode, script, ...(output && { output: limit(output) }) }, edits);
  }
  function checkAcpApprovals(u, done) {
    for (const [rpc, q] of questions) if (q.approval?.toolCallId === u.toolCallId) {
      if (done) {
        write({ id: rpc, result: q.decide(null) });
        resolved(rpc);
      } else if (q.card.options.some((o) => o.allow)) {
        const next = acpTool(q.approval, u);
        if (['name', 'kind', 'title', 'locations', 'content', 'rawInput', 'conflicting'].some((k) => !isDeepStrictEqual(q.approval[k], next[k]))) {
          q.card = { key: randomUUID(), title: '授权内容已变化，请拒绝后重试', options: q.card.options.filter((o) => !o.allow) };
          publish();
        }
      }
    }
  }
  function acpEvent(u, background = false) {
    const event = u.sessionUpdate;
    if (event === 'agent_message_chunk' && u.content.type === 'text') return chunk(u.content.text);
    if (event === 'plan') return codexEvent('turn/plan/updated', { plan: u.entries.map((e) => ({ step: e.content, status: e.status === 'in_progress' ? 'inProgress' : e.status })) });
    if (event !== 'tool_call' && event !== 'tool_call_update') return;
    const key = u.toolCallId, prev = calls.get(key);
    if (!key || prev === null) return;
    const name = u.name === 'call_mcp_tool' ? 'MCP' : { read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', execute: 'Bash', search: 'Grep', fetch: 'WebFetch', think: 'Plan' }[u.kind] ?? prev?.text.split(' ')[0] ?? 'Tool';
    const content = u.content ?? [];
    const output = name === 'Bash' || name === 'MCP' || u.status === 'failed' || prev?.status === 'failed'
      ? content.filter((c) => c.type === 'content' && c.content?.type === 'text').map((c) => c.content.text).join('\n') : '';
    // A final content-only update adds output, without restarting the tool or replaying its edits.
    if (background || prev?.status === 'completed' || prev?.status === 'failed') return output && tool(key, { output: limit(output) });
    const edits = acpDiffs(u);
    const done = ['completed', 'failed'].includes(u.status);
    checkAcpApprovals(u, done);
    if (done) acpTools.delete(key);
    else {
      // ACP can update kind, locations and content separately, then ask with just the tool ID.
      acpTools.set(key, acpTool(acpTools.get(key), u));
      if (u.content != null && !edits.length) changes.delete(key);
    }
    tool(key, { text: limit(u.title || !prev ? name + '  ' + (u.title ?? '') : prev.text, 512),
      status: done ? u.status : 'running', ...(output && { output: limit(output) }) }, edits);
  }
  // shortcut: a wake-up has no prompt RPC. Check agy's record after usage or a pause until ACP provides an explicit end.
  function settleWake(delay = 30000) {
    clearTimeout(quiet);
    if (questions.size) return;
    for (const t of acpTools.values()) {
      if (t.status !== 'in_progress' || t.kind !== 'execute' || t.rawInput?.IsDaemon !== true || t.conflicting) return;
    }
    quiet = setTimeout(() => {
      if (!pushed || questions.size) return;
      let status;
      try { status = wakeStatus?.(id); } catch {} // use the stream alone if the transcript is unavailable
      const current = status?.lastAt >= started - 1000;
      if (current && status.going) return settleWake(1500);
      const error = current && status.err;
      finish(error ? 'failed' : 'completed', error);
    }, delay);
  }
  async function childApproval(rpc, p, method, child) {
    const { threadId, turnId, itemId } = p;
    if (method !== 'item/fileChange/requestApproval' || !turnId || !itemId) return ask(rpc, p, method, child);
    const edits = children.get(threadId).edits.get(turnId + ':' + itemId);
    if (edits?.length) return ask(rpc, p, method, child, edits);
    // Only resume includes pending changes in 0.177.4. It may replay the same approval RPC.
    const loading = { thread: threadId };
    questions.set(rpc, loading);
    let patch;
    try {
      const { thread } = await request('thread/resume', { threadId }, 5000);
      const live = thread.id === threadId && thread.turns?.find((t) => t.id === turnId && t.status === 'inProgress');
      const item = live?.items?.find((i) => i.id === itemId && i.type === 'fileChange' && i.status === 'inProgress');
      if (Array.isArray(item?.changes)) patch = item.changes;
    } catch {} // without a complete patch the only available decision is to decline
    if (questions.get(rpc) === loading) ask(rpc, p, method, child, patch);
  }
  function receive(message) {
    const { id: rpc, method, params: p, result, error } = message;
    if (!method) {
      const req = pending.get(rpc);
      if (!req) return;
      clearTimeout(req.timer); pending.delete(rpc);
      // Finish the failed prompt before reading a wake-up or approval from the same packet.
      try {
        if (gem && error?.code === -32000 && (!error.message || /authentication|login|sign.?in|登录/i.test(error.message)))
          throw new Error('Gemini 需要登录，请在电脑上运行 claude-multi new gemini，重新登录这个 Google 账号');
        if (error) throw Object.assign(new Error(limit(error.message, 500) || '请求失败'), { uncertain: req.method === 'turn/start' && !!turn });
        req.onResult?.(result); req.resolve(result);
      } catch (e) {
        req.reject(e);
        if (req.token === token && (req.method === 'session/prompt' || req.method === 'turn/start')) {
          // A goal can start while our prompt is awaiting acknowledgement. Only its own completion ends it.
          if (turn) record({ role: 'note', text: '无法确认消息是否送达：' + e.message });
          else finish('failed', e.message);
        }
      }
      return;
    }
    if (rpc != null && questions.has(rpc)) return;
    if (!gem && id && rpc == null && p?.threadId === id && method === 'thread/settings/updated' && p.threadSettings?.model)
      return codexSettings(p.threadSettings);
    // The command list can arrive in the same read as session/new, before init resumes.
    if (gem && attaching) {
      if (method === 'session/update' && p?.update?.sessionUpdate === 'available_commands_update') initialCommands = message;
      if (rpc != null) write({ id: rpc, error: { code: -32600, message: 'Inactive session' } });
      return;
    }
    if (gem && method === 'session/update' && id && p?.sessionId === id) {
      const u = p.update;
      if (u.sessionUpdate === 'available_commands_update') {
        commands = u.availableCommands.map((c) => ({ name: c.name, hint: c.input?.hint ?? '', desc: c.description }));
        return emit({ ...state(), items: [], commands });
      }
      if (u.sessionUpdate === 'config_option_update') return acpSettings(u.configOptions);
      if (u.sessionUpdate === 'session_info_update' && u.title) title = limit(u.title, 100);
      if (u.sessionUpdate === 'usage_update') {
        if (u.size > 0) ctx = Math.round(100 * u.used / u.size);
        cancelledWake = false;
      }
      if (u.sessionUpdate === 'tool_call_update' && calls.get(u.toolCallId)?.status === 'background') {
        if (!['completed', 'failed'].includes(u.status)) return acpEvent(u, true);
        cancelledWake = false;
      }
    }
    if (!gem && id && p?.threadId === id && method === 'turn/started' && p.turn?.id && rpc == null && (!p.turnId || p.turnId === p.turn.id)) {
      if (draining?.done && p.turn.id !== turn) {
        const { done } = draining;
        draining = null;
        finish(done.status, done.error?.message);
      }
      if (!started && p.turn.id !== lastTurn) { turn = p.turn.id; begin(true); }
      else if (started && !turn) turn = p.turn.id;
    }
    if (gem && !started && id && p?.sessionId === id) {
      if (cancelledWake) {
        if (method === 'session/request_permission' && rpc != null) return write({ id: rpc, result: { outcome: { outcome: 'cancelled' } } });
        if (method === 'session/update') return;
      }
      const u = method === 'session/update' && p.update;
      if (method === 'session/request_permission' && rpc != null || u && (
        u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && u.content.text ||
        ['plan', 'tool_call'].includes(u.sessionUpdate) ||
        u.sessionUpdate === 'tool_call_update' && (calls.has(u.toolCallId) || ['pending', 'in_progress'].includes(u.status)))) begin(true);
    }
    // The parent's turn may have ended before its child asks, or before Codex reports its exit.
    if (!gem && (p?.threadId === id || children.has(p?.threadId)) && rpc == null && p?.item?.type === 'subAgentActivity' &&
        (method === 'item/started' || method === 'item/completed')) {
      const i = p.item, child = children.get(i.agentThreadId);
      if (child && (!p.turnId || child.parent === p.turnId) && ['completed', 'interrupted'].includes(i.kind))
        return endChild(i.agentThreadId, i.kind === 'completed' ? 'completed' : 'stopped');
    }
    if (!gem && p?.threadId && p.threadId !== id) {
      const child = children.get(p.threadId);
      if (child) {
        if (method === 'turn/started' && rpc == null) child.turn = p.turn?.id;
        const childTurn = p.turnId ?? p.turn?.id;
        if (child.turn && childTurn && childTurn !== child.turn) {
          if (rpc != null) write({ id: rpc, error: { code: -32600, message: 'Inactive session' } });
          return;
        }
        if (rpc != null) return childApproval(rpc, p, method, calls.get('$agent:' + p.threadId)).catch(close);
        if (method === 'turn/completed' || method === 'thread/closed')
          return endChild(p.threadId, p.turn?.status === 'completed' ? 'completed' : p.turn?.status === 'failed' ? 'failed' : 'stopped');
        if (p.item?.type === 'subAgentActivity') return startChild(p.item, p.turnId);
        // Kept after it completes: an interrupt completes a command whose process lives on. Codex lists the ones still there.
        if (method === 'item/started' && p.item?.type === 'commandExecution' && p.item.processId && p.item.source !== 'unifiedExecInteraction')
          child.running.set(p.item.id, p.item.processId);
        if (p.item?.type === 'fileChange' && p.item.id) {
          const k = p.turnId + ':' + p.item.id;
          if (method === 'item/started' && Array.isArray(p.item.changes)) child.edits.set(k, p.item.changes);
          else if (method === 'item/completed') child.edits.delete(k);
        }
        if (method === 'serverRequest/resolved' && questions.get(p.requestId)?.thread === p.threadId) return resolved(p.requestId);
        return;
      }
    }
    if (!started || !id || (gem ? p?.sessionId : p?.threadId) !== id ||
        !gem && (!turn || (p.turnId ?? turn) !== turn || (p.turn?.id ?? turn) !== turn)) {
      if (rpc != null) write({ id: rpc, error: { code: -32600, message: 'Inactive session' } });
      return;
    }
    if (rpc != null) {
      if (stopping && gem && method === 'session/request_permission') return write({ id: rpc, result: { outcome: { outcome: 'cancelled' } } });
      return ask(rpc, p, method);
    }
    if (!gem) codexEvent(method, p);
    else if (method === 'session/update') {
      acpEvent(p.update);
      if (pushed) settleWake(!part ? 30000 : p.update.sessionUpdate === 'usage_update' ? 500 : 5000);
    }
  }
  // A permission change may replace agy, but the conversation, stream and replay tail stay alive.
  let resolveExit, replacing = false, attaching = true;
  const exited = new Promise((resolve) => { resolveExit = resolve; });
  function watch(p) {
    let kill;
    const ended = new Promise((resolve) => {
      // A background program can inherit the pipes and delay 'close' long after the writer exited.
      function gone() {
        clearTimeout(kill);
        p.off('exit', gone).off('close', gone).off('error', failed);
        p.stdin.off('error', close);
        p.stdout.off('data', readOutput);
        p.stdout.unref?.(); p.stderr.unref?.();
        if (!replacing || closed) {
          failed(new Error('对话进程已退出，请检查 CLI 版本和登录状态'));
          resolveExit();
        }
        resolve();
      }
      p.once('exit', gone).once('close', gone); // a spawn failure can close without an exit
    });
    p.once('error', failed);
    p.stdin.on('error', close);
    p.stderr.resume(); // stderr can contain local paths and auth diagnostics
    p.stdout.setEncoding('utf8').on('data', readOutput);
    return () => {
      if (!kill) {
        p.stdout.off('data', readOutput);
        kill = setTimeout(() => p.kill(), 2500);
        p.stdin.end();
      }
      return ended;
    };
  }
  let terminate = watch(proc);
  function failed(e) {
    if (closed) return;
    closed = true;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Object.assign(e, { uncertain: true })); }
    pending.clear();
    finish('failed', e.message);
  }
  function close(byUser = false) {
    if (!closed) {
      if (byUser === true && started) { stopping = true; finish('interrupted'); }
      failed(new Error('对话进程已退出'));
      terminate().then(resolveExit);
    }
    return exited;
  }
  function readOutput(data) {
    if (closed) return;
    output += data;
    let start = 0, end;
    try {
      while ((end = output.indexOf('\n', start)) >= 0) {
        const line = output.slice(start, end).trim(); start = end + 1;
        if (line.startsWith('{')) receive(JSON.parse(line)); // ignore CLI update banners outside the JSON stream
      }
      output = output.slice(start);
      if (output.length > 16 << 20) close();
    } catch { close(); }
  }
  async function init(session = resume) {
    const clientInfo = { name: 'claude_multi', version: '1.0.0' };
    // Bind before consuming any live events in the same read as the handshake. Ignore earlier load replay.
    function attached(r) {
      const actual = gem ? r?.sessionId ?? session : r?.thread?.id;
      if (typeof actual !== 'string' || !/^[\w-]{1,128}$/.test(actual) || session && actual !== session) throw new Error('对话编号不匹配');
      if (!id && session) before = historyEnd(actual);
      id = actual;
      attaching = false;
      if (gem) acpSettings(r?.configOptions);
      else if (r.model) codexSettings(r);
      if (!gem && session) for (const item of resumeQuestions?.(actual) ?? []) addQuestion(item);
      if (initialCommands) { receive(initialCommands); initialCommands = null; }
    }
    if (gem) {
      const info = await request('initialize', { clientInfo, protocolVersion: 1, clientCapabilities: {} });
      if (info.protocolVersion !== 1) throw new Error('当前 agy 版本不支持 ACP v1');
      const cap = info.agentCapabilities;
      canResume = !!(cap?.sessionCapabilities?.resume || cap?.loadSession);
      const method = !session ? 'session/new' : cap?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
      if (method === 'session/load' && !cap?.loadSession) throw new Error('当前 agy 版本不支持恢复对话');
      await request(method, { cwd, mcpServers: [], ...(session && { sessionId: session }) }, 30000, attached);
    } else {
      await request('initialize', { clientInfo, capabilities: { experimentalApi: true } });
      write({ method: 'initialized', params: {} });
      await request(resume ? 'thread/resume' : 'thread/start', { cwd, ...CODEX_MODES[0].params,
        ...(resume && { threadId: resume, excludeTurns: true }) }, 30000, attached);
      if (model) loadCatalog().catch(() => {});
    }
    return id;
  }
  async function send(text, active) {
    if (updating) throw new Error('正在修改对话设置，请稍后再发');
    if (closed || !id || !proc.stdin.writable) throw new Error('对话还没连接好');
    if (typeof text !== 'string' || !text.trim() || text.length > 1 << 20) throw new Error('消息为空或过长');
    if (active && token !== active) throw new Error('对话轮次已变化，请确认后再发');
    if (questions.size) throw new Error('请先回答当前问题');
    if (started) {
      if (!active || stopping) throw new Error('上条消息还在处理中，等完成后再发送');
      if (gem) {
        if (queue.length >= 20 || queue.reduce((n, q) => n + q.text.length, text.length) > 1 << 20) throw new Error('排队的消息太多，请稍后再试');
        queue.push({ text, at: Date.now() });
        emit({ ...state(), items: [], queue });
      } else {
        if (!turn || steering) throw new Error('正在处理上一条消息，请稍后再试');
        const asked = followUps[0];
        steering = active;
        try {
          let recorded = false;
          // The ACK and turn/completed can share one stdout read. Record before consuming the next frame.
          await request('turn/steer', { threadId: id, expectedTurnId: turn, input: [{ type: 'text', text, text_elements: [] }] }, 30000, () => {
            if (token !== active) return;
            if (asked && asked === followUps[0]) followUps.shift();
            record({ role: 'user', text });
            recorded = true;
          });
          if (!recorded) throw Object.assign(new Error('本轮已结束，无法确认补充消息是否送达，请核实后再发'), { uncertain: true });
        } finally { if (steering === active) steering = null; }
      }
      return;
    }
    if (steering) throw new Error('正在确认上一条补充消息，请稍后再试');
    const asked = followUps[0];
    if (nextMode) {
      await applyNextMode();
      if (closed || started || questions.size || updating || nextMode || asked !== followUps[0]) throw new Error('对话状态已变化，请确认后再发');
    }
    if (asked) followUps.shift();
    begin(false);
    const key = token;
    sent++; title ||= limit(text.split('\n')[0], 100);
    record({ role: 'user', text });
    try {
      if (gem) {
        request('session/prompt', { sessionId: id, prompt: [{ type: 'text', text }] }, 0, ({ stopReason }) => {
          if (token !== key) return;
          if (stopReason === 'cancelled') finish('interrupted');
          else if (stopReason === 'end_turn') finish('completed');
          else finish('failed', '本轮提前结束：' + stopReason);
        }).catch((e) => { if (token === key) finish('failed', e.message); });
      } else {
        await request('turn/start', { threadId: id, input: [{ type: 'text', text, text_elements: [] }] }, 30000, (r) => {
          if (token !== key) return;
          if (!r?.turn?.id) throw Object.assign(new Error('未收到轮次编号，请核实消息是否送达'), { uncertain: true });
          turn = r.turn.id; publish();
        });
      }
    } catch (e) {
      if (token === key && !turn) finish('failed', e.message);
      if (asked && !closed && !started && !e.uncertain) { followUps.unshift(asked); publish(); }
      throw e;
    }
  }
  // On Windows turn/interrupt can leave the foreground command running in a background terminal.
  // Never clean the entire thread: earlier turns may have started servers the user wants to keep.
  async function stopCommands(running, threadId = id) {
    let cursor;
    do {
      const page = await request('thread/backgroundTerminals/list', { threadId, cursor }, 3000);
      for (const { itemId, processId } of page.data) {
        if (!processId || running.get(itemId) !== processId) continue;
        const result = await request('thread/backgroundTerminals/terminate', { threadId, processId }, 3000);
        if (!result.terminated) throw new Error('命令退出状态未知');
        running.delete(itemId);
      }
      cursor = page.nextCursor;
    } while (cursor && running.size);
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
        questions.clear();
        if (pushed) {
          // shortcut: ACP has no cancel acknowledgement for a wake. Drain until usage, another daemon's result or a new prompt.
          cancelledWake = true;
          finish('interrupted');
        } else publish();
      } else {
        const running = new Map(processes);
        draining = { running }; // a new goal can start before this interrupt is acknowledged
        await request('turn/interrupt', { threadId: id, turnId: turn });
        if (running.size) try { await stopCommands(running); }
        catch { if (!closed) record({ role: 'note', text: '无法确认命令是否已退出，请检查后台进程。' }); }
        // Codex lets children go on after the parent's interrupt, and the page has no other way to stop them.
        // The parent comes first, so nobody is left to start another; a Map also visits what's added meanwhile.
        for (const [threadId, child] of children) if (child.turn) try {
          await request('turn/interrupt', { threadId, turnId: child.turn }).catch((e) => { if (children.has(threadId)) throw e; }); // else it just ended
          if (child.running.size) await stopCommands(child.running, threadId);
        } catch { if (!closed) record({ role: 'note', text: '无法确认子任务是否已停止，请检查后台进程。' }); }
      }
    } catch (e) { if (token === key) { stopping = false; publish(); } throw e; }
    finally {
      const done = draining?.done;
      if (token === key) {
        draining = null;
        if (done) finish(done.status, done.error?.message);
      }
    }
  }
  function snapshot() {
    const tail = items.slice();
    if (part) tail.splice(part.index, 0, { role: 'chunk', at: part.at, text: part.text.slice(0, part.text.length - buffer.length) });
    if (clipped) tail.unshift({ role: 'note', text: '本轮过程很长，重连时只显示最近的部分' });
    return { ...state(), before, queue, commands, settings, items: tail, reset: true };
  }
  return { ready: init().catch((e) => { close(); throw e; }), exited, close, send, stop, answer, configure, state, snapshot,
    get updating() { return updating; },
    get hasChildren() { return children.size > 0; },
    get before() { return before; }, get title() { return title; }, get sent() { return sent; }, get line() { return { model, ctx }; } };
}

module.exports = { connectAgent, codexCommand, codexEdit, textEdit, limit };
