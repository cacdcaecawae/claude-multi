'use strict';

// One CLI per web conversation. Only the CLI speaks to the provider. No RPC forwarding to the browser.
const { randomUUID, createHash } = require('crypto');
const fs = require('fs/promises');
const os = require('os');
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
// agy reports both commands and skills over ACP. Match its menu to installed skills without sending files or paths.
async function gemSkills(cwd, commands) {
  const home = os.homedir(), stat = (file) => fs.lstat(file).catch(() => null);
  const reserved = new Set(('model permissions effort fast plan default new clear compact mcp skills goal usage review ' +
    'fork side btw resume schedule browser grill-me teamwork learn boost logout').split(' '));
  const safe = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]{0,127}$/u;
  const reported = new Map(commands.map((c) => [c.name, c.desc])), found = new Map();
  const dirs = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (await stat(path.join(dir, '.git')) || await stat(path.join(dir, '.jj'))) break;
    if (path.dirname(dir) === dir || dirs.length >= 32) { dirs.length = 1; break; }
  }
  // The CLI's own folders outrank the workspace, then the shared user folders.
  const roots = [[home, '.gemini/antigravity-cli'], [home, '.gemini'],
    ...dirs.flatMap((dir) => [[dir, '.agents'], [dir, '.agent']]), [home, '.gemini/config'], [home, '.agents']];
  // Bound optional discovery, and never follow a repository's directory links to other folders.
  const bytes = Buffer.alloc(8192), unquote = (value) => value?.trim().replace(/^(['"])(.*)\1$/, '$2') ?? '';
  let remaining = 512;
  scan: for (const [dir, folder] of roots) {
    let root = dir;
    for (const part of [...folder.split('/'), 'skills']) {
      root = path.join(root, part);
      if (!(await stat(root))?.isDirectory()) continue scan;
    }
    for await (const entry of await fs.opendir(root).catch(() => [])) {
      if (!remaining--) break scan;
      if (!entry.isDirectory()) continue;
      const file = path.join(root, entry.name, 'SKILL.md');
      if (!(await stat(file))?.isFile()) continue;
      let handle;
      try {
        handle = await fs.open(file, 'r');
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(bytes.toString('utf8', 0, bytesRead))?.[1];
        if (!header) continue;
        const title = unquote(/^name:[ \t]*(.*)$/m.exec(header)?.[1]);
        const name = safe.test(title) ? title : entry.name;
        if (!safe.test(name) || reserved.has(name.toLowerCase()) || found.has(name)) continue;
        if (/^disable-slash-command:[ \t]*true\b/im.test(header)) { found.set(name, null); continue; }
        let desc = unquote(/^description:[ \t]*(.*)$/m.exec(header)?.[1]);
        if (/^[>|][-+]?$/.test(desc)) desc = /^description:.*((?:\r?\n[ \t]+.+)+)/m.exec(header)?.[1].trim().replace(/\s+/g, ' ');
        found.set(name, { name, desc: limit(reported.get(name) || desc, 240), source: dir === home ? '用户' : '项目' });
      } catch {} // A removed or unreadable skill must not hide the rest of the menu.
      finally { await handle?.close(); }
    }
  }
  // Only the running agent knows which plugins are enabled.
  for (const [name, desc] of reported) {
    const pair = name.split(':');
    if (pair.length === 2 && pair.every((part) => safe.test(part))) found.set(name, { name, desc: limit(desc, 240), source: '插件' });
  }
  return [...found.values()].filter(Boolean);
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
const keepSession = new Set([...catalogReads, 'skills/list', 'thread/goal/get', 'mcpServerStatus/list', 'mcpServer/oauth/login',
  'config/mcpServer/reload', 'config/read', 'config/value/write']);
function validQuestionGroup(qs) {
  return Array.isArray(qs) && qs.length > 0 && qs.every((q) => typeof q?.title === 'string' && q.title.trim() &&
    (q.options == null || Array.isArray(q.options) && q.options.every((v) => typeof v === 'string')));
}
function connectAgent(proc, { gem, cwd, resume, fork, emit: sendFrame, historyEnd, savedThrough, wakeStatus, restartGem, resumeQuestions, dismissQuestion, codexHome, runGemMcp }) {
  const pending = new Map(), questions = new Map(), calls = new Map(), changes = new Map(), dirty = new Set(), items = [], queue = [];
  const trimmedTools = new WeakSet();
  let queuedSend, closedByUser = false;
  let seq = 0, id, turn, started, token, stopping = false, closed = false, before = 0, bytes = 0, clipped = false;
  let part, buffer = '', timer, output = '', title = '', sent = 0, commands = gem ? null : [], initialCommands, model, ctx;
  let settings, updating = false, onSettings, threadSettings, models = [], modes = [], canPlan = false;
  let available = [], nextMode, savingMode, gemFull = false, nativeMode, canResume = false, canFork = false, inherited = '';
  // Codex may keep working or finish without sleeping after an async question.
  const followUps = [], seenQuestions = new Set(), pendingAnswers = new Map(), skips = [];
  let steering, lastCarried, sleeping;
  let lastTurn, saved = 0, pushed, quiet, cancelledWake = false, sentAsk;
  const processes = new Map(), acpTools = new Map(), children = new Map();
  let draining;
  const current = () => closed ? null : questions.size ? questions.values().next().value.card ?? null : followUps[0] ?? null;
  function addQuestion(item) {
    const qs = item?.questions;
    if (!validQuestionGroup(qs) || item.id && seenQuestions.has(item.id)) return;
    if (item.id) seenQuestions.add(item.id);
    followUps.push({ key: randomUUID(), itemId: item.id, async: true, title: 'GPT 需要你补充信息', questions: qs.map((q) =>
      ({ text: q.title, options: q.options?.map((label) => ({ label })), other: true })) });
  }
  // waiting: its turn is open, but Codex only sleeps till a question of its own is answered.
  const state = () => ({ id, token, busy: !!started, waiting: !!sleeping && !!current()?.async, stopping, ask: current(), commandTurn });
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
        if (!keepSession.has(method) && !method.startsWith('thread/backgroundTerminals/') && !(method === 'thread/resume' && id)) close(); // the CLI could still be writing this turn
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
    // Some agy providers list each effort as a separate model. Keep the actual selector and its raw IDs.
    const selector = controls.find((c) => c.field === 'model');
    const [, family, separator, level] = /^(.+)([:-])([a-z]+)$/.exec(selector?.value) ?? [];
    if (family && !controls.some((c) => c.field === 'thought_level')) {
      const ids = new Set(selector.options.map((o) => o.value)), variant = family + separator;
      const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].filter((v) => ids.has(variant + v));
      // A dash suffix can be part of a distinct model name when the unqualified model is also listed.
      if (levels.length > 1 && levels.includes(level) && (separator === ':' || !ids.has(family)))
        controls.push({ field: 'thought_level', variant, value: level, options: levels.map((value) => ({ value })) });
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
  // Resolve a picked skill against this CLI's catalog. The browser never supplies a local file path.
  let skillRead, skillCatalog;
  function invalidateSkills(extra) {
    skillCatalog = skillRead = null;
    emit({ ...state(), items: [], skillsChanged: true, ...extra });
  }
  async function skills() {
    if (closed || !id || attaching) throw new Error('对话还没连接好');
    if (skillRead) return skillRead;
    skillCatalog = null;
    const read = async () => {
      if (gem) {
        const list = await gemSkills(cwd, commands ?? []);
        if (closed || skillRead !== task) throw new Error('技能列表已更新，请重新选择');
        return { skills: list };
      }
      const { data } = await request('skills/list', { cwds: [cwd], forceReload: true }, 12000);
      const dir = (s) => acpPath(cwd, s).replace(/^\\\\\?\\/, '');
      const entry = data?.find((e) => dir(e?.cwd) === dir(cwd));
      if (!Array.isArray(entry?.skills)) throw new Error('Codex 没有返回当前目录的技能');
      const byKey = new Map(), rows = [];
      for (const s of entry.skills) {
        if (!s || s.enabled === false || typeof s.name !== 'string' || !s.name || /[\s/\\$\x00-\x1f]/.test(s.name) ||
            typeof s.path !== 'string' || !s.path) continue;
        const key = createHash('sha256').update(s.name + '\0' + s.path).digest('hex').slice(0, 32);
        if (byKey.has(key)) continue;
        byKey.set(key, { type: 'skill', name: s.name, path: s.path });
        const source = limit(s.pluginId, 120).split('@')[0] || ({ repo: '项目', user: '用户', system: '内置', admin: '管理员' })[s.scope] || 'Codex';
        rows.push({ id: key, name: s.name, label: limit(s.interface?.displayName, 120), source,
          desc: limit(s.interface?.shortDescription || s.shortDescription || s.description, 300) });
      }
      if (closed || skillRead !== task) throw new Error('技能列表已更新，请重新选择');
      const names = new Map();
      for (const row of rows) {
        const k = row.source + '\0' + row.name;
        if (!names.has(k)) names.set(k, []);
        names.get(k).push(row);
      }
      // Distinguish same-scope skills without publishing absolute paths to the page.
      for (const group of names.values()) if (group.length > 1) for (const [i, row] of group.entries()) {
        const dirs = byKey.get(row.id).path.split(/[\\/]+/).slice(0, -1);
        if (dirs.at(-1) === row.name) dirs.pop();
        if (dirs.at(-1) === 'skills') dirs.pop();
        const hint = dirs.slice(row.source === '项目' && dirs.at(-1)?.startsWith('.') ? -2 : -1).join('/');
        row.source += ' ' + (i + 1) + (hint ? ' · ' + limit(hint, 60) : '');
      }
      skillCatalog = byKey;
      return { skills: rows, ...(entry.errors?.length && { note: `有 ${entry.errors.length} 个技能未能加载` }) };
    };
    const task = skillRead = read();
    try { return await task; } finally { if (skillRead === task) skillRead = null; }
  }
  function pickedSkills(text, selected) {
    if (selected == null) return [];
    const bad = () => { throw new Error('技能已变化或已移除，请重新选择'); };
    const words = text.split(/\s+/);
    return [...new Set(selected)].map((key) => {
      const skill = skillCatalog?.get(key);
      if (!skill) bad();
      const i = words.findIndex((w) => w.startsWith('$' + skill.name) && !/^(?:[\w:-]|\.[\w.-])/.test(w.slice(1 + skill.name.length)));
      if (i < 0) bad();
      words[i] = ''; // two different paths for one name need two mentions
      return skill;
    });
  }
  const offered = (control, value) => control?.options.some((o) => o.value === value) || control?.plan && value === 'plan';
  async function configure({ field, value, rev, confirmed }) {
    if (closed || !id || !settings || settings.rev !== rev) throw new Error('对话设置已变化，请重新选择');
    const busy = () => started || questions.size || children.size;
    if (updating || busy() && field !== 'mode') throw new Error('请等对话和子任务空闲后再修改设置');
    const control = available.find((c) => c.field === field);
    if (typeof value !== 'string' || !offered(control, value))
      throw new Error('当前对话不支持这个选项');
    if (value === (field === 'mode' && nextMode || control.value)) return;
    if (control.variant) return applySetting(available.find((c) => c.field === 'model'), control.variant + value);
    if (field === 'mode' && confirmed !== true) throw new Error('请先确认权限变更');
    if (field === 'mode' && !gem && value !== control.value) {
      // A new thread has no saved goal. Its capability probe must not delay permission changes.
      if (!goalKnown || resume && goalRead) throw new Error(goalRead ? '正在读取目标状态，请稍后再修改权限' : '无法确认目标状态，请重新打开对话后再修改权限');
      // A goal can start its next turn inside Codex, without calling send() or applyNextMode().
      if (goal?.status === 'active') {
        if (steering || stopping) throw new Error('请等当前操作结束后再修改权限');
        await pauseForMode();
        if (closed || updating || settings.rev !== rev || goal?.status !== 'paused')
          throw new Error('对话状态已变化，权限未更改，请重新选择');
      }
      if (goal && !busy()) {
        nextMode = value;
        return applyNextMode();
      }
    }
    if (field === 'mode' && (busy() || gem && (gemFull || value === 'full') || value === control.value)) {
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
  // A derived Gemini effort is already in its raw model ID. Never copy a permission mode.
  function preferences() {
    return Object.fromEntries(available.filter((c) => !c.variant && ['model', 'thought_level', 'speed', 'plan'].includes(c.field))
      .map((c) => [c.field, c.value]));
  }
  function terminalFork(mode) {
    const control = settings?.controls.find((c) => c.field === 'mode');
    const p = CODEX_MODES.find((m) => m.value === mode)?.params;
    if (gem || closed || updating || !p || mode !== control?.value || !offered(control, mode))
      throw new Error('无法确认终端副本的权限，请重新选择权限后再试');
    // Without explicit overrides codex fork can silently grant the account's full access.
    const args = ['fork', id, '-a', p.approvalPolicy, '-c', `default_permissions="${p.permissions}"`];
    if (p.approvalsReviewer) args.push('-c', `approvals_reviewer="${p.approvalsReviewer}"`);
    return { id, args };
  }
  async function restoreGem(prefs, value) {
    const full = value === 'full', target = Object.entries({ model: prefs?.model, thought_level: prefs?.thought_level, mode: full ? 'default' : value });
    const current = (field) => field === 'mode' ? nativeMode : available.find((c) => c.field === field)?.value;
    for (const [field, wanted] of target) {
      const control = available.find((c) => c.field === field);
      if (field === 'mode' && (!offered(control, wanted) || full && !offered(control, 'full')))
        throw new Error('Gemini 未返回所需的权限选项');
      if (!wanted || current(field) === wanted) continue;
      if (!control?.variant && offered(control, wanted)) await setGemOption(control.id, wanted);
    }
    // Each ACP update replaces all controls and can reset a previous choice.
    if (target.some(([field, wanted]) => wanted && current(field) !== wanted)) throw new Error('Gemini 未能恢复模型或权限设置');
  }
  async function reopenGem(value) {
    const full = value === 'full', old = preferences();
    updating = replacing = true;
    try {
      await terminate(); // never let two processes write the same session
      if (closed) throw new Error('对话已结束');
      proc = restartGem(full);
      replacing = false;
      attaching = true; output = ''; commands = null; nativeMode = undefined;
      invalidateSkills({ commands });
      gemFull = full;
      terminate = watch(proc);
      await init(id);
      await restoreGem(old, value);
    } catch (e) {
      close(); // never send under an unconfirmed launch or fall back to a terminal
      throw new Error('Gemini 权限切换失败，消息未发送：' + e.message);
    } finally { replacing = updating = false; }
  }
  async function applyNextMode() {
    const value = nextMode, control = available.find((c) => c.field === 'mode');
    if (goal?.status === 'active') throw new Error('权限尚未更改，请先暂停目标或停止当前轮次');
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
  function saveIdleMode() {
    if (gem || !nextMode) return;
    // Persist in Codex before this chat can sleep, unless another turn started in the same read.
    queueMicrotask(() => {
      if (!nextMode || closed || started || updating || savingMode || children.size || questions.size || goal?.status === 'active') return;
      savingMode = applyNextMode().finally(() => { savingMode = null; });
      savingMode.catch((e) => { if (!closed) record({ role: 'note', text: '未能保存下一轮权限，请核对后再发送：' + e.message }); });
    });
  }
  let goal = null, goalSeq = 0, goalKnown = !resume, goalRead, compactQueued = false, commandTurn, reviewResult;
  let pausingForMode = false, goalsDisabled = false;
  const noGoals = '当前 Codex 未开启或不支持目标功能';
  function skipMissingGoals(e) {
    // Never discard a live goal, including one announced while a read was in flight.
    if (!e.goalsDisabled || goal) throw e;
    goalKnown = goalsDisabled = true;
    if (!closed) emit({ ...state(), items: [], goalsDisabled });
  }
  async function pauseForMode() {
    const previous = goal;
    pausingForMode = true;
    try {
      await changeGoal('pause');
      if (!sameGoal(previous) || goal.status !== 'paused') throw new Error();
    } catch {
      throw new Error('未确认目标已暂停，权限尚未更改，请先暂停目标或停止当前轮次');
    } finally { pausingForMode = false; }
    record({ role: 'note', text: '已暂停目标以切换权限。当前轮次沿用原权限，目标需要手动继续。' });
  }
  const sameGoal = (g) => goal && g?.threadId === id && goal.objective === g.objective && goal.createdAt === g.createdAt;
  function showGoal(g) {
    if (closed || g !== null && (g?.threadId !== id || typeof g.objective !== 'string' || typeof g.status !== 'string')) return;
    goalKnown = true;
    // Usage ticks should not invalidate the pause button on another device.
    const changed = !sameGoal(g) || goal.status !== g.status;
    if (changed) goalSeq++; // a clear during an in-flight read also supersedes it
    const next = g && { ...g, rev: goalSeq };
    if (isDeepStrictEqual(next, goal)) return;
    goal = next;
    const restored = goalsDisabled;
    goalsDisabled = false;
    emit({ ...state(), items: [], goal, ...(restored && { goalsDisabled }) });
    if (changed && nextMode && goal?.status === 'active' && !updating && !stopping)
      pauseForMode().catch((e) => { if (!closed) record({ role: 'note', text: e.message }); });
  }
  async function readGoal() {
    if (goalRead) return goalRead;
    const prior = goal, seq = goalSeq;
    goalRead = request('thread/goal/get', { threadId: id }, 10000).then((r) => {
      const g = r?.goal;
      if (g === null && goalKnown && !goal) return; // A fresh probe must not invalidate a concurrent goal/set.
      if (prior === goal && seq === goalSeq) showGoal(g);
      if (!goalKnown) throw new Error('未能确认当前目标，请重新打开对话');
      // A matching notification may have arrived first. A clear or replacement invalidates the read for stop().
      if (goalSeq === seq + 1 && sameGoal(g) && goal.status === g.status) return goal.rev;
    }, skipMissingGoals).finally(() => { goalRead = null; });
    return goalRead;
  }
  async function pauseGoal(key) {
    // On resume, turn/started may arrive before the current goal. Never pause a replacement.
    const rev = goal?.rev ?? (!goalKnown && goalRead && await goalRead);
    if (stopping && token === key && goal?.status === 'active' && goal.rev === rev && !updating)
      await changeGoal('pause');
  }
  async function changeGoal(action, objective) {
    const params = { threadId: id, origin: 'user' }, prior = goal, seq = goalSeq;
    updating = true;
    try {
      if (action === 'clear') {
        await request('thread/goal/clear', params, 30000, (r) => {
          if (typeof r?.cleared !== 'boolean') throw new Error('未能确认目标已清除');
          if (prior === goal && seq === goalSeq) showGoal(null);
        });
      } else {
        const status = action === 'pause' ? 'paused' : 'active';
        await request('thread/goal/set', { ...params, status, ...(action === 'set' && { objective }) }, 30000, (r) => {
          const g = r?.goal;
          if (g?.threadId !== id || typeof g.objective !== 'string' || typeof g.status !== 'string')
            throw new Error('未能确认对话目标，请重新打开对话');
          if (prior === goal && seq === goalSeq) showGoal(g);
          if (action === 'set' && sameGoal(g)) recordPrompt('/goal ' + g.objective);
        });
      }
    } finally { updating = false; }
    return { goal };
  }
  function recordPrompt(text) {
    sent++; title ||= limit(text.split('\n')[0], 100);
    record({ role: 'user', text });
  }
  function queueCompact(value) {
    compactQueued = value;
    emit({ ...state(), items: [], compactQueued });
  }
  async function command({ name, text = '', token: active, cancel, action, rev = 0 }) {
    if (savingMode) await savingMode;
    if (closed || !id || attaching || gem || !['review', 'compact', 'goal'].includes(name)) throw new Error('当前对话不支持这个指令');
    if (typeof text !== 'string' || text.length > (name === 'goal' ? 4000 : 8192)) throw new Error('指令内容无效或过长');
    text = text.trim();
    if (name === 'goal') {
      if (!goalsDisabled && (action === 'get' || !goalKnown)) await readGoal();
      if (goalsDisabled) throw new Error(noGoals);
      if (action === 'get') return { goal };
      if (rev !== (goal?.rev ?? 0)) throw new Error('目标已变化，请重新选择');
      if (action === 'set' && goal) throw new Error('请先清除当前目标');
      if (!(action === 'set' && text || action === 'clear' && goal || action === 'pause' && goal?.status === 'active' ||
        action === 'resume' && ['paused', 'blocked', 'usageLimited'].includes(goal?.status))) throw new Error('当前目标不支持这个操作');
    }
    if (closed || updating || stopping || steering) throw new Error('对话状态正在变化，请稍后重试');
    if (name === 'goal' && (action === 'pause' || action === 'clear')) return changeGoal(action);
    if (name === 'compact') {
      if (text || !sent && !resume && !fork) throw new Error('请在已有消息的对话中单独使用 /compact');
      if ((active || started) && active !== token) throw new Error('对话轮次已变化，请重新选择');
      if (cancel) {
        if (cancel !== true || !compactQueued) throw new Error('没有等待压缩的任务');
        return queueCompact(false);
      }
      if (commandTurn === 'compact' || compactQueued) throw new Error('已请求压缩上下文');
      if (started && !current()) return queueCompact(true);
    }
    if (started || current() || children.size) throw new Error('请等对话和子任务空闲并处理完提问后再试');
    if (nextMode) {
      await applyNextMode();
      if (closed || started || current() || updating || nextMode || name === 'goal' && rev !== (goal?.rev ?? 0))
        throw new Error('对话状态已变化，请确认后再试');
    }
    if (name === 'goal') return changeGoal(action, text);
    begin(false);
    const key = token;
    commandTurn = name;
    publish();
    try {
      if (name === 'compact') {
        // /compact acknowledges with {}. The real turn id follows in turn/started.
        await request('thread/compact/start', { threadId: id });
        if (token === key && !turn) quiet = setTimeout(() => {
          if (token === key && !turn) { record({ role: 'note', text: '未收到压缩轮次，请重新打开对话' }); close(); }
        }, 30000);
      } else {
        const target = text ? { type: 'custom', instructions: text } : { type: 'uncommittedChanges' };
        await request('review/start', { threadId: id, target, delivery: 'inline' }, 30000, (r) => {
          if (key !== token) return;
          if (r?.reviewThreadId !== id || !r.turn?.id) throw new Error('未收到审查轮次，请核实后再试');
          turn = r.turn.id;
          recordPrompt(text ? '/review ' + text : '/review');
        });
      }
    } catch (e) {
      if (key === token && !turn) finish('failed', e.message);
      throw e;
    }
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
          // Evict replay rows, not live ACP jobs. Their IDs still guard permission relaunches.
          for (const m of removed) if (m.role === 'tool') trimmedTools.add(m);
          for (const [k, m] of calls) if (trimmedTools.has(m) && m.status !== 'running' && m.status !== 'background') calls.set(k, null);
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
    if (prev) {
      if (!trimmedTools.has(m)) bytes += size(m) - oldSize;
      publish(m);
    } else { calls.set(key, m); record(m); }
    if (m.status === 'completed') for (const c of changes.get(key) ?? []) {
      const e = gem ? acpEdit(c) : codexEdit(c, true);
      if (e.text) record({ role: 'edit', ...e });
    }
    if (m.status !== 'running' && key !== '$plan') { changes.delete(key); if (!gem) calls.set(key, null); }
  }
  function begin(automatic) {
    if (automatic) followUps.length = 0; // never steer an unrelated autonomous turn with an old answer
    lastCarried = followUps.at(-1);
    // Reconnect replays the saved prefix and this live tail once.
    // An unsolicited ACP reply may already be in the transcript with the same prompt count.
    if (lastTurn && !(gem && automatic) && (clipped || items.length > 500 || bytes > 1 << 20) &&
        (!calls.size || gem && [...calls.values()].every((m) => trimmedTools.has(m)))) try {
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
    // Some versions send both exitedReviewMode.review and a final agentMessage with the same text.
    if (!part && status === 'completed' && reviewResult && items.at(-1)?.text !== reviewResult) reply(reviewResult);
    else reply();
    reviewResult = null;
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
      if (!gem || m?.status !== 'background') calls.delete(key);
    }
    const ms = Date.now() - started;
    lastTurn = status === 'completed' && (gem ? !pushed : turn);
    commandTurn = null;
    pushed = false;
    const stopped = stopping;
    // Drop only questions from the interrupted turn. Earlier groups wait in order until answered or skipped.
    if (status !== 'completed') followUps.length = followUps.indexOf(lastCarried) + 1;
    lastCarried = sleeping = null; skips.length = 0;
    processes.clear(); acpTools.clear();
    if (closed) children.clear();
    for (const [rpc, q] of questions) if (!children.has(q.thread)) questions.delete(rpc);
    const compact = compactQueued && status === 'completed' && !current() && !children.size && !closed;
    if (compactQueued) {
      queueCompact(false);
      if (!compact && !closed) record({ role: 'note', text: '已取消排队的上下文压缩' });
    }
    token = started = turn = null; stopping = false; changes.clear();
    if (error) record({ role: 'note', text: limit(error, 1000) });
    // Codex can acknowledge a steer, then discard the queued input on interrupt before recording it.
    if (status !== 'completed' && !closed && pendingAnswers.size) {
      const retry = [...pendingAnswers.values()].filter((a) => a.card !== followUps[0]);
      if (retry.length) {
        record({ role: 'note', text: '本轮提前结束，GPT 未确认收到部分回答。请核对后再答。' });
        followUps.unshift(...retry.map(({ card }) => ({ ...card, key: randomUUID() })));
      }
    }
    pendingAnswers.clear();
    record({ role: 'done', text: String(ms), status, continuing: compact || status === 'completed' && queue.length > 0,
      ...(stopped && { stopped }), ...(error && { error: limit(error, 1000) }) });
    if (compact) {
      // A goal may already have started another turn in this stdout packet.
      const finished = lastTurn;
      queueMicrotask(() => {
        if (closed) return;
        if (started || lastTurn !== finished) return record({ role: 'note', text: '已进入下一轮，取消排队的上下文压缩' });
        command({ name: 'compact' }).catch((e) => {
          if (!closed && lastTurn === finished) record({ role: 'note', text: '未压缩上下文：' + e.message });
        });
      });
    }
    if (queue.length && status !== 'completed') {
      for (const q of queue.splice(0)) record({ role: 'note', text: '排队消息未发送\n' + q.text });
      emit({ ...state(), items: [], queue });
    } else drainQueue();
    saveIdleMode();
  }
  const queueFailure = (e) => `${queue.length} 条排队消息未发送：${limit(e.message, 160)}`;
  function drainQueue() {
    // A daemon can wake agy and finish another turn while the head waits for a permission change.
    if (queuedSend || started || !queue.length) return;
    const next = queue[0];
    queuedSend = send(next.text, null, null, next).catch((e) => {
      if (queue[0] !== next) return;
      const queueError = queueFailure(e);
      for (const q of queue.splice(0)) record({ role: 'note', text: '未发送：' + e.message + '\n' + q.text });
      emit({ ...state(), items: [], queue, ...(!closedByUser && { queueError }) });
    }).finally(() => { queuedSend = null; drainQueue(); });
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
    tellSkips();
  }
  function answer(key, value) {
    const [rpc, q] = questions.entries().next().value ?? [];
    const card = current();
    if (!card || key !== card.key || stopping || !q && (steering || updating)) throw new Error('问题已失效，请刷新后重试');
    if (card.async && value === null) {
      if (card.itemId) dismissQuestion?.(id, card.itemId);
      followUps.shift();
      if (started) skips.push(card);
      publish();
      return tellSkips();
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
  // Codex hears of a skip only from a message. Asleep, it would wait on for an answer; still at work, it may never need one.
  function tellSkips() {
    if (!sleeping || !skips.length || followUps.length || questions.size || steering || stopping) return;
    const asked = skips.splice(0).flatMap((c) => c.questions.map((q) => q.text)).join('\n');
    return send(asked + '\n跳过，请你自己判断并继续', token)
      .catch((e) => { if (!closed) record({ role: 'note', text: '没能告诉 GPT 你跳过了问题，请发一句话让它继续：' + e.message }); });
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
    saveIdleMode();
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
    if (done && i.type === 'userMessage' && pendingAnswers.size) {
      // Older CLIs omit clientId. Match only one outstanding answer with exactly the same text.
      const key = i.clientId ?? [...pendingAnswers].find(([, a]) => i.content?.some((v) => v.type === 'text' && v.text === a.text))?.[0];
      pendingAnswers.delete(key);
      return;
    }
    if (i.type === 'sleep') {
      if (!done) sleeping = i.id;
      else if (sleeping === i.id) sleeping = null;
      publish();
      return tellSkips();
    }
    if (done && i.type === 'exitedReviewMode' && typeof i.review === 'string') reviewResult = i.review;
    if (i.type === 'agentMessage' || i.type === 'plan') {
      if (!done) return;
      if (i.type === 'agentMessage' && i.text) reviewResult = null;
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
        // Older Codex versions deserialize the RPC method as a Rust enum instead of reporting -32601.
        if (error && req.method.startsWith('thread/goal/') && (error.code === -32601 || error.code === -32600 &&
            (error.message === 'goals feature is disabled' || error.message?.startsWith('Invalid request: unknown variant `' + req.method + '`, expected '))))
          throw Object.assign(new Error(noGoals), { goalsDisabled: true });
        if (error) throw Object.assign(new Error(limit(error.message, 500) || '请求失败'), { uncertain: req.method === 'turn/start' && !!turn });
        req.onResult?.(result); req.resolve(result);
      } catch (e) {
        req.reject(e);
        if (req.token === token && ['session/prompt', 'turn/start', 'review/start', 'thread/compact/start'].includes(req.method)) {
          // A goal can start while our prompt is awaiting acknowledgement. Only its own completion ends it.
          if (turn) record({ role: 'note', text: '无法确认消息是否送达：' + e.message });
          else finish('failed', e.message);
        }
      }
      return;
    }
    if (!gem && id && rpc == null && p?.threadId === id) {
      if (method === 'thread/goal/updated') return showGoal(p.goal);
      if (method === 'thread/goal/cleared') return showGoal(null);
    }
    if (rpc != null && questions.has(rpc)) return;
    if (!gem && id && rpc == null && method === 'skills/changed') return invalidateSkills();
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
        if (!Array.isArray(u.availableCommands)) return;
        initialCommands = null;
        const unique = new Map();
        for (const c of u.availableCommands) {
          const name = typeof c?.name === 'string' && c.name.replace(/^\//, '');
          if (!name || name.length > 160 || /^logout$/i.test(name) || /[\s/\\\x00-\x1f]/.test(name)) continue;
          unique.set(name, { name, hint: limit(c.input?.hint, 120), desc: limit(c.description, 300) });
        }
        commands = [...unique.values()];
        return invalidateSkills({ commands });
      }
      if (u.sessionUpdate === 'config_option_update') return acpSettings(u.configOptions);
      if (u.sessionUpdate === 'session_info_update' && u.title) title = limit(u.title, 100);
      if (u.sessionUpdate === 'usage_update') {
        if (u.size > 0) ctx = Math.round(100 * u.used / u.size);
        cancelledWake = false;
      }
      if ((u.sessionUpdate === 'tool_call_update' || u.sessionUpdate === 'tool_call') && calls.get(u.toolCallId)?.status === 'background') {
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
      if (!started && p.turn.id !== lastTurn) {
        turn = p.turn.id; begin(true);
        // A continuation already in flight may overtake the pause. Only interrupt the new turn.
        if (nextMode || pausingForMode) {
          record({ role: 'note', text: '新权限尚未确认，已请求停止自动续写。请确认权限后手动继续。' });
          stop(token, true).catch(() => { if (!closed) record({ role: 'note', text: '未确认自动续写已停止，请检查当前任务和权限。' }); });
        }
      }
      // Inline review starts an inner turn but its prompts, approvals and completion use the root id.
      else if (started && !turn) turn = commandTurn === 'review' && p.turn.rootTurnId || p.turn.id;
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
  // A failed permission relaunch may exit before send() rejects. Publish the unsent messages before 'gone'.
  const exited = new Promise((resolve) => { resolveExit = () => resolve(queuedSend); });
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
      closedByUser = byUser === true;
      if (closedByUser && started) { stopping = true; finish('interrupted'); }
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
    const copying = !!fork && !id; // reopening for a permission change must resume the child
    function verifyForkMode(s) {
      const sandbox = s.sandboxPolicy ?? s.sandbox, p = CODEX_MODES[0].params;
      if (s.approvalPolicy !== p.approvalPolicy || s.approvalsReviewer !== p.approvalsReviewer ||
          s.activePermissionProfile && s.activePermissionProfile.id !== p.permissions ||
          sandbox?.type !== 'readOnly' || sandbox.networkAccess || sandbox.writableRoots?.length)
        throw new Error('无法确认副本的只读权限，已停止打开');
    }
    // Bind before consuming any live events in the same read as the handshake. Ignore earlier load replay.
    function attached(r) {
      const actual = gem ? r?.sessionId ?? session : r?.thread?.id;
      if (typeof actual !== 'string' || !/^[\w-]{1,128}$/.test(actual) || session && actual !== session) throw new Error('对话编号不匹配');
      if (copying) {
        if (actual === fork.id || !gem && r.thread.forkedFromId !== fork.id) throw new Error('没有取得独立的对话副本');
        if (!gem) verifyForkMode(r);
        fork.claim?.(actual); // reserve the child before another tab can resume it
      }
      if (!id && (session || copying)) before = historyEnd(actual);
      id = actual;
      attaching = copying;
      if (gem) acpSettings(r?.configOptions);
      else if (r.model) codexSettings(r);
      if (!gem && session) for (const item of resumeQuestions?.(actual) ?? []) addQuestion(item);
    }
    if (gem) {
      const info = await request('initialize', { clientInfo, protocolVersion: 1, clientCapabilities: {} });
      if (info.protocolVersion !== 1) throw new Error('当前 agy 版本不支持 ACP v1');
      const cap = info.agentCapabilities;
      canResume = !!(cap?.sessionCapabilities?.resume || cap?.loadSession);
      canFork = !!cap?.sessionCapabilities?.fork;
      const nativeCopy = copying && !fork.messages;
      if (nativeCopy && !canFork) throw new Error('当前 agy 版本未提供复制对话功能');
      const method = nativeCopy ? 'session/fork' : !session ? 'session/new' : cap?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
      if (method === 'session/load' && !cap?.loadSession) throw new Error('当前 agy 版本不支持恢复对话');
      await request(method, { cwd, mcpServers: [], ...(nativeCopy || session ? { sessionId: nativeCopy ? fork.id : session } : {}) }, 30000, attached);
      if (copying) {
        if (!nativeCopy && before && wakeStatus?.(id)?.first) throw new Error('Gemini 副本已有消息，已停止打开');
        await restoreGem(fork.prefs, 'default');
        if (!nativeCopy) {
          inherited = fork.context(id);
          for (const m of fork.messages) { items.push(m); bytes += size(m); } // replay only, no completion notifications
        }
        fork = null;
        attaching = false;
      }
      if (initialCommands) { receive(initialCommands); initialCommands = null; }
    } else {
      await request('initialize', { clientInfo, capabilities: { experimentalApi: true } });
      write({ method: 'initialized', params: {} });
      if (fork) {
        if (!fork.lastTurnId) throw new Error('请等 GPT 完成一次回复后再复制');
        // Codex copies the goal too. Defer it, then clear it only on the verified child before any prompt.
        const prefs = fork.prefs ?? {};
        await request('thread/fork', { cwd, ...CODEX_MODES[0].params, threadId: fork.id, lastTurnId: fork.lastTurnId, model: prefs.model, threadSource: 'user',
          ...(prefs.thought_level && { config: { model_reasoning_effort: prefs.thought_level } }),
          ...(prefs.speed && { serviceTier: prefs.speed === 'priority' ? 'priority' : null }),
          excludeTurns: true, deferGoalContinuation: true }, 30000, attached);
        await request('thread/goal/clear', { threadId: id, origin: 'user' }, 30000, (r) => {
          if (typeof r?.cleared !== 'boolean' || !r.cleared && goal) throw new Error('未能确认副本目标已清除');
        }).catch(skipMissingGoals);
        if (prefs.plan === 'plan') {
          await loadCatalog();
          await applySetting({ field: 'plan' }, 'plan');
        }
        // A copied goal can be announced during clear. Recheck it without deleting a replacement.
        if (goal) await readGoal();
        if (goal) throw new Error('未能确认副本目标已清除');
        if (threadSettings) verifyForkMode(threadSettings);
        if (prefs.model && model !== prefs.model || prefs.thought_level && (threadSettings?.effort ?? threadSettings?.reasoningEffort) !== prefs.thought_level ||
            prefs.speed && (threadSettings?.serviceTier ?? 'default') !== prefs.speed)
          throw new Error('GPT 未确认副本的模型、思考深度或速度，已停止打开');
        attaching = false;
      } else await request(resume ? 'thread/resume' : 'thread/start', { cwd,
        ...(resume && { threadId: resume, excludeTurns: true }) }, 30000, attached);
      if (model && fork?.prefs?.plan !== 'plan') loadCatalog().catch(() => {});
      if (model && !fork) readGoal().catch(() => {});
    }
    return id;
  }
  async function send(text, active, selected, queued) {
    if (savingMode) await savingMode;
    if (attaching) throw new Error('对话还没连接好');
    if (selected != null) {
      if (gem || !Array.isArray(selected) || selected.length > 16 || selected.some((v) => typeof v !== 'string' || !/^[0-9a-f]{32}$/.test(v)))
        throw new Error('技能选择无效，一次最多选择 16 个');
      if (!skillCatalog || skillRead) await skills();
    }
    if (updating) throw new Error('正在修改对话设置，请稍后再发');
    if (closed || !id || !proc.stdin.writable) throw new Error('对话还没连接好');
    if (inherited && sent && wakeStatus?.(id)?.first) inherited = ''; // a failed RPC can still have recorded the prompt
    if (typeof text !== 'string' || !text.trim() || text.length + inherited.length > 1 << 20) throw new Error('消息为空或过长');
    // agy recognizes commands anywhere in the text. Logging out affects every chat on this machine.
    if (gem && /(?:^|[\s\u0085])\/logout(?=[\s\u0085]|$)/i.test(text)) throw new Error('/logout 会退出本机所有 Gemini 对话的账号，请在终端管理登录');
    const input = () => [{ type: 'text', text, text_elements: [] }, ...pickedSkills(text, selected)];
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
        if (nextMode && goal && goal.status !== 'complete') throw new Error('本轮仍使用原权限，请等本轮结束后再发送');
        const asked = followUps[0];
        // Only earlier groups survive an interrupted turn. Register before writing in case the item precedes the ACK.
        const clientUserMessageId = asked && followUps.includes(lastCarried) ? randomUUID() : undefined;
        if (clientUserMessageId) pendingAnswers.set(clientUserMessageId, { card: asked, text });
        let recorded = false;
        steering = active;
        try {
          // The ACK and turn/completed can share one stdout read. Record before consuming the next frame.
          await request('turn/steer', { threadId: id, expectedTurnId: turn, clientUserMessageId, input: input() }, 30000, () => {
            if (token !== active) return;
            if (asked && asked === followUps[0]) followUps.shift();
            record({ role: 'user', text });
            recorded = true;
          });
          if (!recorded) throw Object.assign(new Error('本轮已结束，无法确认补充消息是否送达，请核实后再发'), { uncertain: true });
        } finally {
          if (!recorded) pendingAnswers.delete(clientUserMessageId);
          if (steering === active) steering = null;
        }
      }
      return;
    }
    if (steering) throw new Error('正在确认上一条补充消息，请稍后再试');
    const asked = followUps[0];
    if (nextMode) {
      if (selected) pickedSkills(text, selected); // reject stale picks before changing permissions
      await applyNextMode();
      if (queued && (started || queue[0] !== queued)) return;
      if (closed || started || questions.size || updating || nextMode || asked !== followUps[0]) throw new Error('对话状态已变化，请确认后再发');
    }
    const parts = gem ? null : input();
    if (asked) followUps.shift();
    begin(false);
    const key = token;
    try {
      if (gem) {
        const prompt = text.replace(/^ {0,3}>.*$/gm, (line) => line.replace(/([\s\u0085])\/(?=[^/\s\u0085]+(?:[\s\u0085]|$))/g, '$1/\u200b'));
        request('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: prompt + inherited }] }, 0, ({ stopReason }) => {
          inherited = '';
          if (token !== key) return;
          if (stopReason === 'cancelled') finish('interrupted');
          else if (stopReason === 'end_turn') finish('completed');
          else finish('failed', '本轮提前结束：' + stopReason);
        }).catch((e) => { if (token === key) finish('failed', e.message); });
        if (queued) { queue.shift(); emit({ ...state(), items: [], queue }); }
        recordPrompt(text);
      } else {
        recordPrompt(text);
        // A late receipt for this answer must not acknowledge a later, identically worded steer.
        await request('turn/start', { threadId: id, input: parts, ...(lastCarried && { clientUserMessageId: randomUUID() }) }, 30000, (r) => {
          if (token !== key) return;
          if (!r?.turn?.id) throw Object.assign(new Error('未收到轮次编号，请核实消息是否送达'), { uncertain: true });
          turn = r.turn.id; publish();
        });
      }
    } catch (e) {
      if (token === key && !turn) finish('failed', queued ? queueFailure(e) : e.message);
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
  async function mcp({ act, name, version, confirmed }) {
    if (!id || closed || updating) throw new Error('对话状态已变化，请稍后重试');
    const change = act === 'enable' || act === 'disable', list = act === 'list';
    if (!(list || change || !gem && (act === 'reload' || act === 'login'))) throw new Error('不支持这项 MCP 操作');
    if ((change || act === 'login') && !mcpName(name)) throw new Error('MCP 服务器名称无效');
    if (change && (!version || typeof version !== 'string' || confirmed !== true)) throw new Error('请先确认 MCP 配置变更');
    const check = () => {
      if (closed || started || questions.size || children.size) throw new Error('请等当前对话和子任务空闲后再操作 MCP');
    };
    if (!list) { check(); updating = true; }
    try {
      if (gem) return await runGemMcp({ act, name, version });
      return await codexMcp(request, check, id, cwd, codexHome, act, name, version);
    } finally { if (!list) updating = false; }
  }
  async function stop(key, continuationOnly = false) {
    if (!started || stopping) return;
    if (key !== token) throw new Error('对话已进入下一轮，请重试');
    if (compactQueued) queueCompact(false);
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
        // Interrupting a single turn leaves an active Codex goal free to start the next one.
        const pause = pauseGoal(key).catch(() => {
          if (!closed) record({ role: 'note', text: '未能确认目标已暂停，请检查目标状态。' });
        });
        // Codex can acknowledge turn/start just before the turn becomes interruptible.
        for (let retry = 0; ; retry++) {
          try { await request('turn/interrupt', { threadId: id, turnId: turn }); break; }
          catch (e) {
            if (retry === 4 || !/no active turn to interrupt/i.test(e.message)) throw e;
            await new Promise((r) => setTimeout(r, 75 << retry));
            if (token !== key || draining?.done) break;
          }
        }
        await pause;
        if (continuationOnly) return; // leave background jobs and children from the original turn alone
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
    return { ...state(), before, queue, commands, settings, goal, ...(goalsDisabled && { goalsDisabled }), compactQueued, items: tail, reset: true, ...(clipped && { clipped }) };
  }
  return { ready: init().catch((e) => { close(); throw e; }), exited, close, send, stop, answer, configure, command, state, snapshot,
    skills, mcp, preferences, terminalFork, get updating() { return updating || !!fork && attaching; }, get canFork() { return canFork; },
    get hasChildren() { return children.size > 0; },
    get before() { return before; }, get title() { return title; }, get sent() { return sent; }, get line() { return { model, ctx }; } };
}

const mcpName = (s) => typeof s === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,159}$/u.test(s);

async function codexMcp(request, check, threadId, cwd, home, act, name, version) {
  // Raw errors and MCP records may contain headers, command arguments or URLs with credentials.
  const rpc = async (method, params, message) => {
    try { return await request(method, params, 15000); } catch { throw new Error(message); }
  };
  const reload = (error) => rpc('config/mcpServer/reload', {}, error);
  async function list() {
    const rows = [], cursors = new Set(), names = new Set(), duplicate = new Set();
    let cursor = null;
    do {
      const error = '无法获取 Codex 的 MCP 状态，请刷新后重试';
      const page = await rpc('mcpServerStatus/list', { threadId, cursor, detail: 'toolsAndAuthOnly' }, error);
      if (!Array.isArray(page?.data) || cursors.has(page.nextCursor)) throw new Error(error);
      for (const r of page.data) {
        if (!mcpName(r?.name)) continue;
        if (names.has(r.name)) duplicate.add(r.name);
        names.add(r.name);
        const status = ['notStarted', 'starting', 'connected', 'authenticationRequired', 'failed', 'cancelled', 'disabled'].includes(r.runtimeStatus)
          ? r.runtimeStatus : 'unknown';
        const login = status !== 'disabled' && (r.authStatus === 'notLoggedIn' || status === 'authenticationRequired');
        rows.push({ name: r.name, status, tools: Object.keys(r.tools ?? {}).filter(mcpName), login, plugin: !!r.pluginId, env: r.environmentId });
      }
      cursor = page.nextCursor;
      if (cursor) cursors.add(cursor);
    } while (cursor);
    // No plugin, project or managed setting may be changed by an account-level toggle.
    const config = home && rows.length ? await request('config/read', { cwd, includeLayers: true }, 8000).catch(() => null) : null;
    const layers = config?.layers ?? [], file = home && path.join(home, 'config.toml');
    const user = file && await fs.lstat(file).then((s) => s.isFile() && s.nlink === 1, () => false) &&
      layers.find((l) => l.name?.type === 'user' && !l.name.profile && !l.disabledReason &&
        typeof l.name.file === 'string' && !path.relative(file, l.name.file));
    return rows.map(({ name, status, tools, login, plugin, env }) => {
      const row = { name, status, tools };
      if (!duplicate.has(name) && (!env || env === 'local')) {
        if (login) row.login = true;
        const owns = (l) => Object.hasOwn(l.config?.mcp_servers ?? {}, name);
        if (!plugin && /^sha256:[a-f0-9]{64}$/.test(user?.version) && /^[a-zA-Z0-9_-]+$/.test(name) && owns(user) &&
          !layers.some((l) => l !== user && owns(l)) &&
          config.config?.mcp_servers?.[name]?.enabled === (status !== 'disabled')) row.version = user.version;
      }
      return row;
    });
  }
  if (act === 'reload') await reload('Codex 未确认重新连接，请刷新状态');
  const servers = await list();
  if (act === 'list' || act === 'reload') return { servers };
  check();
  const row = servers.find((s) => s.name === name);
  if (act === 'login') {
    if (!row?.login) throw new Error('这台服务器当前不能登录，请刷新状态');
    const error = '无法取得安全的登录地址，请在电脑上登录';
    const result = await rpc('mcpServer/oauth/login', { threadId, name }, error);
    let url;
    try { url = new URL(result?.authorizationUrl); } catch { throw new Error(error); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some((k) => /token|password|secret|api[_-]?key|^code$/i.test(k))) throw new Error(error);
    return { authorizationUrl: url.href };
  }
  if (row?.version !== version || (row.status === 'disabled') !== (act === 'enable')) throw new Error('MCP 配置已变化，请刷新再选择');
  const error = 'Codex 未确认更改，请刷新状态并检查账号配置';
  const result = await rpc('config/value/write', { keyPath: `mcp_servers.${name}.enabled`, value: act === 'enable',
    mergeStrategy: 'upsert', expectedVersion: version }, error);
  if (result?.status !== 'ok') throw new Error(error);
  await reload('MCP 配置已保存，重新连接失败，请稍后重试');
  return { servers: await list(), note: '已保存到当前 GPT 账号。其他对话可重新连接以应用更改。' };
}

module.exports = { connectAgent, codexCommand, codexEdit, textEdit, limit, gemSkills, validQuestionGroup };
