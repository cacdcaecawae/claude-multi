// node web.test.js: real Chromium layout and keyboard checks, with a temporary profile and fake API only.
const assert = require('assert'), fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const { spawn } = require('child_process');
const browser = process.env.BROWSER_EXE || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find((f) => fs.existsSync(f));
if (!browser) throw Error('Set BROWSER_EXE to a Chromium browser executable');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-browser-test-'));
const state = { me: 'isolated test', butlerOn: true, sessions: [{ id: 'A', title: 'Test conversation', acct: 0, cwd: 'C:/test', at: Date.now(), pid: 123 }],
  notes: [], gpt: [], oai: true, sdkModels: require('./sdk').MODELS, tickets: [], waits: [], usage: { accounts: [{ label: 'test', windows: [], runway: 2 }], rec: 0, open: true, projects: [] } };
const long = 'Full answer '.repeat(2500) + 'END_MARKER';
let historyId = 'A', oai = { items: [], busy: false }, oaiSent = null; // a GPT 聊天 one as the service has it, and the message it got
let termBusy = false, opens = 0; // a stream whose screen shows Claude at work (its end never sent); the terminals opened
let restarts = 0; // 设置's 重启网页服务 asked
let cliChecks = 0;
let termGem = '', gemRes = null; // one whose screen shows agy's (these rows), and its stream, to show more on it later
let claudeRes = null; // the last Claude terminal's stream, to show more on it later
const inputs = []; // what was typed into the terminals (/api/input), in order
const openBodies = []; // what each open asked for
let chat, chatStream, failSend = false, retryOpen = false, failHistory = false;
const mcpPosts = [], skillRequests = [];
let chatSkills = [];
const chatPosts = [], frame = (data) => chatStream.write(`event: agent\ndata: ${JSON.stringify({ id: 'thread', busy: true, token: data.busy === false ? null : 'turn', items: [], ...data })}\n\n`);
let histHang = false, hung = null; // the next history read never answered (a phone's request left hanging); that one
// set: the record, each read given what's past its from (as the service's: a read thrown away, or a closed one's still on
// its way, took the messages away when each read took them, and the next test's conversation never got them); else the
// long answer every time
let histFeed = null;
let histQueue = null; // set: what the record says waits in Claude's queue, with every read
const histReads = []; // when each history read came
const histUrls = []; // what each asked (the last 50)
// 新对话's 浏览: each folder's folders and files (a path: its own), and the places at the top ('')
const dirs = { '': { path: '', up: null, dirs: ['C:/Users/ly', 'C:/Users/ly/Desktop', 'D:/'], files: [] },
  'D:/': { path: 'D:/', up: '', dirs: ['D:/work', 'D:/.cache'], files: ['a.civa'] }, 'D:/work': { path: 'D:/work', up: 'D:/', dirs: [], files: [] } };
let oaiHold = null; // a promise: GPT 聊天's send answered only once it settles
let oaiSame = 0; // GPT 聊天 asked with the version it has (oai.v): answered "unchanged", counted
let stateHold = null, stateHeld = false; // a promise: the next /api/state answered once it settles, with the state as it was when asked (held: it came)
// an API 额度 one as the service has it (/api/sdk), and what the page sent it: messages, answers, 停止
let stopResult, rejectAnswer = false, sdkState = { busy: false }; const sdkPosts = [];
const cmdAsks = []; // whose commands / asked for, in turn
let branchOpen; // an already started replacement tab with a different key and conversation id
const CMDS = [{ name: 'usage', desc: 'Show usage', hint: '' }, { name: 'usage-credits', desc: 'Credits', hint: '' }, { name: 'clear', desc: 'Start anew', hint: '[name]' }, { name: 'status', desc: 'Status', hint: '' }];
dirs['D:\\figs'] = { path: 'D:\\figs', up: 'D:\\', dirs: ['D:\\figs\\old'], files: ['图7.pptx', 'a.png', 'x.exe'] };
dirs['C:/test'] = { path: 'C:/test', up: 'C:/', dirs: ['C:/test/sub'], files: ['a.png', 'b.md'] }; // conversation A's folder
dirs['C:/test/sub'] = { path: 'C:/test/sub', up: 'C:/test', dirs: [], files: ['c.txt'] };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/input') { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { try { inputs.push(JSON.parse(b).data); } catch {} }); }
  if (url.pathname === '/api/open') { opens++; let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { try { openBodies.push(JSON.parse(b)); } catch {} }); }
  if (url.pathname === '/api/open' && retryOpen) { retryOpen = false; res.statusCode = 503; return res.end('{"err":"对话正在切换","retry":true}'); }
  if (url.pathname === '/api/open' && branchOpen) {
    if (branchOpen.err) res.statusCode = 400;
    return res.end(JSON.stringify(branchOpen));
  }
  if (url.pathname === '/api/agent') {
    let b = ''; req.on('data', (d) => (b += d));
    return req.on('end', () => {
      const r = JSON.parse(b);
      res.setHeader('content-type', 'application/json');
      if (r.op === 'skills') {
        skillRequests.push(r);
        return res.end(JSON.stringify({ skills: chatSkills }));
      }
      if (r.op === 'mcp') {
        mcpPosts.push(r);
        if (r.act === 'login') return res.end(JSON.stringify({ authorizationUrl: 'https://login.test/authorize?state=demo' }));
        return res.end(JSON.stringify({ servers: [{ name: 'echo', status: r.act === 'disable' ? 'disabled' : 'connected', tools: ['echo'], version: 'v1' },
          { name: 'remote', status: 'authenticationRequired', tools: [], login: true }] }));
      }
      chatPosts.push(r);
      if (r.op === 'send' && failSend) { res.statusCode = 400; return res.end(JSON.stringify({ err: 'busy', uncertain: failSend === 'unknown' })); }
      if (r.op === 'configure') {
        if (r.value === 'blocked') { res.statusCode = 400; return res.end(JSON.stringify({ err: '该模型暂不可用' })); }
        const s = chat.settings;
        chat.settings = { rev: s.rev + 1, controls: s.controls.map((c) => c.field === r.field ? { ...c, value: r.value } : c) };
        frame({ settings: chat.settings, busy: false });
      }
      res.end('{}');
    });
  }
  if (url.pathname === '/api/restart') restarts++;
  if (url.pathname === '/api/cli-updates/check') {
    assert.equal(req.method, 'POST');
    cliChecks++;
    res.setHeader('content-type', 'application/json');
    return setTimeout(() => res.end(JSON.stringify(state.cliUpdates)), 100);
  }
  if (url.pathname === '/api/history') { histReads.push(Date.now()); histUrls.push(url.search); if (histUrls.length > 50) histUrls.shift(); }
  if (url.pathname === '/api/history' && histHang) { histHang = false; hung = res; return; } // left open, never answered
  if (url.pathname === '/api/history' && failHistory && url.searchParams.has('end')) { failHistory = false; return res.end('{"err":"读不到历史"}'); }
  if (url.pathname.startsWith('/api/peek') && /missing/.test(url.searchParams.get('path'))) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('没有这个文件：' + url.searchParams.get('path')); }
  if (url.pathname.startsWith('/api/peek') && /oldsvc/.test(url.searchParams.get('path'))) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"err":"没有这个地址"}'); } // a service before 预览
  if (url.pathname.startsWith('/api/peek') && !url.searchParams.has('warm')) return setTimeout(() => { res.setHeader('content-type', 'text/plain'); res.end('the file'); }, 1500); // (an Office one's PDF takes a while)
  if (url.pathname === '/api/project') { // 项目, kept as the service keeps them
    let b = ''; req.on('data', (d) => (b += d));
    return req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(require('./claude-multi').projectOp(state.projects ??= [], JSON.parse(b)))); });
  }
  if (url.pathname === '/api/oai/send') {
    let b = ''; req.on('data', (d) => (b += d));
    return req.on('end', () => (oaiHold ?? Promise.resolve()).then(() => { // oaiHold: one still on its way
      oaiSent = JSON.parse(b);
      oai = { items: [{ role: 'user', text: oaiSent.text, at: Date.now() }], busy: true, since: Date.now(), opts: { mode: oaiSent.mode, effort: oaiSent.effort } };
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'oai-1' }));
    }));
  }
  if (url.pathname.startsWith('/api/sdk/')) {
    let b = ''; req.on('data', (d) => (b += d));
    return req.on('end', () => {
      sdkPosts.push([url.pathname.slice(9), JSON.parse(b)]);
      if (rejectAnswer && url.pathname === '/api/sdk/answer') {
        res.writeHead(409, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ err: '它问的已经变了' }));
      }
      if (url.pathname === '/api/sdk/send') sdkState = { busy: true, since: Date.now(), note: '正在启动', model: JSON.parse(b).model };
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(url.pathname === '/api/sdk/send' ? { id: 'S1' } : url.pathname === '/api/sdk/stop' ? stopResult ?? {} : {}));
    });
  }
  if (url.pathname === '/api/term') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (url.searchParams.get('key') === 'native') { chatStream = res; frame({ ...chat, reset: true }); return; }
    if (url.searchParams.get('key') === 'branch-key') {
      res.write('event: agent\ndata: {"id":"child","items":[],"before":0,"reset":true,"busy":false}\n\n');
      return;
    }
    res.write('event: size\ndata: {"w":100,"h":30,"kind":"pty"}\n\n');
    // Claude Code's copies (OSC 52): one in the output sent again on connecting, one live after it
    const osc = (t) => `event: data\ndata: ${JSON.stringify(`x\x1b]52;c;${Buffer.from(t).toString('base64')}\x07y`)}\n\n`;
    res.write(osc('旧的复制'));
    if (termBusy) res.write(`event: data\ndata: ${JSON.stringify('\r\n✻ Thinking… (3s · esc to interrupt)\r\n')}\n\n`);
    if (termGem) { gemRes = res; res.write(`event: data\ndata: ${JSON.stringify(termGem)}\n\n`); } else claudeRes = res;
    setTimeout(() => res.write(osc('终端里复制的中文')), 300);
    return;
  }
  if (url.pathname === '/api/state' && stateHold) { // held: the state as it was, answered after what's asked meanwhile
    const was = JSON.stringify(state), hold = stateHold; stateHold = null; stateHeld = true;
    return hold.then(() => { res.setHeader('content-type', 'application/json'); res.end(was); });
  }
  if (url.pathname.startsWith('/api/')) {
    const data = url.pathname === '/api/state' ? state : url.pathname === '/api/asks' ? []
      : url.pathname === '/api/tokens' ? tokens
      : url.pathname === '/api/open' ? chat ? { key: 'native', pid: 321, kind: 'agent', id: 'thread' } : { key: 'fixture', pid: 123, kind: 'pty' }
      : url.pathname === '/api/machines' ? [{ id: 'here', name: 'PC', cpu: 50, cpuClaude: 20, mem: 8 * 2 ** 30, memClaude: 2 * 2 ** 30, memAll: 16 * 2 ** 30, n: 3 }]
      : url.pathname === '/api/history' ? { id: historyId, start: 0, end: histFeed?.length ?? 1, items: histFeed ? histFeed.slice(Number(url.searchParams.get('from') ?? 0)) : [{ role: 'claude', text: long }], ...(histQueue && { queue: histQueue }) }
      : url.pathname === '/api/upload' ? { path: 'C:/uploads/' + decodeURIComponent(req.headers['x-name'] ?? 'picture.png') }
      : url.pathname === '/api/oai' ? (oai.v && url.searchParams.get('v') === oai.v ? (oaiSame++, { same: true }) : { ...oai, title: 'Pro 你好' })
      : url.pathname === '/api/sdk' ? sdkState
      : url.pathname === '/api/commands' ? (cmdAsks.push(url.searchParams.get('id') ?? url.searchParams.get('dir') ?? url.searchParams.get('mac')), url.searchParams.get('id') === 'M' ? { commands: [{ name: 'clear', desc: 'Start anew', hint: '[name]', also: ['reset'], builtin: true }, { name: 'maintain-formal-verification-skill', desc: 'a Mac skill', hint: '', also: [], builtin: false }] } : { commands: CMDS })
      : url.pathname.startsWith('/api/peek') ? { type: /\.exe$/.test(url.searchParams.get('path')) ? 'application/octet-stream' : /\.pptx$/.test(url.searchParams.get('path')) ? 'application/pdf' : 'image/png' }
      : url.pathname === '/api/dirs' ? dirs[url.searchParams.get('path')] ?? { err: '打不开' } : {};
    res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(data));
  }
  const relative = url.pathname === '/' ? 'web.html' : url.pathname.startsWith('/lib/') ? 'node_modules/' + url.pathname.slice(5) : url.pathname.slice(1);
  const file = path.resolve(__dirname, relative);
  if (!file.startsWith(__dirname + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.setHeader('content-type', ({ '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
// the PC's day, not this computer's: 用量's 今天 is its last one
const z = { i: 0, o: 0, cw: 0, cr: 0, usd: 0, n: 0 }, tokens = { accounts: [{ label: 'a', total: 7, usd: 0 }], total: 7, usd: 0, today: '2000-01-02',
  days: [{ d: '2000-01-02', ...z, i: 7, n: 1, by: [{ ...z, i: 7, n: 1 }] }] };
let proc, socket, id = 0;
const pending = new Map(), errors = [];
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id, timeout = setTimeout(() => { pending.delete(n); reject(Error('CDP timeout: ' + method)); }, 15000);
    pending.set(n, { resolve: (r) => { clearTimeout(timeout); resolve(r); }, reject: (e) => { clearTimeout(timeout); reject(e); } });
    socket.send(JSON.stringify({ id: n, method, params }));
  });
}
async function evaluate(expression) {
  const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
const press = async (key, shift = false) => {
  const windowsVirtualKeyCode = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowRight: 39 }[key];
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode, modifiers: shift ? 8 : 0 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode });
};
(async () => {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  // a mouse and keyboard, as the page's FINE wants: on a touch screen, or with no desktop (over SSH), it'd be taken for a phone
  proc = spawn(browser, ['--headless=new', '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Browser startup timeout')), 15000); let log = '';
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.stderr.on('data', (d) => { log += d; const m = log.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const origin = new URL(ws).origin.replace('ws:', 'http:');
  const targets = await (await fetch(origin + '/json/list')).json();
  socket = new WebSocket(targets.find((x) => x.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  socket.addEventListener('message', (event) => {
    const m = JSON.parse(event.data), p = pending.get(m.id);
    if (p) { pending.delete(m.id); if (m.error) p.reject(Error(m.error.message)); else p.resolve(m.result); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  await call('Runtime.enable'); await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.copied=t;(window.copies||=[]).push(t);}}});` });
  await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port });
  for (let i = 0; i < 100 && !(await evaluate("typeof state!=='undefined' && !!state")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await evaluate('!!state'), true);
  await evaluate("document.querySelector('[data-open=\"A\"]').focus()"); await press('Enter');
  for (let i = 0; i < 100 && !(await evaluate("!!document.querySelector('.hm[data-raw]')")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await evaluate("document.querySelector('.hm[data-raw]').dataset.raw.endsWith('END_MARKER')"), true);
  for (let i = 0; i < 40 && !(await evaluate("(window.copies||[]).includes('终端里复制的中文')")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await evaluate('window.copies'), ['终端里复制的中文']); // the live copy, not the one sent again
  console.log('browser terminal copy (OSC 52) ok');
  await evaluate("document.querySelector('.hm[data-raw] [data-copy]').click()");
  assert.equal(await evaluate('window.copied'), long);
  assert.equal(await evaluate("!!document.querySelector('.hm.long [data-more]')"), true);
  await evaluate("document.querySelector('.hm.long [data-more]').click()");
  assert.equal(await evaluate("document.querySelector('.hm.long').classList.contains('open')"), true);
  console.log('browser history, long answer and copy ok');

  await evaluate("document.querySelector('.send textarea').value='draft A';document.querySelector('.send textarea').dispatchEvent(new Event('input'));localStorage.setItem('cm-draft:B','draft B')");
  historyId = 'B';
  for (let i = 0; i < 60 && !(await evaluate("allConvs()[0].id==='B'")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await evaluate("document.querySelector('.send textarea').value"), 'draft B');
  assert.equal(await evaluate("localStorage.getItem('cm-draft:A')"), 'draft A');
  historyId = 'A';
  for (let i = 0; i < 60 && !(await evaluate("allConvs()[0].id==='A'")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await evaluate("document.querySelector('.send textarea').value"), 'draft A');
  const quick = await evaluate(`(async()=>{
    const old=bConv,i=document.querySelector('#deskAdd input'),form=document.querySelector('#deskAdd');
    try {
      bConv={started:true,ended:false,say:async()=>false}; i.value='keep task';
      await form.onsubmit({preventDefault(){}}); const refused=i.value;
      let done; bConv.say=()=>new Promise(r=>done=r);
      const sending=form.onsubmit({preventDefault(){}}); i.value='next task'; done(true); await sending;
      return [refused,i.value];
    } finally {bConv=old;}
  })()`);
  assert.deepEqual(quick, ['keep task', 'next task']);
  console.log('browser session drafts and quick form ok');

  // 额度's CPU and memory, this computer's under 推荐账号: Claude Code's part of each meter, then the rest in use
  await evaluate("document.querySelector('#act [data-side=usage]').click()");
  for (let i = 0; i < 100 && (await evaluate("document.querySelector('[data-machine=here] b')?.textContent")) !== '50%'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-machine=here] .meter.two > i')].map((i) => i.style.width)"), ['20%', '30%', '12.5%', '37.5%']);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-machine=here] .win')].map((r) => r.textContent)"), ['CPU50%Claude 20%', '内存50%3 个 · 2.0 GB']);
  await evaluate("document.querySelector('#act [data-side=chats]').click()");
  console.log('browser CPU and memory in 额度 ok');
  // a waiting one's marks (the list's dot, a tab's ×, 提示's !) keep their size: the question card's class is ask too
  assert.deepEqual(await evaluate("(() => { const d = document.createElement('div'); d.style.display = 'flex'; d.innerHTML = '<i class=\"nd ask\"></i><button class=\"x ask\"></button><i class=\"dot ask\"></i>'; document.body.append(d); const r = [...d.children].map((e) => [e.offsetWidth, getComputedStyle(e).paddingTop]); d.remove(); return [r[0][0], r[1][0], r[2][1]]; })()"), [8, 20, '0px']);
  console.log('browser waiting marks ok');

  // the 管家's 操作台: a running conversation that answered a turn you set going, not looked at, says 答完了 with a red
  // dot (counted apart from 空闲) till it's opened (its note read); answering the 管家's own turn, it stays 空闲. One of
  // yours answering while you look at another (in 管家 mode the list is out of sight) says so in a notice
  const desk = () => evaluate("[...document.querySelectorAll('#deskRun .counts span')].map(s=>s.textContent.trim()).join(' ') + ' | ' + [...document.querySelectorAll('#deskRun .item .pill')].map(p=>p.textContent).join(' ') + (document.querySelector('#deskRun .nd.red') ? ' •' : '')");
  await evaluate("state.notes=[{id:'A',kind:'done',at:1,by:'butler'}]; butler=true; drawDesk()");
  assert.equal(await desk(), '0等你 0在回复 0答完了 1空闲 | 空闲');
  await evaluate("state.notes=[{id:'A',kind:'ask',async:true,msg:'可以稍后回答',at:10,by:'you'}]; notesSeen=new Set(); newNotes()");
  assert.match(await evaluate("$('#toast').textContent"), /可以稍后回答/);
  await evaluate("state.notes=[{id:'A',kind:'done',failed:true,msg:'排队消息未发送',at:11,by:'you'}]; newNotes()");
  assert.match(await evaluate("$('#toast').textContent"), /排队消息未发送/);
  await evaluate("state.notes=[{id:'A',kind:'done',at:2,by:'you'}]; drawDesk(); notesSeen=new Set(); newNotes()");
  assert.equal(await desk(), '0等你 0在回复 1答完了 0空闲 | 答完了 •');
  assert.match(await evaluate("document.querySelector('#toast').textContent"), /^「Test conversation」答完了，在右边「对话」里点开看$/);
  await evaluate("readNote('A')");
  assert.equal(await desk(), '0等你 0在回复 0答完了 1空闲 | 空闲');
  await evaluate("butler=false; document.querySelector('#toast').style.display='none'");
  // a note that came while its conversation was already shown: read in the pane you're in, this window in front only
  await evaluate("state.notes=[{id:'A',kind:'done',at:5,by:'you'}]; document.hasFocus=()=>false; readShown({active:{id:'A'}})");
  assert.equal(await evaluate('state.notes.length'), 1);
  await evaluate("document.hasFocus=()=>true; readShown({active:{id:'B'}})");
  assert.equal(await evaluate('state.notes.length'), 1);
  await evaluate("readShown({active:{id:'A'}})");
  assert.equal(await evaluate('state.notes.length'), 0);
  await evaluate('delete document.hasFocus');
  // the 管家's own answer to you, its pane out of sight: a red dot on its icon and a notice; to a [系统通知], nothing
  const bdot = () => evaluate("[document.querySelector('#act .logo').classList.contains('new'), document.querySelector('#toast').style.display === 'block' ? document.querySelector('#toast').textContent : '']");
  await evaluate("state.butler='C:/b'; state.sessions.push({id:'M',title:'x',acct:0,cwd:'C:/b',at:1,pid:5}); state.notes=[{id:'M',kind:'done',at:3,by:'notice'}]; newNotes()");
  assert.deepEqual(await bdot(), [false, '']);
  await evaluate("state.notes=[{id:'M',kind:'done',at:4,by:'you'}]; newNotes()");
  assert.deepEqual(await bdot(), [true, '管家答完了，进入管家看']);
  await evaluate("readNote('M')");
  assert.equal((await bdot())[0], false);
  await evaluate("state.sessions.pop(); state.butler=null; document.querySelector('#toast').style.display='none'");
  // switched off in 设置: its spark gone, out of its mode, and not gone into again
  assert.deepEqual(await evaluate("(()=>{setButler(true);const r=[butler];state.butlerOn=false;butlerShown();r.push(butler,getComputedStyle(document.querySelector('#act .logo')).display);setButler(true);r.push(butler);state.butlerOn=true;butlerShown();return r})()"), [true, false, 'none', false]);
  console.log('browser 管家 desk 答完了 ok');

  // The settings dialog cycles focus, makes the background inert, and returns focus to its opener on Escape.
  await evaluate("document.querySelector('#gear').focus(); document.querySelector('#gear').click()");
  assert.equal(await evaluate("document.querySelector('#sheet').contains(document.activeElement)"), true);
  assert.equal(await evaluate("document.querySelector('#app').inert"), true);
  await evaluate("window.testControls=[...document.querySelectorAll('#sheetIn button, #sheetIn input, #sheetIn [tabindex]')].filter(x=>!x.disabled&&x.tabIndex>=0&&x.getClientRects().length);testControls.at(-1).focus()");
  await press('Tab'); assert.equal(await evaluate('document.activeElement===testControls[0]'), true);
  await press('Tab', true); assert.equal(await evaluate('document.activeElement===testControls.at(-1)'), true);
  await press('Escape'); assert.equal(await evaluate("document.activeElement.id"), 'gear');
  assert.equal(await evaluate("document.querySelector('#app').inert"), false);
  // A dialog with no controls still owns the focus and can be closed with Escape.
  await evaluate("document.querySelector('#sheetIn').innerHTML='<p>Message</p>';document.querySelector('#sheet').classList.add('on')");
  await press('Tab'); assert.equal(await evaluate('document.activeElement.id'), 'sheetIn'); await press('Escape');
  console.log('browser modal focus, Tab, Shift+Tab and Escape ok');

  // GPT 聊天: 新对话's GPT with only a key (no Codex account): neither account nor folder. Pro and the most effort
  // picked on the button by the box, a message sent with them, 正在思考 (and 停止) while OpenAI answers, then the answer
  // under OpenAI's mark with how long it took
  const until = async (expr) => { for (let i = 0; i < 100 && !(await evaluate(expr)); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(await evaluate(expr), expr); };
  await evaluate("document.querySelector('[data-new]').click()");
  // (first which of them, in the middle: Claude, and GPT by the key; Gemini with no account can't be picked)
  assert.deepEqual(await evaluate("[document.querySelector('#sheet').classList.contains('mid'), ...[...document.querySelectorAll('#sheetIn [data-k]')].map((b) => `${b.dataset.k}:${b.disabled}:${b.textContent}`)]"),
    [true, 'claude:false:Claude', 'gpt:false:GPT', 'gem:true:Gemini没有账号']);
  await evaluate("document.querySelector('[data-k=\"gpt\"]').click()");
  assert.deepEqual(await evaluate("[!!document.querySelector('#dirIn'), !!document.querySelector('[data-chat]'), document.querySelector('#sheet').classList.contains('mid')]"), [false, false, false]);
  await evaluate("document.querySelector('#start').click()");
  assert.equal(await evaluate("document.querySelector('.pane.on .bset').textContent"), '普通 · 中');
  await evaluate("document.querySelector('.pane.on .bset').click()");
  await evaluate("document.querySelector('.pane.on .bPop [data-om=\"pro\"]').click()");
  await evaluate("const r=document.querySelector('.pane.on .bPop input');r.value=4;r.dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelector('.pane.on .bset').textContent"), 'Pro · 最高');
  await evaluate("const t=document.querySelector('.pane.on .send textarea');t.value='Pro 你好';t.dispatchEvent(new Event('input'));document.querySelector('.pane.on .go').click()");
  await until("document.querySelector('.pane.on .live .busy')?.textContent.includes('正在思考（Pro · 最高）')");
  assert.deepEqual(oaiSent, { id: null, text: 'Pro 你好', paths: [], mode: 'pro', effort: 'max' });
  assert.deepEqual(await evaluate("[focusG.active.id, document.querySelector('.pane.on .go').dataset.m, document.querySelector('.pane.on .hm.user').textContent, localStorage.getItem('cm-oai')]"),
    ['oai-1', 'stop', 'Pro 你好', '{"mode":"pro","effort":"max"}']);
  oai = { ...oai, items: [...oai.items, { role: 'claude', text: '你好，我是 **Pro**', at: Date.now() }, { role: 'done', text: '65000' }], busy: false };
  await until("document.querySelector('.pane.on .hm.claude')?.textContent.includes('我是 Pro')");
  assert.deepEqual(await evaluate("[!!document.querySelector('.pane.on .who .gm'), document.querySelector('.pane.on .who .took').textContent, document.querySelector('.pane.on .live').innerHTML, document.querySelector('.pane.on .go').dataset.m]"),
    [true, '✓ 回复完成 · 用时 1 分 5 秒', '', 'send']);
  await evaluate('closeConv(focusG.active)');
  console.log('browser GPT chat ok');
  // a GPT 聊天 message on its way stays in the draft (a phone's page dropped meanwhile gets it back); gone once through
  let release; oaiHold = new Promise((ok) => (release = ok));
  await evaluate("window.oc = makeOai('oai-1', 'Pro 你好'); addConv(focusG, oc)");
  await until("!!document.querySelector('.pane.on.oai textarea') && document.querySelector('.pane.on.oai .go').dataset.m === 'send'");
  await evaluate("(() => { const t = document.querySelector('.pane.on.oai textarea'); t.value = '留着这句'; t.dispatchEvent(new Event('input')); document.querySelector('.pane.on.oai .go').click(); })()");
  await until("document.querySelector('.pane.on.oai textarea').value === ''");
  assert.equal(await evaluate("localStorage.getItem('cm-draft:oai-1')"), '留着这句');
  release(); oaiHold = null;
  await until("localStorage.getItem('cm-draft:oai-1') === null");
  await evaluate('closeConv(oc)');
  // while GPT answers it's asked every 2 s: unchanged since the version the page has, the service says only that, and
  // what's shown stays (正在思考 too); the answer in, a new version: drawn
  oai = { items: [{ role: 'user', text: '慢慢想', at: Date.now() }], busy: true, since: Date.now(), opts: { mode: 'pro', effort: 'max' }, v: 'v1' }; oaiSame = 0;
  await evaluate("window.oc = makeOai('oai-1', 'Pro 你好'); addConv(focusG, oc)");
  await until("document.querySelector('.pane.on.oai .live .busy')?.textContent.includes('正在思考')");
  for (let i = 0; i < 100 && oaiSame < 1; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(oaiSame >= 1, 'asked with its version');
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on.oai .hm.user')?.textContent, !!document.querySelector('.pane.on.oai .live .busy'), document.querySelector('.pane.on.oai .go').dataset.m]"), ['慢慢想', true, 'stop']);
  oai = { ...oai, items: [...oai.items, { role: 'claude', text: '想好了', at: Date.now() }], busy: false, v: 'v2' };
  await until("document.querySelector('.pane.on.oai .hm.claude')?.textContent.includes('想好了') && document.querySelector('.pane.on.oai .go').dataset.m === 'send'");
  await evaluate('closeConv(oc)'); oai = { items: [], busy: false };
  console.log('browser GPT chat unchanged ok');
  // API 额度: on an API account, 新对话 under Claude offers Claude Code or the Agent SDK; the SDK one's pane sends with the
  // model on its button, says it's starting, then asks: a permission (允许), AskUserQuestion's two questions (one a
  // multi-select: 提交 once both are picked), words typed answering one; its record as a Claude one's; 停止; why a turn failed
  // one whose gateway says its key isn't on API 额度's list (sdk false): Claude Code only
  Object.assign(state.usage.accounts[0], { api: true, sdk: false }); await evaluate('load()');
  await evaluate("document.querySelector('[data-new]').click()");
  await evaluate("document.querySelector('[data-k=\"claude\"]').click()");
  assert.equal(await evaluate("document.querySelectorAll('#sheetIn [data-sdk]').length"), 0);
  await evaluate("document.querySelector('#cancel').click()");
  delete state.usage.accounts[0].sdk;
  Object.assign(state.usage.accounts[0], { api: true, id: 'chosen' }); await evaluate('load()');
  openBodies.length = 0;
  await evaluate("document.querySelector('[data-new]').click()");
  await evaluate("document.querySelector('[data-k=\"claude\"]').click()");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#sheetIn [data-sdk]')].map((b) => b.textContent + (b.classList.contains('on') ? ' on' : ''))"), ['Claude Code on', 'API 额度：Agent SDK，按用量计费']);
  await evaluate("(() => { document.querySelector('[data-sdk=\"1\"]').click(); const d = document.querySelector('#dirIn'); d.value = 'C:/test'; d.dispatchEvent(new Event('input')); document.querySelector('#start').click(); })()");
  await until("!!document.querySelector('.pane.on.sdk')");
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .path').textContent, document.querySelector('.pane.on .bset').textContent, document.querySelector('.pane.on .hTop').textContent]"), ['API 额度 · test', 'Opus 5.5 · 很高', '还没有消息，在下面发一条开始']);
  await evaluate("document.querySelector('.pane.on .bset').click()");
  await evaluate("document.querySelector('.pane.on .bPop [data-sm=\"claude-sonnet-5-5\"]').click()");
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .bset').textContent, localStorage.getItem('cm-sdk-model'), document.querySelector('.bPop [data-sm=\"claude-haiku-5-5\"] small').textContent]"), ['Sonnet 5.5 · 很高', 'claude-sonnet-5-5', '$0.1 / $0.5']);
  // its 思考强度 under the models: the slider let go at 中
  await evaluate("(() => { const r = document.querySelector('.bPop input[type=range]'); r.value = 1; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()");
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .bset').textContent, localStorage.getItem('cm-sdk-effort'), document.querySelector('.bPop .h b').textContent]"), ['Sonnet 5.5 · 中', 'medium', '中']);
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value='整理一下';t.dispatchEvent(new Event('input'));document.querySelector('.pane.on .go').click(); })()");
  await until("document.querySelector('.pane.on .live .busy')?.textContent.startsWith('正在启动')");
  assert.deepEqual(sdkPosts.shift(), ['send', { id: null, acct: 1, accountId: 'chosen', dir: 'C:/test', text: '整理一下', paths: [], model: 'claude-sonnet-5-5', effort: 'medium' }]);
  assert.deepEqual(await evaluate("[focusG.active.id, document.querySelector('.pane.on .go').dataset.m, document.querySelector('.pane.on .live .hm.user').textContent]"), ['S1', 'stop', '整理一下']);
  historyId = 'S1'; histFeed = [{ role: 'user', text: '整理一下', at: Date.now() }];
  const fullCommand = 'echo <内容>\n'.repeat(300) + '最后一行';
  sdkState = { busy: true, since: Date.now(), ask: { n: 7, tool: 'Bash', what: fullCommand, why: '清理旧的构建' } };
  await until("document.querySelector('.pane.on .live pre.sdkWhat')?.textContent.endsWith('最后一行')");
  assert.equal(await evaluate("document.querySelector('.pane.on .live pre.sdkWhat').textContent"), fullCommand);
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .live .ask .head').textContent, document.querySelector('.pane.on .live .ask .q').textContent, [...document.querySelectorAll('.pane.on .live .ask .pick')].map((b) => b.textContent), !!document.querySelector('.pane.on .live .hm.user'), document.querySelector('.pane.on .hNew .hm.user').textContent]"),
    ['要用 Bash', '清理旧的构建', ['1允许', '2不允许'], false, '整理一下']);
  await evaluate("document.querySelector('.pane.on .live .pick[data-sa=\"1\"]').click()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sdkPosts.shift(), ['answer', { id: 'S1', n: 7, allow: true }]); // (n: the question shown)
  sdkState = { busy: true, since: Date.now(), ask: { n: 8, tool: 'AskUserQuestion', questions: [{ question: '用哪个库？', header: '库', multi: false, options: [{ label: 'React', desc: '组件' }, { label: 'Vue', desc: '' }] },
    { question: '要哪些页？', header: '页面', multi: true, options: [{ label: '首页', desc: '' }, { label: '设置', desc: '' }] }] } };
  await until("document.querySelectorAll('.pane.on .live .ask .q').length === 2");
  assert.equal(await evaluate("document.querySelector('.pane.on .live [data-sgo]').disabled"), true);
  await evaluate("document.querySelector('.pane.on .live [data-sq=\"0\"][data-sn=\"1\"]').click()");
  await evaluate("document.querySelector('.pane.on .live [data-sq=\"1\"][data-sn=\"0\"]').click()");
  await evaluate("document.querySelector('.pane.on .live [data-sq=\"1\"][data-sn=\"1\"]').click()");
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .live [data-sq=\"0\"][data-sn=\"1\"]').classList.contains('on'), document.querySelectorAll('.pane.on .live .box.on').length, document.querySelector('.pane.on .live [data-sgo]').disabled]"), [true, 2, false]);
  await evaluate("document.querySelector('.pane.on .live [data-sgo]').click()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sdkPosts.shift(), ['answer', { id: 'S1', n: 8, allow: true, answers: { '用哪个库？': 'Vue', '要哪些页？': ['首页', '设置'] } }]);
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value='都不要，纯 HTML';t.dispatchEvent(new Event('input'));document.querySelector('.pane.on .go').click(); })()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sdkPosts.shift(), ['answer', { id: 'S1', n: 8, allow: false, text: '都不要，纯 HTML' }]);
  rejectAnswer = true;
  await until("document.querySelector('.pane.on .send textarea').value === ''");
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value='保留这段回答';t.dispatchEvent(new Event('input'));document.querySelector('.pane.on .go').click(); })()");
  await until("document.querySelector('#toast').textContent.includes('它问的已经变了')");
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .send textarea').value, localStorage.getItem('cm-draft:S1')]"), ['保留这段回答', '保留这段回答']);
  assert.equal(sdkPosts.shift()[1].text, '保留这段回答'); rejectAnswer = false;
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value='';t.dispatchEvent(new Event('input')); })()");
  sdkState = { busy: true, since: Date.now() - 5000 };
  await until("document.querySelector('.pane.on .live .busy')?.textContent.startsWith('Claude 正在回复 · ')");
  // Wait for the stop response too. The next send stays locked until the browser receives it.
  await evaluate("document.querySelector('.pane.on .go:enabled').onclick()");
  assert.deepEqual(sdkPosts.shift(), ['stop', { id: 'S1' }]);
  // 插入: written while it answers, 发送 sends it into that answer (not refused); 排队中 till Claude takes it in (its
  // record's queue, or one waiting at the service); Esc stops it, and what it hadn't taken in comes back to the box
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');focusG.active.attach([new File(['abc'], 'notes.txt', {type:'text/plain'})]);t.value='再加一句';t.dispatchEvent(new Event('input')); })()");
  assert.equal(await evaluate("document.querySelector('.pane.on .go').dataset.m"), 'send');
  await evaluate("document.querySelector('.pane.on .go').click()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  const [ins, insB] = sdkPosts.shift();
  assert.deepEqual(insB.paths, ['C:/uploads/notes.txt']);
  assert.deepEqual([ins, insB.id, insB.text], ['send', 'S1', '再加一句']);
  sdkState = { busy: true, since: Date.now(), later: ['晚到的一句'] }; histQueue = [{ text: '再加一句\n附件：C:/uploads/notes.txt', at: Date.now() }];
  await until("[...document.querySelectorAll('.pane.on .live .hm.user.pending')].map((e) => e.textContent).join('|').includes('排队中晚到的一句') && document.querySelectorAll('.pane.on .live .hm.user.pending').length >= 2");
  assert.deepEqual(await evaluate("[document.querySelector('.pane.on .send textarea').value, document.querySelector('#toast').textContent.includes('还在回答')]"), ['', false]);
  await evaluate("document.querySelector('.pane.on .send textarea').focus()"); await press('Escape');
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sdkPosts.shift(), ['stop', { id: 'S1' }]);
  await until("document.querySelector('.pane.on .send textarea').value === '再加一句\\n附件：C:/uploads/notes.txt\\n晚到的一句'");
  sdkState = { busy: true, since: Date.now() }; histQueue = null;
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value='';t.dispatchEvent(new Event('input')); })()");
  // a picture sent into its answer: 排队中 till the record has that message (one with a picture isn't in the record's
  // queue); then the record's picture shown as one, the words under it
  await evaluate("(() => { focusG.active.attach([new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' })]); window.sentPreview=document.querySelector('.pane.on .att img').src; const t = document.querySelector('.pane.on .send textarea'); t.value = '看图'; t.dispatchEvent(new Event('input')); document.querySelector('.pane.on .go').click(); })()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  const [, picB] = sdkPosts.shift();
  await until("fetch(sentPreview).then(() => false, () => true)");
  assert.deepEqual([picB.text, picB.paths.length], ['看图', 1]);
  sdkState = { busy: true, since: Date.now() };
  await new Promise((r) => setTimeout(r, 1500)); // a record read or two meanwhile: still waiting
  assert.equal(await evaluate("(() => { const b = document.querySelector('.pane.on .live .hm.user.pending'); return !!b && b.textContent.startsWith('排队中看图'); })()"), true);
  histFeed = [...histFeed, { role: 'img', text: '700.0', at: Date.now() }, { role: 'user', text: '看图', at: Date.now() }];
  await until("!document.querySelector('.pane.on .live .hm.user') && document.querySelector('.pane.on .hNew a.hm.img img')?.getAttribute('src') === '/api/image?key=&id=S1&ref=700.0'");
  histFeed = [...histFeed, { role: 'claude', text: '整理好了', at: Date.now() }];
  sdkState = { busy: false, err: 'API Error: 403 这把 key（join-x）没开 API 额度' };
  await until("document.querySelector('.pane.on .hNew .hm.claude')?.textContent.includes('整理好了') && document.querySelector('.pane.on .live').textContent.includes('没答完：API Error: 403')");
  assert.equal(await evaluate("document.querySelector('.pane.on .go').dataset.m"), 'send');
  // stopped while still starting (the SDK being installed, claude not up yet): the message it never had back in the box
  await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value='再试一次';t.dispatchEvent(new Event('input'));document.querySelector('.pane.on .go').click(); })()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sdkPosts.shift()[1].text, '再试一次');
  await until("document.querySelector('.pane.on .live .busy')?.textContent.startsWith('正在启动') && document.querySelector('.pane.on .send textarea').value === ''");
  await evaluate("document.querySelector('.pane.on .send textarea').focus()"); await press('Escape');
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sdkPosts.shift(), ['stop', { id: 'S1' }]);
  sdkState = { busy: false };
  await until("document.querySelector('.pane.on .send textarea').value === '再试一次' && !document.querySelector('.pane.on .live .hm.user')");
  // Three sends before the SDK is ready. Only stop's drained messages should be restored.
  const drafts = [];
  for (const word of ['first', 'again', 'again']) {
    await evaluate("(() => { const t=document.querySelector('.pane.on .send textarea');t.value=" + JSON.stringify(word) + ";t.dispatchEvent(new Event('input')); })()");
    if (drafts.length === 1) await evaluate("focusG.active.attach([new File(['abc'], 'one.txt'), new File(['abc'], 'two.txt')])");
    await evaluate("document.querySelector('.pane.on .go').click()");
    await until("document.querySelector('.pane.on .go').dataset.m === 'stop' && document.querySelector('.pane.on .send textarea').value === ''");
    const [op, { text, paths }] = sdkPosts.shift();
    assert.equal(op, 'send');
    drafts.push({ text, paths });
  }
  assert.deepEqual(drafts[1].paths, ['C:/uploads/one.txt', 'C:/uploads/two.txt']);
  stopResult = { unsent: drafts };
  await evaluate("document.querySelector('.pane.on .go').click()");
  await until("document.querySelector('.pane.on .send textarea').value === 'first\\nagain\\nagain' && document.querySelectorAll('.pane.on .send .att').length === 2");
  assert.equal(sdkPosts.shift()[0], 'stop');
  await evaluate("document.querySelector('.pane.on .go').click()");
  await until("document.querySelector('.pane.on .go').dataset.m === 'stop'");
  assert.deepEqual(sdkPosts.shift()[1].paths, drafts[1].paths);
  stopResult = { unsent: [] };
  await evaluate("document.querySelector('.pane.on .go').click()");
  for (let i = 0; i < 100 && !sdkPosts.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(sdkPosts.shift()[0], 'stop');
  assert.equal(await evaluate("document.querySelector('.pane.on .send textarea').value"), '');
  stopResult = undefined;
  await evaluate('closeConv(focusG.active)'); histFeed = null; historyId = 'A'; sdkState = { busy: false }; delete state.usage.accounts[0].api;
  console.log('browser API 额度 ok');
  // a folder's ＋ and a conversation's ⋯ 新对话 on an API account: Claude, then Claude Code or API 额度 (a second sheet);
  // one whose gateway says no (sdk false): Claude Code at once
  state.usage.accounts[0].api = true; await evaluate('load()');
  openBodies.length = 0;
  assert.equal(await evaluate(`(async () => {
    const out = [], wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const how = () => [...document.querySelectorAll('#sheetIn [data-s]')].map((b) => b.dataset.s + (b.textContent.includes('API 额度') ? 'api' : b.textContent.includes('Claude Code') ? 'cc' : '?')).join('/');
    const plus = () => { menuAt = 0; listMode = 'dirs'; renderChats(); document.querySelector('#view [data-newin="C:/test"]').click(); document.querySelector('#sheet.on #sheetIn [data-k="claude"]')?.click(); };
    plus(); out.push(document.querySelector('#sheetIn .stitle').textContent, how());
    document.querySelector('#sheetIn [data-s="1"]').click(); await wait(50);
    out.push([focusG.active.sdk === true, document.querySelector('.pane.on .path').textContent, document.querySelector('#sheet').classList.contains('on')].join());
    closeConv(focusG.active);
    const c = makeConv({ id: 'A' }, 'A'); addConv(focusG, c); c.fresh('claude'); out.push(how());
    state.usage.accounts[0].id = 'replacement'; // another account now occupies that slot while the mode picker is open
    document.querySelector('#sheetIn [data-s=""]').click(); await wait(50); out.push(String(focusG.active !== c && !focusG.active.sdk));
    closeConv(focusG.active); closeConv(c);
    state.usage.accounts[0].sdk = false; plus(); await wait(50); out.push(String(document.querySelector('#sheet').classList.contains('on') || !!focusG.active.sdk));
    closeConv(focusG.active); delete state.usage.accounts[0].sdk;
    return out.join(' | '); })()`), '在「test」开新对话 | cc/1api | true,API 额度 · test,false | cc/1api | true | false');
  assert.equal(openBodies.find((b) => b.dir === 'C:/test' && !b.id)?.accountId, 'chosen');
  delete state.usage.accounts[0].id;
  delete state.usage.accounts[0].api; await evaluate('load()'); openBodies.length = 0;
  console.log('browser API 额度 entries ok');
  // a table's cell with math in it: the formula, not its stand-in
  assert.equal(await evaluate("(() => { const h = md('| 算法 | 复杂度 |\\n|---|---|\\n| 快排 | $O(n \\\\log n)$ |'); return [h.includes('|0|'), /<td>[^|]*katex/.test(h)].join(); })()"), 'false,true');
  // a path in a reply with an address or a formula in it stays one 预览 link, its attributes whole: nothing in it becomes
  // the link's own (an onmouseover= after an address once did, run on hovering it)
  const evil = 'D:/a/http://x/onmouseover=document.title=1//';
  assert.deepEqual(await evaluate(`(() => ${JSON.stringify([`看 \`${evil}\``, `[报告](file:///${evil})`, '[式子](D:/a/$x$/b.md)'])}.map((t) => {
    const d = document.createElement('div'); d.innerHTML = md(t);
    return [[...d.querySelectorAll('*')].some((e) => [...e.attributes].some((a) => /^on/i.test(a.name))), d.querySelector('a.peek')?.dataset.peek ?? null];
  }))()`), [[false, evil], [false, evil], [false, null]]);
  // a reply's code block in its language's colors, by the fence's word (py, m: MATLAB; none or an unknown one: as it is), its
  // words as they are for 复制; one still coming in colored too. As VS Code: if/import apart, a call (print() and a bare name
  // marked (&lt; left be), in MATLAB a name( a variable
  assert.equal(await evaluate("(() => { const k = (s) => { const d = document.createElement('div'); d.innerHTML = md(s); return [...d.querySelectorAll('pre')].map((p) => p.textContent + ':' + [...new Set([...p.querySelectorAll('span')].map((x) => x.className))].join('+')).join(' / ') + (d.querySelector('b') ? ' b' : ''); }; return [k('```python\\nimport os\\n```'), k('```\\nimport os\\n```'), k('a\\n```m\\nx = 1; % c\\n```\\n**b**'), k('```js\\nlet a'), k('```constructor\\nx\\n```'), k('```py\\nif a < b: print(f(x))\\n```'), k('```m\\ny(i) = 1;\\n```')].join(' | '); })()"),
    'import os:hljs-keyword flow+hl-var | import os: | x = 1; % c:hl-var+hljs-number+hljs-comment b | let a:hljs-keyword+hl-var | x:'
    + ' | if a < b: print(f(x)):hljs-keyword flow+hl-var+hljs-built_in hl-call+hl-call | y(i) = 1;:hl-var+hljs-built_in+hljs-number');
  // an API account (本地代理, no quota to read): its ring full and saying so, 按用量计费 where an account's hours would be (not
  // 已用满), and a conversation on it not offered another account
  assert.equal(await evaluate(`(async () => {
    const keep = JSON.stringify(state.usage), u = state.usage;
    u.accounts = [{ label: 'a@x', windows: [], runway: 0.5 }, { label: '本地代理', api: true, err: null, runway: null, windows: [] }, { label: 'b@x', windows: [], runway: 3 }]; u.rec = 2; u.open = true;
    const r = ac(2), out = [r.includes('--p:100') && !r.includes(' nq'), /本地代理：API，按用量计费/.test(r), acctOpts().map((o) => o.sub).join(','), await pickAcct({ acct: 1 })];
    state.usage = JSON.parse(keep); return out.join(' | '); })()`), 'true | true | 可用 0.5h,按用量计费,可用 3h | 2');
  console.log('browser GPT draft kept while sending, math in a table ok');
  // 设置 as your avatar: your name's first character (none: the gear); the name in 设置
  state.user = '刘洋'; await evaluate('load()');
  assert.deepEqual(await evaluate("[document.querySelector('#gear .av')?.textContent, document.querySelector('#gear').title]"), ['刘', '刘洋 · 设置']);
  await evaluate(`(() => {
    const real = window.fetch;
    window.fetch = (u, o) => u === '/api/join' ? Promise.resolve(Response.json({ err: 'join.json 格式不正确' }, { status: 500 })) : real(u, o);
    try { document.querySelector('#gear').click(); } finally { window.fetch = real; }
  })()`);
  await until("document.querySelector('#toast').textContent.includes('join.json')");
  assert.equal(await evaluate("document.querySelector('#meIn').value"), '刘洋');
  await evaluate('sheetOff()'); delete state.user; await evaluate('load()');
  assert.equal(await evaluate("!!document.querySelector('#gear svg') && !document.querySelector('#gear .av')"), true);
  console.log('browser avatar ok');

  // Tool version checks are independent of the app's update/restart action.
  state.cliUpdates = { at: Date.now(), checking: false, items: [
    { id: 'codex', version: '0.177.4', latest: '0.180.0', status: 'available' },
    { id: 'agy', version: '1.6.4', latest: '1.6.4', status: 'current' },
    { id: 'claude', version: '2.1.354', latest: '2.1.358', status: 'available', channel: 'latest' },
  ] };
  await evaluate("load()");
  assert.deepEqual(await evaluate("[$('#sUpd').hidden, $('#sCli').textContent, $('#gear').classList.contains('hasUpdates')]"), [true, '2 个工具可更新', true]);
  await evaluate("$('#sCli').click()");
  await until("$('#cliList')?.children.length === 3");
  assert.equal(cliChecks, 0);
  const cliNote = "[$('#sCli').hidden, $('#sCli').textContent, $('#gear').classList.contains('hasUpdates')]";
  await until("$('#sCli').hidden"); // seen: no longer pointed out, still listed
  assert.deepEqual(await evaluate(cliNote), [true, '', false]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#cliList .m')].map(x=>x.textContent)"), ['0.177.4 → 0.180.0', '1.6.4 · 已是最新', '2.1.354 → 2.1.358']);
  assert.equal(await evaluate("!!$('[data-cli=agy] button')"), false);
  await evaluate("$('[data-cli-copy=codex]').click()");
  await until("window.copied === 'codex update'");
  await evaluate(`(async () => {
    const write = navigator.clipboard.writeText, ask = window.prompt;
    navigator.clipboard.writeText = () => Promise.reject();
    window.prompt = (msg, command) => { window.copyFallback = command; };
    try { $('[data-cli-copy=claude]').click(); await Promise.resolve(); }
    finally { navigator.clipboard.writeText = write; window.prompt = ask; }
  })()`);
  assert.equal(await evaluate('window.copyFallback'), 'claude update');
  assert.equal(restarts, 0);
  await call('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await evaluate("$('#cliTools').scrollIntoView({block:'center'})");
  assert.equal(await evaluate("$('#sheetIn').scrollWidth <= $('#sheetIn').clientWidth && [...$('#cliList').children].every(r=>r.scrollWidth<=r.clientWidth)"), true);
  state.cliUpdates.items = [{ id: 'codex', status: 'missing' }, { id: 'agy', version: '1.6.4', status: 'offline' },
    { id: 'claude', version: '2.1.354', latest: '2.1.352', status: 'ahead', channel: 'stable' }];
  assert.equal(await evaluate("$('#meIn').value='保留';$('[data-cli-check]').click();$('[data-cli-check]').click();$('[data-cli-check]').disabled"), true);
  await until("!$('[data-cli-check]').disabled && $('#cliList').textContent.includes('检查失败')");
  assert.equal(cliChecks, 1);
  assert.deepEqual(await evaluate("[$('#sCli').hidden, $('#gear').classList.contains('hasUpdates'), $('#cliList').textContent.includes('未检测到'), $('#cliList').textContent.includes('稳定版'), !!$('#cliList button'), $('#meIn').value]"),
    [true, false, true, true, false, '保留']);
  await evaluate("sheetOff()");
  state.cliUpdates = { items: [], at: 0, checking: false };
  await evaluate("load()"); await evaluate("$('#gear').click()");
  state.cliUpdates = { items: [{ id: 'agy', version: '1.6.4', latest: '1.7.0', status: 'available' }], at: Date.now(), checking: false };
  await until("!!$('[data-cli-copy=agy]')");
  assert.equal(cliChecks, 2);
  await evaluate("$('[data-cli-copy=agy]').click()");
  await until("window.copied === 'agy update'");
  // Seen only once it's on the screen, then until a newer version, on every page of this browser.
  await evaluate("$('#sheetIn').scrollTop = 0; sheetOff()"); // (reopened, it's where it was scrolled to)
  state.cliUpdates.items = [{ id: 'agy', version: '1.6.4', latest: '1.8.0', status: 'available' }, { id: 'codex', version: '0.177.4', latest: '0.180.0', status: 'available' }];
  await evaluate('load()');
  assert.deepEqual(await evaluate(cliNote), [false, '1 个工具可更新', true]); // (codex 0.180.0 was seen above)
  await evaluate("$('#gear').click()"); await evaluate('load()');
  assert.equal(await evaluate("$('#cliList').getBoundingClientRect().top >= $('#sheetIn').getBoundingClientRect().bottom"), true);
  assert.deepEqual(await evaluate(cliNote), [false, '1 个工具可更新', true]); // open, its list still below the edge
  await evaluate("$('#cliTools').scrollIntoView({block:'center'})");
  await until("$('#sCli').hidden && !$('#gear').classList.contains('hasUpdates')");
  assert.equal(await evaluate("$('#cliList').querySelectorAll('button').length"), 2);
  await evaluate("sheetOff(); cliSeen = {}; load()"); // as a page just opened: kept in the browser
  assert.deepEqual(await evaluate(cliNote), [true, '', false]);
  state.cliUpdates.items[0].latest = '1.8.1';
  await evaluate('load()');
  assert.deepEqual(await evaluate(cliNote), [false, '1 个工具可更新', true]);
  delete state.cliUpdates; await evaluate('load()');
  console.log('browser CLI versions, refresh, update indicator and 320px settings ok');

  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evaluate("sideOn=false;drawSide();localStorage.setItem('cm-look','light');look()");
  await new Promise((r) => setTimeout(r, 150));
  // small to the eye (drawn 44 px, they hung off code blocks and stood tall over the conversation), a finger's size to the
  // touch: a point just past the edge still lands on the button (brought into view first: where the history is scrolled
  // to isn't what's checked, and the first message's button was sometimes above it)
  for (const [selector, past] of [['.hm.claude > .cpy', 7], ['.pane.on .seg button', 4]]) {
    const r = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.height,document.elementFromPoint(r.left+r.width/2,r.top-${past})===e]})()`);
    assert.ok(r[0] <= 36 && r[1], selector + ': ' + r);
  }
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  // Optionally keep a screenshot outside the repository for visual review.
  if (process.env.CM_TEST_SCREENSHOT) fs.writeFileSync(process.env.CM_TEST_SCREENSHOT, Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  // 用量 on the PC's day (its today the last one), not this computer's
  await evaluate("document.querySelector('#act [data-side=tokens]').click()");
  const tile = "[...document.querySelectorAll('.tile')].find((e) => e.querySelector('.k').textContent === '今天')?.querySelector('.v').textContent";
  for (let i = 0; i < 100 && !(await evaluate(tile)); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([await evaluate(tile), await evaluate("document.querySelector('.ticks span').textContent")], ['7', '12/20']);
  // each account in its own color, today's too (a whole bar in the accent hid whose it was), the same as its ring below
  assert.deepEqual(await evaluate("(() => { const i = document.querySelector('.bars > div:last-child i'); return [i.style.background, i.title, document.querySelector('.cardHead .ac').style.getPropertyValue('--c')]; })()"),
    ['var(--s1)', '1/2 账号 1 7 · $0', 'var(--s1)']);
  assert.equal(await evaluate("document.querySelector('.bars > div:last-child').title"), '1/2 7 · $0'); // the day's own, on hovering it
  assert.deepEqual(errors, []);
  console.log('browser mobile targets, light theme, page width and 用量 on the PC\'s day ok');
  // 新对话 on the Mac mini: its own folder there (no folder here) unless one is picked; back to an account here, a folder here
  // (and a second Mac, a MacBook's account: offered beside it, its own folder there)
  assert.equal(await evaluate(`(() => { state.macs = [{ id: 'mac', label: 'Mac mini', dir: '~/Desktop/mine', host: 'mini' },
      { id: 'la-a1', label: 'Mac a1', dir: '~/work', host: 'mymac', icon: 'rainbow' }]; state.usage.projects = ['F:/proj'];
    const on = () => document.querySelector('#sheetIn [data-d].on')?.dataset.d ?? 'none', text = () => document.querySelector('#sheetIn').textContent;
    newSheet('claude'); const a = on(); document.querySelector('#sheetIn [data-a="mac"]').click(); const b = on();
    const said = text().includes('直接在 Mac mini 上的 ~/Desktop/mine 里运行');
    document.querySelector('#sheetIn [data-a="la-a1"]').click(); const la = on() + '/' + text().includes('直接在 Mac a1 上的 ~/work 里运行');
    document.querySelector('#sheetIn [data-a="1"]').click(); const c = on(); sheetOff(); state.usage.projects = [];
    return [a, b, said, la, c].join(' | '); })()`), 'F:/proj |  | true | /true | F:/proj');
  console.log('browser 新对话 Mac mini in mine, and a second Mac ok');
  // 新对话's 浏览: a window (wider than a sheet). A folder typed that isn't there: it opens on 此电脑 (the places: home,
  // 桌面, the drives), nothing to 选择 yet; a click goes into a folder (its folders, then its files dimmed, not
  // clickable); one empty said so; ↑ back up; a path typed with Enter: gone to, one not there said so; 选择: back to
  // 新对话 with it; 浏览 again opens there; 取消 and Esc: back, the folder as it was (here with / for \, the page doesn't mind)
  {
    const names = () => evaluate("[...document.querySelectorAll('.pkList .pkRow')].map((b) => (b.tagName === 'BUTTON' ? '' : '-') + b.textContent).join(' | ')");
    const pkPath = () => evaluate("document.querySelector('#pkPath').value");
    const into = (p) => evaluate(`document.querySelector('.pkList [data-in="${p}"]').click()`);
    await evaluate("{ newSheet('claude'); const i = document.querySelector('#dirIn'); i.value = 'Z:/nope'; i.dispatchEvent(new Event('input')); document.querySelector('#browse').click() }");
    await until("!!document.querySelector('.pkList')");
    assert.deepEqual([await names(), await pkPath(), await evaluate("document.querySelector('#pkOk').disabled"), await evaluate("document.querySelector('#sheet').classList.contains('wide')")],
      ['ly | 桌面 | D:', '', true, true]);
    assert.equal(await evaluate("[...document.querySelectorAll('.pkSide .pkRow')].map((b) => b.textContent).join(' | ')"), 'ly | 桌面 | D:');
    await into('D:/'); await until("document.querySelector('#pkPath').value === 'D:/'");
    assert.deepEqual([await names(), await evaluate("document.querySelector('.pkSide .pkRow.on')?.textContent")], ['work | .cache | -a.civa', 'D:']);
    await into('D:/work'); await until("document.querySelector('#pkPath').value === 'D:/work'");
    assert.equal(await evaluate("document.querySelector('.pkList').textContent.trim()"), '这里是空的');
    await evaluate("document.querySelector('[data-pkup]').click()"); await until("document.querySelector('#pkPath').value === 'D:/'");
    await evaluate("{ const p = document.querySelector('#pkPath'); p.value = 'D:/work'; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }");
    await until("document.querySelector('.pkList').textContent.trim() === '这里是空的'"); // its listing in (the box says D:/work at once: typed)
    await evaluate("{ const p = document.querySelector('#pkPath'); p.value = 'Z:/nope'; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }");
    await until("[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('打不开'))");
    assert.equal(await evaluate("document.querySelector('.pkSide .pkRow.on') ? 'on' : 'none'"), 'none'); // still in D:/work
    await evaluate("document.querySelector('#pkOk').click()");
    assert.deepEqual([await evaluate("document.querySelector('#dirIn').value"), await evaluate("!!document.querySelector('.pkList')"), await evaluate("document.querySelector('#sheet').classList.contains('wide')")], ['D:/work', false, false]);
    await evaluate("document.querySelector('#browse').click()"); await until("document.querySelector('#pkPath')?.value === 'D:/work'");
    await evaluate("document.querySelector('[data-pkup]').click()"); await until("document.querySelector('#pkPath').value === 'D:/'");
    await evaluate("document.querySelector('#pkNo').click()");
    assert.equal(await evaluate("document.querySelector('#dirIn').value"), 'D:/work');
    await evaluate("document.querySelector('#browse').click()"); await until("!!document.querySelector('.pkList')");
    await evaluate("document.querySelector('[data-pkx]').focus(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.deepEqual([await evaluate("document.querySelector('#sheet').classList.contains('on')"), await evaluate("document.querySelector('#dirIn')?.value")], [true, 'D:/work']);
    await evaluate('sheetOff()');
    console.log('browser 新对话 folder window ok');
  }
  // 用量: each Mac's records (listed last) under its name and its mark (Apple's; the old rainbow one for the MacBook), not
  // as one more 账号 n; a Gemini account's and a GPT one's under theirs (A1, G1)
  // (the Macs set again here: the page's own load every 5 s puts back the service's, which has none of them)
  assert.equal(await evaluate(`(() => {
    state.macs = [{ id: 'mac', label: 'Mac mini', dir: '~/Desktop/mine', host: 'mini' }, { id: 'la-a1', label: 'Mac a1', dir: '~/work', host: 'mymac', icon: 'rainbow' }];
    tokens = { accounts: [{ label: 'a@x', total: 1, usd: 0 }, { label: 'Mac mini', total: 1, usd: 0, mac: 'mac' }, { label: 'Mac a1', total: 1, usd: 0, mac: 'la-a1' }, { label: 'g@x', total: 1, usd: 0, gem: 1 }, { label: 'o@x', total: 1, usd: 0, gpt: 1 }], days: [], total: 5, usd: 0, today: '2000-01-02' }; renderTokens();
    const h = [...document.querySelectorAll('#view .cardHead')];
    return h.map((x) => x.querySelector('b').textContent + (x.querySelector('.mk svg linearGradient stop[stop-color="#61BB46"]') ? '+rainbow' : x.querySelector('.mk svg') ? '+apple' : /^[AG]1$/.test(x.querySelector('.ac')?.textContent) ? '+' + x.querySelector('.ac').textContent : '')).join(' | '); })()`),
    '账号 1 | Mac mini+apple | Mac a1+rainbow | Gemini A1+A1 | GPT G1+G1');
  console.log('browser 用量 Mac mini, a MacBook and a Gemini account ok');
  // 换账号继续 on a Mac's: off in the list's menu, saying whose account it runs on; asked for anyway, a note, no card
  assert.equal(await evaluate(`(() => { const id = '0f1e2d3c-4b5a-4968-8776-000000000001';
    state.sessions.push({ id, title: 'on Mac', cwd: '/Users/me/work', acct: -1, mac: 'la-a1', at: Date.now(), pid: null });
    rowMenu(id, 10, 10); const b = [...document.querySelectorAll('[data-m="swap"]')].pop(), said = [b.disabled, b.textContent].join(' / ');
    $('#cmenu').hidden = true; sheetOff(); swapFrom(state.sessions.at(-1)); const sheet = document.querySelector('#sheet').classList.contains('on');
    state.sessions.pop(); return said + ' / ' + sheet; })()`), 'true / 换账号继续…用的是 Mac a1 的账号，换不了 / false');
  console.log('browser 换账号 off for a Mac one ok');
  // a conversation's ⋯: 新对话 opens another tab beside it, in its folder on its account (a Mac's: on that Mac, its folder
  // here); its 换账号继续 off on a Mac; no 新对话 in the 管家's folder (the newest there is the 管家)
  assert.equal(await evaluate(`(async () => {
    const g = focusG, last = () => [...document.querySelectorAll('[data-m]')], pick = (k) => last().filter((b) => b.dataset.m === k).pop(), out = [];
    const tab = (body, title) => { const c = makeConv(body, title); addConv(g, c); return c; };
    const menu = (c) => { c.el.querySelector('[data-act="more"]').click(); return ['fresh', 'swap', 'end'].map((k) => pick(k).disabled ? 'off' : 'on').join(','); };
    const a = tab({ id: 'A' }, 'Test conversation'); await new Promise((ok) => setTimeout(ok, 300));
    out.push(menu(a)); pick('fresh').click(); const n = g.active; out.push([n !== a, n.dir(), n.acct, n.mac, n.title].join(','));
    state.sessions.push({ id: 'M', title: 'on Mac', cwd: 'F:/proj', macCwd: '/Users/me/work/proj', acct: -1, mac: 'la-a1', at: Date.now(), pid: null });
    const m = tab({ id: 'M' }, 'on Mac'); out.push(menu(m), pick('swap').textContent); pick('fresh').click(); const mn = g.active; out.push([mn.mac, mn.dir()].join(','));
    state.butler = 'C:/test'; out.push(menu(a)); delete state.butler; sheetOff(); $('#cmenu').hidden = true;
    // one looked at in 管家 mode (in no group of tabs): none; a Mac's in no folder here: in the Mac's own, said so
    const p = makeConv({ id: 'A' }, 'peeked'); paneMenu(p, p.el.querySelector('[data-act="more"]')); out.push(pick('fresh').textContent); p.close();
    state.sessions.at(-1).cwd = '/Users/me/work'; out.push(menu(m).split(',')[0] + pick('fresh').textContent); sheetOff(); $('#cmenu').hidden = true;
    for (const c of [a, n, m, mn]) closeConv(c); state.sessions.pop();
    return out.join(' | '); })()`),
    'on,on,on | true,C:/test,1,,test | on,off,off | 换账号继续…用的是 Mac a1 的账号，换不了 | la-a1,F:/proj | off,on,on'
    + ' | 新对话在管家里看的对话：回到对话列表再开 | on新对话在 Mac a1 的工作文件夹里');
  console.log('browser a conversation\'s ⋯ (新对话, 换账号, 结束) ok');
  // 项目: the grid lists yours (a conversation from any folder; one no longer listed skipped); its ＋ offers those not in it
  // and adds the one picked; a row's menu there takes one out; ⋯'s 新对话 from one in a 项目 joins it
  assert.equal(await evaluate(`(async () => {
    const out = [], wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), pick = (k) => [...document.querySelectorAll('[data-m]')].filter((b) => b.dataset.m === k).pop();
    await projPost({ op: 'new', name: '论文' }); await projPost({ op: 'add', id: 1, conv: ['A', 'gone-1'] }); await load();
    menuAt = 0; side = 'chats'; listMode = 'dirs'; renderChats(); document.querySelector('#sideActs [data-proj]').click();
    out.push([listMode, document.querySelector('#sideActs [data-proj]').classList.contains('on'), !!document.querySelector('#view [data-newp]'), $('#sideTitle').textContent,
      document.querySelector('#view [data-sec="p:1"]').classList.contains('proj'), [...document.querySelectorAll('#view [data-sec="p:1"] [data-open]')].map((r) => r.dataset.open).join()].join(','));
    state.sessions.push({ id: 'C', title: 'other folder', cwd: 'F:/other', acct: 0, at: Date.now(), pid: null });
    findSheet(projOf(1)); out.push([...document.querySelectorAll('#findList [data-open]')].map((r) => r.dataset.open).join());
    document.querySelector('#findList [data-open="C"]').click(); await wait(400); sheetOff(); out.push(projOf(1).ids.join());
    menuAt = 0; rowMenu('A', 10, 10, '1'); pick('out').click(); await wait(400); out.push(projOf(1).ids.join()); $('#cmenu').hidden = true; sheetOff();
    const c = makeConv({ id: 'C' }, 'other folder'); addConv(focusG, c); c.fresh('claude'); const n = focusG.active; out.push(n.joins.join());
    closeConv(n); closeConv(c); await projPost({ op: 'drop', id: 1 }); listMode = 'dirs'; await load(); out.push($('#sideTitle').textContent);
    return out.join(' | '); })()`), 'proj,true,true,项目,true,A | C | A,gone-1,C | gone-1,C | 1 | 对话');
  console.log('browser 项目 ok');
  // a file in a message of yours: a card opening it (its saved name found in the record's text, a Mac's path too), its
  // kind from its ending; the bubble's text as before (停止 compares it); one on its way: a card, no link yet
  assert.equal(await evaluate(`(() => { const raw = '看看这个\\n附件：/Users/me/work/.uploads/20261113T081500-a1b2c3-全文-中文-v16.pdf';
    const m = { role: 'user', text: shownText(raw), files: filesOf(raw) }, d = document.createElement('div'); d.innerHTML = userHtml(m, '');
    const a = d.querySelector('a.att'), p = document.createElement('div'); p.innerHTML = userBody('附件：x.docx', [], true);
    return [a.className, a.dataset.ext, a.getAttribute('href'), d.textContent.replace(/\\s+/g, ''), !!p.querySelector('span.att.doc'), !p.querySelector('a')].join(' | '); })()`),
    'att pdf | PDF | /api/file?n=20261113T081500-a1b2c3-%E5%85%A8%E6%96%87-%E4%B8%AD%E6%96%87-v16.pdf | 看看这个附件：全文-中文-v16.pdf | true | true');
  console.log('browser 附件 cards ok');
  // a command (a skill, a plugin's, /model): a tag at the start of your bubble, what's after it your words (more lines too);
  // the bubble's text as before (停止 compares it); a path isn't one
  assert.equal(await evaluate(`(() => { const d = document.createElement('div');
    d.innerHTML = userHtml({ role: 'user', text: '/ponytail:review 看看\\n第二行' }, '') + userHtml({ role: 'user', text: '/model opus' }, '') + userHtml({ role: 'user', text: '/Users/me 不是' }, '');
    return [...d.children].map((b) => (b.querySelector('.slashTag')?.textContent ?? '-') + ':' + b.textContent.replace(/\\s+/g, '')).join(' | '); })()`),
    '/ponytail:review:/ponytail:review看看第二行 | /model:/modelopus | -:/Users/me不是');
  console.log('browser command tags ok');
  // a picture waiting in the box: just the picture, not a message's card with its kind's square
  assert.equal(await evaluate(`(() => { const d = document.createElement('div'); d.className = 'send';
    d.innerHTML = '<div class="atts"><div class="att"><img alt=""></div></div>'; document.body.append(d);
    const b = getComputedStyle(d.querySelector('.att'), '::before').content; d.remove(); return b; })()`), 'none');
  console.log('browser box attachments without a card ok');
  // a picture uploads as its type; any other file as it is, with its name (and, for a Mac's conversation, which Mac)
  assert.equal(await evaluate(`(async () => { const real = window.fetch, got = [];
    window.fetch = async (u, o) => { got.push([o.headers['content-type'], o.headers['x-name'] ?? '', o.headers['x-mac'] ?? ''].join(' ')); return new Response('{"path":"p"}'); };
    try { await upload(new Blob(['x'], { type: 'image/png' })); await sendFile(new File(['x'], '论文 v1.pdf'), 'la-a1'); } finally { window.fetch = real; }
    return got.join(' | '); })()`), 'image/png   | application/octet-stream %E8%AE%BA%E6%96%87%20v1.pdf la-a1');
  console.log('browser uploads ok');
  // a stream that fell behind (the end of an answer never came): its screen says answering, the service has had it
  // idle 20 s: opened again once, the screen rebuilt, answering no more
  termBusy = true;
  await evaluate("window.hc = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, hc)");
  await until("hc.live === 'busy'");
  termBusy = false; const before = opens;
  assert.equal(await evaluate(`(async () => { const real = Date.now; hc.sync();
    try { Date.now = () => real() + 21000; hc.sync(); } finally { Date.now = real; }
    for (let i = 0; i < 60 && hc.live === 'busy'; i++) await new Promise((ok) => setTimeout(ok, 100));
    return hc.live; })()`), '');
  assert.equal(opens - before, 1);
  await evaluate('closeConv(hc)');
  console.log('browser a stream behind reopened ok');
  // a history read left hanging (a phone's network): given up, the next read goes, the 对话 view isn't frozen
  histHang = true;
  assert.equal(await evaluate(`(async () => { const real = AbortSignal.timeout; AbortSignal.timeout = () => real.call(AbortSignal, 300); // its 15 s, short here
    try {
      const c = makeConv({ id: '${historyId}' }, 'hang'); addConv(focusG, c);
      for (let i = 0; i < 60 && !c.el.querySelector('.hm.claude'); i++) await new Promise((ok) => setTimeout(ok, 100));
      const shown = !!c.el.querySelector('.hm.claude'); closeConv(c); return shown;
    } finally { AbortSignal.timeout = real; } })()`), true);
  assert.equal(histHang, false); // the hanging read did come
  hung?.destroy(); hung = null; // (not left for the next test's reads)
  console.log('browser a hanging history read given up ok');
  // A /clear or /resume can change the terminal's conversation while an older page is in flight.
  await evaluate(`(() => {
    const real = window.fetch;
    window.restoreHistory = () => { window.fetch = real; };
    window.fetch = async (u, o) => {
      if (!String(u).startsWith('/api/history?')) return real(u, o);
      const q = new URL(u, location.href).searchParams;
      const page = (id, start, text) => Response.json({ id, start, end: 20, items: [{ role: 'claude', text },
        start ? { role: 'result', call: 'split', status: 'failed', output: id + ' failed' } : { role: 'tool', call: 'split', text: 'Bash  test' }] });
      if (q.has('end')) {
        if (q.get('id') === 'A') return new Promise(ok => { window.oldPage = () => ok(page('A', 0, 'stale-page')); });
        return page('B', 0, 'previous-B');
      }
      return q.has('from') || q.get('id') === 'B' ? page('B', 10, 'new-B') : page('A', 10, 'new-A');
    };
    window.hp = makeConv({ id: 'A' }, 'page switch'); addConv(focusG, hp);
  })()`);
  await until("!!window.oldPage && hp.el.querySelector('.hOld')?.textContent.includes('previous-B')");
  assert.deepEqual(await evaluate("Array.from(hp.el.querySelectorAll('.tool[data-call=split]'), t => [t.dataset.status, t.querySelector('pre')?.textContent])"), [['failed', 'test\nB failed']]);
  await evaluate('oldPage(); restoreHistory()');
  assert.equal(await evaluate("hp.el.querySelector('.msgs').textContent.includes('stale-page')"), false);
  await evaluate('closeConv(hp)');
  // the screen done before the record brings the answer (a Mac's comes a second or two later): the record read every
  // ~0.3 s till it's in (the 1 s reads alone would make it wait), then back to every second
  termBusy = true; histFeed = [];
  await evaluate("window.hw = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, hw)");
  await until("hw.live === 'busy'");
  termBusy = false; // its stream opened again (as a page back from the background), the screen done
  const reads = () => histReads.filter((t) => t > Date.now() - 1500).length;
  await evaluate("(() => { const real = Date.now; hw.sync(); try { Date.now = () => real() + 21000; hw.sync(); } finally { Date.now = real; } })()");
  await new Promise((ok) => setTimeout(ok, 1500));
  assert.ok(reads() >= 4, `record read ${reads()} times in 1.5 s while the answer was awaited`);
  histFeed.push({ role: 'claude', text: '回答到了' });
  await until("!!hw.el.querySelector('.hm.claude')?.textContent.includes('回答到了')");
  await new Promise((ok) => setTimeout(ok, 500)); // (a quick read already on its way may still come)
  const t0 = Date.now(); await new Promise((ok) => setTimeout(ok, 1500));
  const after = histReads.filter((t) => t >= t0).length;
  assert.ok(after <= 2, `record still read ${after} times in 1.5 s once the answer was in`);
  await evaluate('closeConv(hw)'); histFeed = null;
  console.log('browser an answer fetched at once once its screen is done ok');
  // 改动: the files a turn changed on a card under its answer, each once with its lines added and taken out, named from
  // the folder they share, a click opening 预览; more read on, it stays last; your next message closes it, the next turn
  // gets its own
  histFeed = [{ role: 'user', text: '改两个文件', at: 1 }, { role: 'tool', text: 'Edit  C:\\p\\src\\a.js' }, { role: 'edit', text: 'C:\\p\\src\\a.js', add: 2, del: 1 }];
  await evaluate("window.he = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, he)");
  await until("!!he.el.querySelector('.hm.chg')");
  assert.deepEqual(await evaluate("[...he.el.querySelectorAll('.hm.chg > div')].map((e) => e.textContent)"), ['改了 1 个文件+2−1', 'a.js+2−1']);
  histFeed.push({ role: 'edit', text: 'C:\\p\\README.md', add: 3, del: 0 }, { role: 'edit', text: 'C:\\p\\src\\a.js', add: 1, del: 0 }, { role: 'claude', text: '改好了' });
  await until("he.el.querySelector('.hm.chg .ch').textContent.includes('2 个文件')");
  assert.deepEqual(await evaluate("[...he.el.querySelectorAll('.hm.chg > div')].map((e) => e.textContent)"), ['改了 2 个文件+6−1', 'src\\a.js+3−1', 'README.md+3']);
  assert.deepEqual(await evaluate("[he.el.querySelector('.hNew').lastElementChild.matches('.chg'), he.el.querySelector('.hm.chg .cf a.peek').dataset.peek, he.el.querySelectorAll('details.tools').length]"),
    [true, 'C:\\p\\src\\a.js', 1]);
  histFeed.push({ role: 'user', text: '再改一个' }, { role: 'tool', text: 'Write  C:\\p\\b.js' }, { role: 'edit', text: 'C:\\p\\b.js', add: 1, del: 0 });
  await until("he.el.querySelectorAll('.hm.chg').length === 2");
  assert.deepEqual(await evaluate(`[...he.el.querySelectorAll('.hNew > *')].map((e) => e.matches('.chg') ? 'chg:' + e.querySelector('.ch').textContent : e.matches('.hm.user') ? 'user' : '').filter(Boolean)`),
    ['user', 'chg:改了 2 个文件+6−1', 'user', 'chg:改了 1 个文件+1']);
  const hook = (status) => claudeRes.write(`event: activity\ndata: ${JSON.stringify({ id: 'A', call: 'cmd', name: 'Bash', status })}\n\n`);
  hook('running'); // the hook can arrive before the record
  histFeed.push({ role: 'tool', call: 'cmd', text: 'Bash  npm test' });
  await until("he.el.querySelector('.tool[data-call=cmd]')?.dataset.status === 'running'");
  hook('failed'); hook('running'); // a delayed PreToolUse must not roll a result back
  histFeed.push({ role: 'result', call: 'cmd', status: 'failed', output: 'test failed' });
  await until("he.el.querySelector('.tool[data-call=cmd] pre')?.textContent.includes('test failed')");
  assert.equal(await evaluate("he.el.querySelector('.tool[data-call=cmd]').dataset.status"), 'failed');
  histFeed.push({ role: 'tool', call: 'swap', text: 'Bash  test', status: 'running' });
  await until("!!he.el.querySelector('.tool[data-call=swap]')");
  claudeRes.write('event: switched\ndata: {"key":"fixture2"}\n\n');
  await until("he.el.querySelector('.tool[data-call=swap]')?.dataset.status === 'stopped'");
  histFeed.push({ role: 'tool', call: 'end', text: 'Bash  run', status: 'running' });
  await until("!!he.el.querySelector('.tool[data-call=end]')");
  claudeRes.write('event: gone\ndata: {}\n\n');
  await until("he.ended && he.el.querySelector('.tool[data-call=end]')?.dataset.status === 'stopped'");
  assert.equal(await evaluate("he.el.querySelectorAll('.tools[data-status=running]').length"), 0);
  assert.equal(await evaluate("he.el.querySelector('.tool[data-call=cmd]').dataset.status"), 'failed');
  await evaluate('closeConv(he)'); histFeed = null;
  console.log('browser 改动 card ok');
  await evaluate("openSettings(); $('[data-provider=gem][data-launch=term]').click(); sheetOff(); openSettings()");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-launch].on')].map(b=>[b.dataset.provider,b.dataset.launch])"), [['gpt','hist'],['gem','term']]);
  await evaluate("sheetOff(); window.fresh = makeConv({ acct: 1, dir: 'C:/test', gem: true }, '新终端'); addConv(focusG, fresh)");
  await until("fresh.where()==='pty' && !fresh.el.classList.contains('hist')");
  assert.ok(openBodies.at(-1).gem && !openBodies.at(-1).chat);
  await evaluate("openSettings(); $('[data-provider=gem][data-launch=hist]').click(); sheetOff()");
  assert.equal(await evaluate("fresh.where()==='pty' && !fresh.el.classList.contains('hist')"), true);
  await evaluate('closeConv(fresh)');
  // Structured chats use the same rendering on desktop and phone. The server owns tool ids and questions.
  for (const gem of [false, true]) {
    await call('Emulation.setDeviceMetricsOverride', { width: gem ? 390 : 1280, height: gem ? 844 : 900, deviceScaleFactor: 1, mobile: gem });
    chatPosts.length = 0;
    historyId = 'thread';
    histFeed = [{ role: 'user', text: '旧消息' }, { role: 'claude', text: '已保存的回复' }];
    chat = { items: [{ role: 'claude', text: 'new-reply' }], before: 2 };
    if (gem) histFeed.push({ role: 'claude', text: 'new-reply' }); // live tail already on disk
    await evaluate(`(() => {
      const real = window.fetch;
      window.fetch = (u, o) => {
        if (!${gem} && u.startsWith('/api/history?')) {
          if (u.includes('&end=1')) return new Promise(ok => {
            window.releaseOlder = () => ok(Response.json({ start: 0, items: [{ role: 'user', text: '旧消息' }] }));
          });
          return Response.json({ start: 1, end: 2, items: [{ role: 'claude', text: '已保存的回复' }] });
        }
        return u !== '/api/open' ? real(u, o) : new Promise(ok => {
          window.releaseOpen = () => { window.fetch = real; ok(real(u, o)); };
        });
      };
      window.pre = makeConv({ id: 'thread', acct: 1, gem: ${gem}, gpt: ${!gem} }, 'resume'); addConv(focusG, pre);
    })()`);
    await until("pre.el.querySelector('.hNew')?.textContent.includes('已保存的回复')");
    if (gem) histFeed.pop();
    await evaluate('releaseOpen()');
    await until("pre.el.querySelector('.hOld')?.textContent.includes('已保存的回复') && pre.el.querySelector('.hNew')?.textContent.includes('new-reply')");
    if (!gem) {
      await evaluate('releaseOlder()');
      await until("pre.el.querySelector('.hOld')?.textContent.includes('旧消息')");
    }
    assert.equal(await evaluate("pre.el.querySelectorAll('.hm.claude').length"), 2);
    const progress = [{ role: 'user', text: '还在吗' }, { role: 'claude', text: '我先检查进度。' },
      { role: 'tool', call: 'one', text: 'Read  a.txt' }, { role: 'tool', call: 'two', text: 'Read  b.txt' },
      { role: 'claude', text: '刚查到上次保存的位置。' }, { role: 'tool', call: 'three', text: 'Bash  npm test', status: 'running' }];
    frame({ items: [...progress.slice(0, 4), { role: 'chunk', text: '刚查到' }] });
    await until("pre.el.querySelector('.chunk')?.textContent === '刚查到'");
    frame({ items: progress.slice(4) });
    const timeline = "[...pre.el.querySelectorAll('.hNew > .claude, .hNew > .tools')].map(e => e.matches('.tools') ? [e.open, e.querySelectorAll('.tool').length] : e.innerText.trim())";
    await until("pre.el.querySelectorAll('.hNew .tool').length === 3");
    assert.deepEqual(await evaluate(timeline), ['new-reply', progress[1].text, [false, 2], progress[4].text, [false, 1]]);
    chat.items = progress;
    await evaluate('pre.sleep(); pre.wake()');
    await until("!pre.el.querySelector('.hNew').textContent.includes('new-reply')");
    assert.deepEqual(await evaluate(timeline), [progress[1].text, [false, 2], progress[4].text, [false, 1]]);
    if (!gem) {
      frame({ items: [progress[0], { role: 'chunk', text: '查到' }, { role: 'user', text: '顺便看权限' }] });
      frame({ items: [{ role: 'chunk', text: '了' }, { role: 'claude', text: '查到了。' }] });
      await until("pre.el.querySelector('.hNew').textContent.includes('查到了。')");
      assert.deepEqual(await evaluate("[...pre.el.querySelectorAll('.hNew > *')].slice(-4).map(e => e.textContent.trim())"),
        ['还在吗', 'GPT', '查到了。', '顺便看权限']);
    }
    await evaluate('closeConv(pre)');
    const user = { role: 'user', text: '按时间排序文章，并跑一下测试' };
    const run = { role: 'tool', call: 'c', text: 'Bash  npm test', status: 'running' };
    const mode = 'full', name = '完全访问';
    const settings = { rev: 1, controls: [
      { field: 'model', value: 'one', options: [{ value: 'one', name: gem ? 'Gemini Flash' : 'GPT-6.3 Astra' }, { value: 'two', name: '第二个模型' }, { value: 'blocked', name: '<img src=x>' }, ...['a','b','c','d'].map((value) => ({ value }))] },
      { field: 'thought_level', value: 'high', defaultValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      { field: 'mode', value: 'ask', options: [{ value: 'ask', name: '请求批准' }, { value: mode, name, description: '这项操作将改变工作区的权限。' }] },
    ] };
    chat = { items: [user, { role: 'tool', call: 'r', text: 'Read  src/PostList.tsx', status: 'completed' }, run], before: 2, settings, commands: gem ? [{ name: 'compact', desc: '整理' }] : [] };
    const typed = inputs.length;
    if (gem) {
      failHistory = true;
      await evaluate("window.OriginalEvents = EventSource; window.EventSource = class extends OriginalEvents { constructor(url) { super(url); if (url.includes('key=native')) window.nativeEvents = this; } };");
    }
    await evaluate(`window.ha = makeConv({ acct: 1, dir: 'C:/test', gem: ${gem}, gpt: ${!gem} }, '排序文章'); addConv(focusG, ha); window.findAgent = s => ha.el.querySelector(s);`);
    if (gem) {
      await until("findAgent('.hTop')?.textContent.includes('重试')");
      await new Promise((r) => setTimeout(r, 1000));
    }
    await until("ha.live === 'busy' && !!findAgent('.hOld .hm.claude') && !!findAgent('.tools[data-status=running]')");
    assert.equal(openBodies.at(-1).chat, true);
    assert.equal(openBodies.at(-1).gem, gem);
    assert.equal(await evaluate("!!findAgent('.xterm')"), false);
    assert.equal(await evaluate("findAgent('[data-v=term]').hidden"), gem);
    if (!gem) assert.equal(await evaluate("findAgent('[data-v=term]').textContent"), '在终端打开副本');
    assert.equal(await evaluate("findAgent('[data-setting=thought_level]').textContent.trim()"), '高');
    const command = async (cmd) => {
      await evaluate(`(() => { const t = findAgent('.send textarea'); t.focus(); t.value = '${cmd}'; t.dispatchEvent(new Event('input')); })()`);
      await press('Enter');
      await until("!!findAgent('.agentPick') && !findAgent('.send textarea').value");
    };
    await command('/permissions');
    assert.equal(await evaluate("!!findAgent('.agentPick [data-option]:enabled') && findAgent('.agentPick').textContent.includes('下一轮生效')"), true);
    await press('Escape');
    assert.equal(await evaluate("document.activeElement === findAgent('[data-setting=mode]') && findAgent('.go').dataset.m === 'stop'"), true);
    assert.equal(chatPosts.length, 0);
    frame({ busy: false });
    await until("ha.live !== 'busy'");
    await evaluate("(() => { const t = findAgent('.send textarea'); t.focus(); t.value = '/mcp'; t.dispatchEvent(new Event('input')); })()");
    await press('Enter');
    await until("!!document.querySelector('#sheet.on .mcpPanel details code') && !findAgent('.send textarea').value");
    assert.deepEqual(mcpPosts.at(-1), { op: 'mcp', act: 'list', key: 'native', id: 'thread' });
    assert.equal(await evaluate("document.querySelector('.mcpPanel details code').textContent"), 'echo');
    assert.equal(await evaluate("!!document.querySelector('[data-mcp-act=reload]')"), !gem);
    const mcpClick = (act) => evaluate(`document.querySelector('[data-mcp-act=${act}]').click()`);
    if (!gem) {
      await mcpClick('reload');
      await until("!!document.querySelector('[data-mcp-act=login]')");
      assert.equal(mcpPosts.at(-1).act, 'reload');
      await mcpClick('login');
      await until("!!document.querySelector('.mcpPanel a[rel~=noreferrer]')");
      assert.equal(mcpPosts.at(-1).name, 'remote');
      assert.equal(await evaluate("document.querySelector('.mcpPanel a').href"), 'https://login.test/authorize?state=demo');
      await mcpClick('refresh');
      await until("!!document.querySelector('[data-mcp-act=disable]')");
    }
    await mcpClick('disable');
    assert.equal(await evaluate(`document.querySelector('.mcpPanel').textContent.includes('${gem ? '所有 Gemini 账号' : '当前 GPT 账号'}')`), true);
    await mcpClick('cancel');
    assert.equal(mcpPosts.at(-1).act, 'list');
    await mcpClick('disable');
    await mcpClick('confirm');
    await until("!!document.querySelector('[data-mcp-act=enable]')");
    assert.deepEqual(mcpPosts.at(-1), { op: 'mcp', act: 'disable', key: 'native', id: 'thread', name: 'echo', version: 'v1', confirmed: true });
    await mcpClick('close');
    assert.equal(chatPosts.length, 0);
    frame({});
    await until("ha.live === 'busy'");
    await evaluate("ha.say('/tmp 目录满了')");
    assert.equal(chatPosts.at(-1)?.text, '/tmp 目录满了');
    assert.equal(await evaluate("ha.say('/unsupported')"), false);
    assert.equal(await evaluate("ha.say('/model gpt-x')"), false); // a command with words after it: not a message either
    assert.equal(await evaluate("ha.say('/Default 帮我改文件')"), false);
    await evaluate("findAgent('.send textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true}))");
    assert.equal(chatPosts.at(-1).text, '/tmp 目录满了');
    {
      const before = chatPosts.length;
      chatSkills = gem ? [{ name: 'team:tidy', desc: '整理数据', source: '插件' }] :
        [{ name: 'tidy', desc: '整理数据', label: '数据整理', source: '项目', id: '1'.repeat(32) },
         { name: 'tidy', desc: '<img src=x>', source: '用户', id: '2'.repeat(32) }];
      frame({ skillsChanged: true });
      await evaluate(`window.draftForSkill = (v,i=v.length) => { const t=findAgent('.send textarea'); t.focus(); t.value=v;
        t.setSelectionRange(i,i); t.dispatchEvent(new Event('input')); }; draftForSkill('/')`);
      await until("!!findAgent('.slash:not([hidden]) .skill')");
      assert.equal(await evaluate("findAgent('.slash').querySelectorAll('img').length"), 0);
      assert.equal(await evaluate("findAgent('.slash').textContent.includes('指令') && findAgent('.slash').textContent.includes('技能')"), true);
      await evaluate("findAgent('.slash [data-only]').click()");
      assert.ok(await evaluate("!findAgent('.slash').textContent.includes('/model') && document.getElementById(findAgent('.send textarea').getAttribute('aria-activedescendant')).querySelector('.skill') !== null"));
      await press('Escape');
      assert.ok(await evaluate("!findAgent('.send textarea').hasAttribute('aria-activedescendant')"));
      const reads = skillRequests.length;
      for (const word of ['$HOME', 'echo $5', 'echo $(pwd)', 'x$tidy', '/tmp/test']) {
        await evaluate(`draftForSkill(${JSON.stringify(word)})`);
        assert.equal(await evaluate("findAgent('.slash').hidden"), true, word);
      }
      await evaluate("draftForSkill('$')");
      assert.equal(await evaluate("findAgent('.slash').hidden"), gem);
      if (!gem) {
        assert.equal(await evaluate("findAgent('.slash').querySelectorAll('[data-slash]').length"), 2);
        assert.equal(await evaluate("findAgent('.slash').textContent.includes('/model')"), false);
        await evaluate("draftForSkill('$整理')");
        assert.equal(await evaluate("findAgent('.slash .skill').textContent"), '$tidy');
        await press('Escape');
        assert.equal(await evaluate("findAgent('.slash').hidden"), true);
      }
      const token = gem ? '/team:tidy' : '$tidy';
      const draft = '请用 ' + token + '检查结果';
      await evaluate(`draftForSkill(${JSON.stringify(draft)}, ${draft.indexOf('dy')})`);
      if (!gem) await press('ArrowDown');
      await press('Enter');
      const message = '请用 ' + token + ' 检查结果';
      assert.equal(await evaluate("findAgent('.send textarea').value"), message);
      assert.equal(await evaluate("findAgent('.skillInk mark').textContent"), token);
      assert.equal(chatPosts.length, before); // mid-text completions never send
      assert.equal(skillRequests.length, reads);
      failSend = true;
      await evaluate("findAgent('.go').click()");
      await until("!!findAgent('.skillInk mark') && findAgent('.send textarea').value.includes('检查结果') && $('#toast').textContent.includes('busy')");
      failSend = false;
      await evaluate("findAgent('.go').click()");
      for (let i = 0; i < 40 && chatPosts.length < before + 2; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(chatPosts.at(-1).text, message);
      assert.deepEqual(chatPosts.at(-1).skills, gem ? undefined : ['2'.repeat(32)]);
      await until("findAgent('.go').dataset.m === 'stop' && !findAgent('.skillInk mark')");
      await evaluate("draftForSkill('/skills')");
      await press('Enter');
      await until("!!findAgent('.slash:not([hidden]) .skill')");
      await evaluate("findAgent('.slash .skill').click()");
      assert.equal(await evaluate("findAgent('.send textarea').value"), token + ' ');
      await press('Backspace');
      assert.equal(await evaluate("findAgent('.send textarea').value"), '');
      assert.equal(chatPosts.length, before + 2);
      if (!gem) {
        await evaluate("draftForSkill('请用 $tidy.检查',6); findAgent('.slash .skill').click()");
        assert.equal(await evaluate("findAgent('.send textarea').value"), '请用 $tidy .检查');
        await evaluate("draftForSkill('$ti');findAgent('.slash .skill').click();draftForSkill('$tidy $ti');findAgent('[data-slash=\"1\"]').click()");
        await evaluate("findAgent('.send textarea').setSelectionRange(6,6)");
        await press('Backspace');
        assert.equal(await evaluate("findAgent('.send textarea').value"), '$tidy ');
        await evaluate("findAgent('.go').click()");
        await until("findAgent('.go').dataset.m === 'stop'");
        assert.deepEqual(chatPosts.at(-1).skills, ['2'.repeat(32)]);
        await evaluate("draftForSkill('$ti');findAgent('.slash .skill').click();draftForSkill('$tidy.md')");
        assert.ok(await evaluate("!findAgent('.skillInk mark')"));
        await evaluate("draftForSkill('$ti');findAgent('.slash .skill').click();draftForSkill('/review $tidy ');findAgent('.go').click()");
        await until("$('#toast').textContent.includes('只接受文字') && !!findAgent('.skillInk mark')");
        assert.equal(chatPosts.length, before + 3);
        await evaluate("draftForSkill('')");
      }
      chatSkills = [{ name: 'openai-docs', desc: 'OpenAI API 指南', source: '用户', ...(gem ? {} : { id: '3'.repeat(32) }) }];
      frame({ skillsChanged: true });
      await evaluate("draftForSkill('看看接口 /api')");
      await until("findAgent('.slash:not([hidden])')?.textContent.includes('openai-docs')");
      assert.ok(await evaluate("!findAgent('.send textarea').hasAttribute('aria-activedescendant')"));
      await press('Enter');
      await until("findAgent('.go').dataset.m === 'stop' && !findAgent('.send textarea').value");
      assert.equal(chatPosts.at(-1).text, '看看接口 /api');
      assert.equal(chatPosts.at(-1).skills, undefined);
      const count = chatPosts.length;
      await evaluate("draftForSkill('看看接口 /api')");
      await press('ArrowDown'); await press('Enter');
      assert.equal(await evaluate("findAgent('.send textarea').value"), '看看接口 ' + (gem ? '/' : '$') + 'openai-docs ');
      assert.equal(chatPosts.length, count);
      await evaluate("draftForSkill('请用 /openai-docs')");
      await press('Enter');
      assert.equal(await evaluate("findAgent('.send textarea').value"), '请用 ' + (gem ? '/' : '$') + 'openai-docs ');
      assert.equal(chatPosts.length, count);
      await evaluate("draftForSkill('请用 /delayed')");
      assert.ok(await evaluate("!findAgent('.send textarea').hasAttribute('aria-activedescendant')"));
      chatSkills = [{ name: 'delayed', ...(gem ? {} : { id: '4'.repeat(32) }) }];
      frame({ skillsChanged: true });
      await until("findAgent('.slash .on .skill')?.textContent.includes('delayed')");
      await press('Enter');
      assert.equal(await evaluate("findAgent('.send textarea').value"), '请用 ' + (gem ? '/' : '$') + 'delayed ');
      assert.equal(chatPosts.length, count);
      await evaluate("draftForSkill('')");
      chatSkills = [];
    }
    if (gem) {
      const searched = cmdAsks.length;
      await evaluate("(() => { const t = findAgent('.send textarea'); t.focus(); t.value = '/'; t.dispatchEvent(new Event('input')); })()");
      await until("findAgent('.slash')?.textContent.includes('/compact')");
      frame({ commands: null, skillsChanged: true });
      await until("findAgent('.slash').textContent.includes('等待 agy 确认') && !findAgent('.slash').textContent.includes('/compact')");
      assert.equal(await evaluate("ha.say('/goal 测试')"), false);
      frame({ commands: [{ name: 'goal', desc: '设置目标' }], skillsChanged: true });
      await until("!findAgent('.slash').textContent.includes('等待 agy 确认') && findAgent('.slash').textContent.includes('/goal')");
      assert.equal(await evaluate("ha.say('/goal 测试')"), true);
      assert.equal(chatPosts.at(-1).text, '/goal 测试');
      assert.equal(cmdAsks.length, searched);
      await evaluate("findAgent('.send textarea').value = ''; findAgent('.send textarea').dispatchEvent(new Event('input')); ha.say('紧接着检查日期')");
      assert.deepEqual(chatPosts.at(-1), { op: 'send', id: 'thread', key: 'native', token: 'turn', text: '紧接着检查日期' });
      frame({ queue: [{ text: '紧接着检查日期' }] });
      await until("findAgent('.hQueue')?.textContent.includes('排队中')");
      frame({ queue: [] });
      await until("!findAgent('.hQueue .pending')");
    }
    const result = { ...run, status: 'failed', code: 1, output: 'expected <b>123</b>\nreceived 321', ms: 1800 };
    const change = { role: 'edit', text: 'C:/test/src/PostList.tsx', add: 1, del: 1, patch: '@@ -8 +8 @@\n-const posts = data;\n+const posts = sortByDate(data);' };
    frame({ items: [result, change, { role: 'chunk', text: '在检查' }] });
    await until("findAgent('.chunk')?.textContent === '在检查'");
    await evaluate("findAgent('.tools').open = true; findAgent('.tool button').click(); findAgent('.patch').open = true;");
    await until("findAgent('.patch .plus')?.textContent.includes('sortByDate')");
    assert.deepEqual(await evaluate("[ha.el.querySelectorAll('.tool').length, !!findAgent('.tool pre b'), findAgent('.tool pre').textContent.includes('<b>123</b>'), findAgent('.tools').dataset.status, findAgent('.patch .minus').textContent]"),
      [2, false, true, 'failed', '-const posts = data;']);
    const ask = { key: 'q1', title: '允许执行命令？', detail: 'npm test <img src=x onerror=alert(1)>', options: [{ label: '允许一次', value: 'ok', allow: true }, { label: '拒绝', value: 'no' }] };
    if (gem) {
      ask.title = '修改文件';
      ask.detail = 'src/PostList.tsx\n-const posts = data;\n+const posts = sortByDate(data);\n' + '+long patch\n'.repeat(3000) + '<img src=x onerror=alert(1)>';
    } else {
      ask.options.splice(1, 0, { label: '本次会话都允许', value: 'acceptForSession', allow: true });
    }
    frame({ ask, items: [{ role: 'chunk', text: '测试' }] });
    await until("ha.live === 'ask' && !!findAgent('[data-decision]')");
    frame({ ask: { key: ask.key }, items: [{ role: 'chunk', text: '中' }] });
    await until("findAgent('.chunk').textContent.endsWith('中')");
    assert.equal(await evaluate("findAgent('.ask pre').textContent"), ask.detail);
    assert.deepEqual(await evaluate("[findAgent('.chunk').textContent, !!findAgent('.ask img'), findAgent('.patch').open, findAgent('.msgs').scrollWidth <= findAgent('.msgs').clientWidth + 1]"), ['在检查测试中', false, true, true]);
    await evaluate("findAgent('[data-decision]').click()");
    for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'q1'; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(chatPosts.at(-1), { op: 'answer', id: 'thread', key: 'native', question: 'q1', value: 'ok' });
    if (gem) {
      frame({ ask: { title: '选哪种方案？', key: 'acp', options: [{ label: '甲', value: '0' }, { label: '乙', value: '1' }] } });
      await until("findAgent('.ask')?.textContent.includes('选哪种方案？')");
      await evaluate(`findAgent('[data-decision="1"]').click()`);
      for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'acp'; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(chatPosts.at(-1), { op: 'answer', id: 'thread', key: 'native', question: 'acp', value: '1' });
    } else {
      frame({ busy: false, ask: { ...ask, key: 'child', title: '子任务 helper · 允许执行命令？' } });
      await until("ha.live === 'ask' && findAgent('.ask')?.textContent.includes('helper')");
      await evaluate("findAgent('[data-decision]').click()");
      for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'child'; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(chatPosts.at(-1).question, 'child');
    }
    const more = { key: 'q2', title: '需要补充', questions: [{ text: '顺序', options: [{ label: '从新到旧' }] }, { text: '说明' }] };
    frame({ ask: more });
    await until("!!findAgent('.ask input')");
    await evaluate("findAgent('[data-choice]').click(); findAgent('.ask input').value='按发布日期';");
    frame({ ask: more, items: [{ role: 'chunk', text: '。' }] });
    await until("findAgent('.chunk').textContent.endsWith('。')");
    // A reconnect can advance the saved boundary while the same question is on screen.
    histFeed.push({ role: 'note', text: '已保存上一轮' });
    chat = { ...chat, ask: more, before: histFeed.length, items: [user, result, change, { role: 'chunk', text: '重连' }] };
    await evaluate('ha.sleep(); ha.wake()');
    await until("findAgent('.chunk')?.textContent === '重连' && findAgent('.hOld').textContent.includes('已保存上一轮')");
    assert.equal(await evaluate("findAgent('.ask input').value"), '按发布日期');
    await evaluate("findAgent('[data-submit]').click()");
    for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'q2'; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(chatPosts.at(-1).value, ['从新到旧', '按发布日期']);
    if (!gem) {
      const asyncQuestion = { key: 'async', async: true, title: 'GPT 需要你补充信息', questions: [{ text: '先做哪个？', other: true, options: [{ label: '甲' }, { label: '乙' }] }] };
      frame({ ask: asyncQuestion });
      await until(`ha.live === 'busy' && !!findAgent('.send .followUp [data-choice="1"]')`);
      assert.equal(await evaluate("findAgent('.ask input').value"), '');
      assert.ok(await evaluate("findAgent('.live').textContent.includes('正在回复') && !!findAgent('.live [data-cancel]')"));
      assert.equal(await evaluate("findAgent('[data-submit]').disabled"), true);
      await evaluate(`findAgent('[data-choice="1"]').click()`);
      frame({ ask: { key: 'async' }, waiting: true }); // GPT sleeps till it's answered: not at work, its turn still open
      await until("ha.live === 'ask' && findAgent('.live').textContent.includes('在等你回答下面的问题')");
      assert.ok(await evaluate("!findAgent('.live').textContent.includes('正在回复') && !!findAgent('.live .still') && !!findAgent('.live [data-cancel]') && findAgent('.go').dataset.m === 'send' && !!findAgent('.followUp [aria-pressed=true]')"));
      frame({ ask: { key: 'async' }, waiting: false }); // awake again
      await until("ha.live === 'busy' && findAgent('.live').textContent.includes('正在回复')");
      frame({ ask: { key: 'async' }, busy: false, items: [{ role: 'claude', text: '选项已发出' }, { role: 'done', text: '1000', status: 'completed' }] });
      await until("findAgent('.go').dataset.m === 'send' && !!findAgent('.followUp [aria-pressed=true]')");
      assert.ok(await evaluate("ha.live === '' && !findAgent('.live').textContent.includes('正在回复')"));
      await evaluate("findAgent('[data-submit]').click()");
      for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'async'; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(chatPosts.at(-1), { op: 'answer', id: 'thread', key: 'native', question: 'async', value: ['乙'] });
      const batch = { ...asyncQuestion, key: 'batch', questions: [...asyncQuestion.questions, { text: '有别的要求吗？', other: true }] };
      frame({ ask: batch });
      await until("findAgent('.questionNav')?.textContent.includes('第 1 题，共 2 题')");
      await evaluate("findAgent('[data-choice]').click(); findAgent('[data-submit]').click()");
      assert.equal(await evaluate("findAgent('.choices:not([hidden]) .q').innerText"), '有别的要求吗？');
      await evaluate(`(()=>{const t=findAgent('.choices:not([hidden]) input');t.value='写短些';t.dispatchEvent(new Event('input'));findAgent('[data-prev]').click()})()`);
      assert.equal(await evaluate("findAgent('[data-choice]').getAttribute('aria-pressed')"), 'true');
      frame({ ask: { key: 'urgent', title: '权限确认', options: [{ label: '拒绝', value: 'no' }] } });
      await until("!!findAgent('[data-decision]') && !findAgent('.followUp')");
      assert.ok(await evaluate("ha.live === 'ask' && !findAgent('.live').textContent.includes('正在回复')"));
      frame({ ask: batch, busy: false });
      await until("!!findAgent('.followUp')");
      await evaluate("findAgent('[data-skip]').click()");
      assert.equal(await evaluate("findAgent('.choices:not([hidden]) input').value"), '写短些');
      await evaluate("findAgent('[data-submit]').click()");
      for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'batch'; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(chatPosts.at(-1).value, [null, '写短些']);
      frame({ ask: { ...asyncQuestion, key: 'dismiss' }, busy: false });
      await until("!!findAgent('[data-question=dismiss]')");
      await evaluate("findAgent('[data-dismiss]').click()");
      for (let i = 0; i < 40 && chatPosts.at(-1)?.question !== 'dismiss'; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(chatPosts.at(-1), { op: 'answer', id: 'thread', key: 'native', question: 'dismiss', value: null });
    }
    frame({ ask: null });
    await until("!findAgent('.ask') && findAgent('.go').dataset.m === 'stop'");
    await evaluate("findAgent('.go').click()");
    for (let i = 0; i < 40 && chatPosts.at(-1)?.op !== 'stop'; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(chatPosts.at(-1), { op: 'stop', token: 'turn', id: 'thread', key: 'native' });
    const tail = [{ role: 'claude', text: '测试未通过，**排序顺序**需要调整。' }, { role: 'done', status: 'interrupted', text: '5400' }];
    frame({ items: tail, busy: false });
    await until("!findAgent('.chunk') && !!findAgent('.took')?.textContent.includes('已停止')");
    chat = { items: [user, result, change, ...tail], before: histFeed.length, busy: false, settings };
    await evaluate("window.beforeReplay = findAgent('.hNew'); void 0");
    if (gem) {
      retryOpen = true;
      await evaluate('nativeEvents.close(); nativeEvents.onerror()');
      await until("!ha.ended && nativeEvents.readyState === EventSource.OPEN");
      assert.equal(retryOpen, false);
      assert.equal(openBodies.at(-1).live, true);
      await evaluate('window.EventSource = OriginalEvents');
    } else await evaluate('ha.sleep(); ha.wake()');
    // The old stream already had one tool. Wait for the new snapshot and its saved prefix.
    await until("findAgent('.hNew') !== beforeReplay && !!findAgent('.hOld .hm.claude') && !!findAgent('.hNew .hm.tool')");
    assert.equal(await evaluate("ha.el.querySelectorAll('.hm.tool').length"), 1);
    assert.deepEqual(await evaluate("[ha.el.querySelectorAll('.hm.user').length, ha.el.querySelectorAll('.hm.claude').length, ha.el.querySelectorAll('.chg').length]"), [2, 2, 1]);
    await command('/MoDeL');
    assert.equal(await evaluate("!!findAgent('.agentPick img')"), false);
    assert.equal(await evaluate(`(() => { const s=findAgent('.agentPick input'); s.value='Blocked'; s.dispatchEvent(new Event('input')); return findAgent('.agentPick [data-option]:not([hidden])').textContent.trim(); })()`), '<img src=x>');
    assert.equal(await evaluate("findAgent('.agentPick').getBoundingClientRect().right <= innerWidth && findAgent('.agentPick').getBoundingClientRect().left >= 0"), true);
    await evaluate(`findAgent('[data-option="2"]').click()`);
    await until("$('#toast').textContent.includes('暂不可用') && !findAgent('[data-setting=model]').disabled");
    assert.equal(await evaluate("findAgent('[data-setting=model]').title"), settings.controls[0].options[0].name + ' · 高');
    await evaluate(`findAgent('[data-setting=model]').click(); findAgent('.agentPick .pick').click(); findAgent('[data-option="1"]').click()`);
    await until("findAgent('[data-setting=model]').textContent.includes('第二个模型') && !findAgent('[data-setting=model]').disabled");
    assert.deepEqual(chatPosts.at(-1), { key: 'native', id: 'thread', op: 'configure', rev: 1, field: 'model', value: 'two' });
    const openDepth = () => evaluate("findAgent('[data-setting=model]').click(); window.depth = findAgent('.agentPick input[type=range]'); void 0");
    await openDepth();
    await press('ArrowLeft');
    // A pointer drag takes over the pending keyboard choice and still commits on release.
    await evaluate(`depth.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: '${gem ? 'touch' : 'mouse'}' }));
      depth.value = 0; depth.dispatchEvent(new Event('input'))`);
    assert.equal(await evaluate("depth.getAttribute('aria-valuetext')"), '低');
    assert.equal(await evaluate("getComputedStyle(findAgent('.agentPick .fill')).backgroundImage.includes('linear-gradient')"), true);
    assert.equal(chatPosts.at(-1).field, 'model');
    await evaluate("depth.dispatchEvent(new Event('change'))");
    await until("findAgent('[data-setting=thought_level]').textContent.includes('低') && !findAgent('[data-setting=mode]').disabled");
    assert.deepEqual(chatPosts.at(-1), { key: 'native', id: 'thread', op: 'configure', rev: 2, field: 'thought_level', value: 'low' });
    const stepsAt = chatPosts.length;
    await openDepth();
    await press('ArrowRight'); await press('ArrowRight');
    assert.equal(await evaluate("document.activeElement === depth && depth.getAttribute('aria-valuetext') === '高'"), true);
    assert.equal(chatPosts.length, stepsAt);
    await press('Enter');
    await until("findAgent('[data-setting=thought_level]').textContent.includes('高') && !findAgent('[data-setting=mode]').disabled");
    await openDepth();
    await press('ArrowLeft'); await press('Escape');
    assert.equal(await evaluate("!!findAgent('.agentPick')"), false);
    assert.equal(chatPosts.length, stepsAt + 1);
    await openDepth();
    await press('ArrowLeft'); await press('ArrowLeft'); await press('Tab');
    await until("findAgent('[data-setting=thought_level]').textContent.includes('低') && !findAgent('[data-setting=mode]').disabled");
    assert.deepEqual(chatPosts.slice(stepsAt).map((p) => [p.rev, p.field, p.value]), [[3, 'thought_level', 'high'], [4, 'thought_level', 'low']]);
    const count = chatPosts.length;
    const chooseMode = `findAgent('[data-setting=mode]').click(); findAgent('[data-option="1"]').click()`;
    await evaluate(chooseMode);
    await until("document.activeElement.id === 'keepMode'");
    await evaluate("$('#keepMode').click()");
    assert.equal(chatPosts.length, count);
    await evaluate(chooseMode);
    frame({ busy: false, settings: { ...chat.settings, rev: 6 }, items: [{ role: 'note', text: '另一台设备已更改设置' }] });
    await until("findAgent('.hNew').textContent.includes('另一台设备')");
    await evaluate("$('#changeMode').click()");
    await until("$('#toast').textContent.includes('设置已变化')");
    assert.equal(chatPosts.length, count);
    chat.settings.rev = 6;
    await evaluate(chooseMode);
    await evaluate("$('#changeMode').click()");
    await until(`findAgent('[data-setting=mode]').getAttribute('aria-label').includes('${name}') && !findAgent('[data-setting=mode]').disabled`);
    assert.deepEqual(chatPosts.at(-1), { key: 'native', id: 'thread', op: 'configure', rev: 6, field: 'mode', value: mode, confirmed: true });
    if (gem) await call('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
    assert.equal(await evaluate("['.agentOpts', '[data-setting=mode] span', '[data-setting=thought_level]'].every(s => findAgent(s).scrollWidth <= findAgent(s).clientWidth)"), true);
    if (gem) await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await evaluate("ha.sleep(); ha.wake()");
    await until(`!findAgent('.hNew').textContent.includes('另一台设备') && findAgent('[data-setting=mode]')?.getAttribute('aria-label').includes('${name}')`);
    failSend = gem ? true : 'unknown';
    await evaluate("ha.say('请修复测试')");
    assert.equal(await evaluate("findAgent('.send textarea').value"), '请修复测试');
    assert.match(await evaluate("$('#toast').textContent"), gem ? /没发出去/ : /无法确认消息是否送达/);
    failSend = false;
    await evaluate("findAgent('.go').click()");
    await until("!findAgent('.send textarea').value && !localStorage.getItem('cm-draft:thread')");
    assert.deepEqual(chatPosts.at(-1), { op: 'send', id: 'thread', key: 'native', text: '请修复测试' });
    assert.equal(inputs.length, typed);
    // History is provider-specific; quota follows the account id even after the account list was reordered.
    const sentBeforePanels = chatPosts.filter((p) => p.op === 'send').length;
    assert.deepEqual(await evaluate(`(async () => {
      const saved = state, line = findAgent('.send textarea'), gem = ${gem};
      const enter = (v) => { line.value = v; line.dispatchEvent(new Event('input')); return findAgent('.go').onclick(); };
      const hit = { title: '登录', cwd: 'C:/test', acct: 0, at: Date.now() };
      state = { ...saved, sessions: [{ ...hit, id: 'other', gpt: gem, gem: !gem }, { ...hit, id: 'ours', gpt: !gem, gem },
          { ...hit, id: 'thread', title: '当前', accountId: 'active', gpt: !gem, gem }],
        [gem ? 'gemini' : 'gpt']: [{ id: 'old', label: 'wrong' }, { id: 'active', label: 'me', windows: [{ k: 'five_hour', pct: 31, reset: '1小时' }] }] };
      try {
        await enter('/resume 登录');
        const out = [$('#findIn')?.value, ...[...document.querySelectorAll('#findList [data-open]')].map(r => r.dataset.open)];
        sheetOff();
        await enter('/usage');
        return [...out, $('#sheetIn .cardHead b')?.textContent, $('#sheetIn .win b')?.textContent, line.value];
      } finally { sheetOff(); state = saved; }
    })()`), ['登录', 'ours', gem ? 'A2' : 'G2', '31%', '']);
    assert.equal(chatPosts.filter((p) => p.op === 'send').length, sentBeforePanels);
    if (!gem) {
      chat.settings.controls.push({field:'plan', value:'default', options:[{value:'default'},{value:'plan'}]},
        {field:'speed', value:'default', options:[{value:'default'},{value:'priority'}]});
      frame({ busy: false, settings: chat.settings });
      await until("ha.live !== 'busy'");
      await evaluate("findAgent('[data-setting=model]').click(); findAgent('[data-fast]').click()");
      await until("findAgent('[data-setting=model]:enabled')?.title.includes('Fast')");
      assert.equal(chatPosts.at(-1).value, 'priority');
      await evaluate("findAgent('.send textarea').value='/plan 先列方案'; findAgent('.send textarea').dispatchEvent(new Event('input')); findAgent('.go').click()");
      await until("!findAgent('.planBadge').hidden && !findAgent('.send textarea').value");
      assert.deepEqual(chatPosts.slice(-2).map((p)=>[p.op,p.value||p.text]), [['configure','plan'],['send','先列方案']]);
      assert.equal(await evaluate("findAgent('[data-setting=mode]').textContent.trim()"), '完全访问');
      await evaluate("findAgent('.planBadge').click()");
      await until("findAgent('.planBadge').hidden");
      assert.equal(chatPosts.at(-1).value,'default');

      const cmd = async (text) => {
        await evaluate(`(() => {const t = findAgent('.send textarea'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); findAgent('.go').click()})()`);
        await until("!findAgent('.send textarea').value");
      };
      const sentCmd = async (data) => {
        for (let i = 0; i < 40 && (chatPosts.at(-1)?.name !== data.name || chatPosts.at(-1)?.action !== data.action || chatPosts.at(-1)?.cancel !== data.cancel); i++)
          await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(chatPosts.at(-1), { op: 'command', id: 'thread', key: 'native', ...data });
      };
      for (const [text, field, value] of [['/Model one','model','one'],['/EFFORT 高','thought_level','high'],['/fast off','speed','default']]) {
        await cmd(text);
        assert.deepEqual([chatPosts.at(-1).field, chatPosts.at(-1).value], [field, value]);
      }
      frame({ busy: false, settings: { ...chat.settings, controls: chat.settings.controls.filter((c) => c.field !== 'thought_level') } });
      await until("!findAgent('[data-setting=thought_level]')");
      await command('/fast');
      assert.ok(await evaluate("!!findAgent('.agentPick [data-fast]') && !findAgent('.agentPick input[type=range]')"));
      await press('Escape');
      const beforeEffort = chatPosts.length;
      await evaluate("draftForSkill('/effort low');findAgent('.go').click()");
      await until("$('#toast').textContent.includes('不支持 /effort')");
      assert.equal(chatPosts.length, beforeEffort);
      chatSkills = [{ name: 'tidy', id: '3'.repeat(32) }];
      frame({ busy: false, settings: chat.settings, skillsChanged: true });
      await evaluate("draftForSkill('/PLAN $ti')");
      await until("!!findAgent('.slash .skill')");
      await evaluate("findAgent('.slash .skill').click();findAgent('.go').click()");
      await until("!findAgent('.planBadge').hidden && !findAgent('.send textarea').value");
      assert.deepEqual([chatPosts.at(-1).text, chatPosts.at(-1).skills], ['$tidy', ['3'.repeat(32)]]);
      await until("!!findAgent('[data-setting=model]:enabled')");
      await cmd('/default /review 请解释这个指令');
      assert.equal(chatPosts.at(-1).text, '/review 请解释这个指令');
      chatSkills = [];
      await cmd('/review 检查未提交的改动');
      await sentCmd({ name: 'review', text: '检查未提交的改动' });
      frame({ busy: true, commandTurn: 'review' });
      await until("ha.live === 'busy' && findAgent('.live').textContent.includes('正在审查')");
      await cmd('/compact');
      await sentCmd({ name: 'compact', token: 'turn' });
      frame({ compactQueued: true });
      frame({ items: [{ role: 'note', text: '压缩前仍在执行' }] });
      await until("!!findAgent('[data-cancel-compact]') && findAgent('.hNew').textContent.includes('压缩前仍在执行')");
      await evaluate("findAgent('[data-cancel-compact]').click()");
      await sentCmd({ name: 'compact', token: 'turn', cancel: true });
      frame({ commandTurn: 'compact', compactQueued: false });
      await until("findAgent('.live').textContent.includes('正在压缩上下文') && !!findAgent('.live [data-cancel]')");
      frame({ busy: false, compactQueued: false });
      await until("!findAgent('[data-cancel-compact]')");
      await evaluate("draftForSkill('/goal')");
      await until("findAgent('.slash').textContent.includes('/goal')");
      frame({ busy: false, goalsDisabled: true });
      frame({ busy: false, skillsChanged: true });
      await until("!findAgent('.slash').textContent.includes('/goal')");
      await evaluate("draftForSkill('/goal 新目标');findAgent('.go').click()");
      await until("$('#toast').textContent.includes('不支持 /goal') && findAgent('.send textarea').value === '/goal 新目标'");
      frame({ busy: false, goalsDisabled: false });
      await evaluate("draftForSkill('/goal')");
      await until("findAgent('.slash').textContent.includes('/goal')");
      await evaluate("draftForSkill('/goal PAUSE');findAgent('.go').click()");
      await until("$('#toast').textContent.includes('还没有目标')");
      await cmd('/goal');
      await until("!!$('#sheet.on #goalSet:disabled')");
      await evaluate("$('#goalText').value='确保测试通过'; $('#goalText').dispatchEvent(new Event('input')); $('#goalSet').click()");
      await sentCmd({ name: 'goal', action: 'set', text: '确保测试通过', rev: 0 });
      await until("!$('#sheet.on')");
      const goal = { objective: '<img src=x> ' + '确认'.repeat(200), status: 'active', rev: 1 };
      frame({ goal });
      await until("!!findAgent('[data-goal=pause]')");
      assert.equal(await evaluate("!findAgent('.cxTasks img') && findAgent('.cxTasks').scrollWidth <= findAgent('.cxTasks').clientWidth"), true);
      await evaluate("findAgent('[data-setting=mode]').click();findAgent('[data-option=\\\"0\\\"]').click()");
      await until("$('#sheet.on #keepMode') && $('#sheetIn').textContent.includes('会先暂停目标')");
      await evaluate("$('#keepMode').click()");
      await evaluate("findAgent('[data-goal=pause]').click()");
      await sentCmd({ name: 'goal', action: 'pause', rev: 1 });
      frame({ goal: { ...goal, status: 'paused', rev: 2 } });
      await until("!!findAgent('[data-goal=resume]:disabled')");
      frame({ busy: false });
      await until("!!findAgent('[data-goal=resume]:enabled')");
      await cmd('/GOAL RESUME');
      await sentCmd({ name: 'goal', action: 'resume', rev: 2 });
      frame({ busy: false, goal: { ...goal, rev: 3 } });
      await until("!!findAgent('[data-goal=pause]')");
      await evaluate("findAgent('[data-goal=open]').click()");
      await until("!!$('#sheet.on #goalClear')");
      await evaluate("$('#goalClear').click()");
      assert.equal(await evaluate("$('#goalText').value"), goal.objective);
      frame({ busy: false, goal: { ...goal, status: 'complete', rev: 4 } });
      await until("findAgent('.cxTasks').textContent.includes('已完成')");
      await evaluate("$('#goalClear').click()");
      await until("$('#toast').textContent.includes('目标已变化')");
      assert.equal(chatPosts.at(-1).action, 'resume');
      await evaluate("$('#goalBack').click()");
      await cmd('/goal CLEAR');
      assert.equal(await evaluate("$('#goalClear').textContent"), '确认清除');
      assert.equal(chatPosts.at(-1).action, 'resume');
      await evaluate("$('#goalClear').click()");
      await sentCmd({ name: 'goal', action: 'clear', rev: 4 });
      frame({ busy: false, goal: null });
      await until("!$('#sheet.on') && !findAgent('.cxTasks')");
    }
    const pending = chat.settings.controls.map((o) => o.field === 'mode' ? { ...o, activeValue: 'ask', activeName: '请求批准' } : o);
    frame({ busy: true, settings: { rev: chat.settings.rev + 1, controls: pending } });
    await until("findAgent('[data-setting=mode]').title.includes('下一轮生效，当前为请求批准')");
    assert.match(await evaluate("findAgent('[data-setting=mode]').textContent"), /下轮/);
    if (!gem) {
      const before = opens;
      await evaluate("findAgent('[data-v=term]').click()");
      await until("$('#sheet').classList.contains('on') && document.activeElement.id === 'stayChat'");
      assert.match(await evaluate("$('#sheetIn').textContent"), /下一轮选择的「完全访问」/);
      await evaluate("$('#stayChat').click()");
      assert.equal(opens, before);
      await evaluate("findAgent('[data-v=term]').click()");
      frame({ busy: true, settings: { rev: chat.settings.rev + 2, controls: pending.map((o) => o.field === 'mode' ? { ...o, value: 'ask', activeValue: null } : o) } });
      await until("findAgent('[data-setting=mode]').textContent.includes('请求批准')");
      await evaluate("$('#toTerminal').click()");
      assert.ok(await evaluate("$('#toast').textContent.includes('权限已变化')"));
      assert.equal(opens, before);
      frame({ busy: true, settings: { rev: chat.settings.rev + 3, controls: pending } });
      await until("findAgent('[data-setting=mode]').textContent.includes('完全访问')");
      const live = chat; chat = null;
      await evaluate("findAgent('[data-v=term]').click(); $('#toTerminal').click(); window.copyTab = focusG.active; void 0");
      await until("copyTab !== ha && copyTab.where() === 'pty' && !!copyTab.el.querySelector('.xterm')");
      assert.deepEqual(openBodies.at(-1).fork, { key: 'native', id: 'thread', mode: 'full' });
      assert.equal(openBodies.at(-1).id, undefined);
      assert.equal(await evaluate("copyTab.el.querySelector('[data-v=term]').textContent"), '同步终端');
      await evaluate("state.sessions.push({ id:'fork-id', key:'fixture', gpt:true, title:'副本', acct:0, cwd:'C:/test' }); copyTab.sync(); state.sessions.pop(); void 0");
      assert.deepEqual(await evaluate("[ha.id, copyTab.id, JSON.parse(localStorage.getItem('cm-layout')).groups.some(g => g.tabs.includes('fork-id'))]"), ['thread', 'fork-id', true]);
      await evaluate("copyTab.el.querySelector('[data-v=hist]').click(); copyTab.el.querySelector('[data-v=term]').click()");
      assert.equal(opens, before + 1);
      chat = live;
      await evaluate('closeConv(copyTab)');
      await until("focusG.active === ha && !!findAgent('[data-setting]') && ha.where() === 'agent'");
    }
    const beforeBranch = opens;
    await evaluate(`window.askBranch = cmd => {
      const line = findAgent('.send textarea');
      line.value = cmd; line.dispatchEvent(new Event('input')); findAgent('.go').click();
    }; askBranch('/clear')`);
    await evaluate(gem ? "$('#branchCancel').click()" : "$('#branchCancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.ok(await evaluate("!$('#sheet').classList.contains('on') && findAgent('.send textarea').value === '/clear'"));
    assert.equal(opens, beforeBranch);
    branchOpen = { err: '测试启动失败' };
    await evaluate("askBranch('/new'); $('#branchGo').click()");
    await until("$('#toast').textContent.includes('测试启动失败')");
    assert.ok(await evaluate("!ha.closed && focusG.active === ha && findAgent('.send textarea').value === '/new'"));
    branchOpen = { key: 'branch-key', id: 'child', kind: 'agent' };
    {
      await evaluate("draftForSkill('/btw'); findAgent('.slash [data-slash]').click()");
      assert.ok(await evaluate("!$('#sheet.on') && findAgent('.send textarea').value === '/btw ' && !findAgent('.sideBadge').hidden"));
      await evaluate("askBranch('/fork 旁问')");
      await until("$('#toast').textContent.includes('单独使用')");
      assert.equal(await evaluate("findAgent('.send textarea').value"), '/fork 旁问');
      frame({ busy: false });
      await evaluate("askBranch('> 原文\\n\\n    /side 缩进代码')");
      assert.ok(await evaluate("findAgent('.sideBadge').hidden"));
      await until("findAgent('.go').dataset.m === 'send' && !findAgent('.send textarea').value");
      assert.equal(chatPosts.at(-1).text, '> 原文\n\n    /side 缩进代码');
      frame({ busy: true });
      await until("findAgent('.go').dataset.m === 'stop'");
      await evaluate("askBranch('> 原文\\n> 第二行\\n\\n/BtW 旁问')");
      assert.ok(await evaluate("!findAgent('.sideBadge').hidden && $('#sheetIn').textContent.includes('最近一次完整回复')"));
      assert.equal(await evaluate("$('#sheetIn').textContent.includes('增加用量')"), gem);
      await evaluate("$('#branchGo').click()");
      await until("focusG.active?.id === 'child' && !findAgent('.send textarea').value");
      assert.ok(await evaluate("!ha.closed && focusG.active.where() === 'agent' && ha.id === 'thread'"));
      assert.ok(await evaluate("NARROW.matches ? focusG === ha.g : focusG !== ha.g && ha.g.active === ha"));
      assert.deepEqual(openBodies.at(-1).fork, { key: 'native', id: 'thread' });
      assert.equal(openBodies.at(-1).chat, true);
      assert.equal(openBodies.at(-1).gem, gem);
      assert.deepEqual(chatPosts.at(-1), { key: 'branch-key', id: 'child', op: 'send', text: '> 原文\n> 第二行\n\n旁问' });
      await evaluate("closeConv(focusG.active)");
      await until("focusG.active === ha && !!findAgent('[data-setting]')");
    }
    await evaluate("askBranch('/clear'); $('#branchGo').click()");
    await until("ha.closed && focusG.active?.where() === 'agent' && !localStorage.getItem('cm-draft:thread')");
    assert.deepEqual(openBodies.at(-1).branch, { key: 'native', id: 'thread' });
    assert.equal(openBodies.at(-1).gem, gem);
    assert.equal(opens, beforeBranch + 3); // reuse the prepared key, no second open
    assert.ok(!chatPosts.some((m) => m.op === 'terminal' || m.op === 'end'));
    await evaluate('closeConv(focusG.active)');
    branchOpen = null;
    {
      const plan = { role: 'tool', call: 'plan', text: 'Plan  执行计划', status: 'completed', output: '✓ 甲' };
      const bg = { ...run, call: 'bg', status: 'background' };
      const child = { ...bg, call: 'child', text: 'Agent  helper', wait: true };
      chat = { before: 0, items: [user, run, bg, plan, child, { role: 'note', text: '保留这条报错' }] };
      await evaluate(`ha = makeConv({ acct: 1, gem: ${gem}, gpt: ${!gem}, dir: 'C:/test' }, '已退出'); addConv(focusG, ha)`);
      await until("findAgent('.hNew')?.textContent.includes('保留这条报错')");
      frame({ items: [{ ...plan, status: 'running', output: '✓ 甲\n▶ 乙' }] });
      await until("findAgent('.tool[data-call=plan]').dataset.status === 'running' && findAgent('.tool[data-call=plan] pre').textContent.includes('乙')");
      frame({ items: [{ ...plan, status: 'incomplete' }] });
      await until("findAgent('.tool[data-call=plan]').textContent.includes('未完成')");
      assert.match(await evaluate("findAgent('.tool[data-call=child]').textContent"), /等你确认/);
      chatStream.write('event: gone\ndata: {}\n\n');
      await until('ha.ended');
      assert.equal(await evaluate("findAgent('.tool[data-call=c]').dataset.status"), 'stopped');
      assert.equal(await evaluate("findAgent('.tool[data-call=child]').dataset.status"), 'stopped');
      assert.equal(await evaluate("findAgent('.tool[data-call=bg]').dataset.status"), 'background');
      assert.equal(await evaluate("!!findAgent('.tools[data-status=running]')"), false);
      const before = opens;
      await evaluate("findAgent('[data-v=term]').click()");
      assert.equal(await evaluate("ha.ended && findAgent('.hNew')?.textContent.includes('保留这条报错')"), true);
      assert.equal(opens, before);
      await evaluate('closeConv(ha)');
    }
    // Switching out of native chat invalidates both the visible async card and an open permission confirmation.
    const prior = chatPosts.length;
    const modeControl = { field: 'mode', value: 'default', plan: true, options: [{ value: 'default', name: '请求批准' }] };
    chat = { before: 0, items: [user], busy: false, settings: { rev: 1, controls: [modeControl] },
      ask: gem ? null : { key: 'drop', async: true, title: '选择', questions: [{ text: '继续吗？', other: true }] } };
    await evaluate(`ha = makeConv({ acct: 1, gem: ${gem}, gpt: ${!gem}, dir: 'C:/test' }, '切换终端'); addConv(focusG, ha)`);
    await until("!!findAgent('[data-setting=mode]')");
    if (gem) {
      await evaluate("draftForSkill('/plan 准备方案'); findAgent('.go').click()");
      await until("!!$('#sheet.on #changeMode')");
      frame({ busy: false, settings: { rev: 2, controls: [modeControl] }, items: [{ role: 'note', text: '规划设置有更新' }] });
      await until("findAgent('.hNew').textContent.includes('规划设置有更新')");
      await evaluate("$('#toast').textContent = ''; $('#changeMode').click()");
      await until("$('#toast').textContent.includes('设置已变化')");
      assert.equal(await evaluate("findAgent('.send textarea').value"), '/plan 准备方案');
      await evaluate("findAgent('.go').click()");
      await until("!!$('#sheet.on #changeMode')");
    } else await until("!!findAgent('.followUp')");
    chatStream.write('event: switched\ndata: {"key":"moved-chat","kind":"pty","terminal":true,"id":"thread"}\n\n');
    await until("ha.where() === 'pty' && !findAgent('.followUp')");
    if (gem) {
      await evaluate("$('#toast').textContent = ''; $('#changeMode').click()");
      await until("$('#toast').textContent.includes('设置已变化')");
      assert.equal(await evaluate("findAgent('.send textarea').value"), '/plan 准备方案');
      await evaluate("draftForSkill('')");
    }
    assert.equal(chatPosts.length, prior);
    await evaluate('closeConv(ha)');
    chat = histFeed = null; historyId = 'A';
  }
  console.log('browser structured chat, streaming, permissions, reconnect and terminal copy ok');
  // 排队中: what the record says waits in Claude's queue: one sent from here marked so, one from its window shown too, in
  // the order sent; taken in, they go (the record's messages in their place)
  termBusy = true; histFeed = []; histQueue = [{ text: '电脑上排的', at: Date.now() - 5000 }];
  await evaluate("window.hq = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, hq)");
  await until("hq.live === 'busy' && !!hq.el.querySelector('.live .hm.user.pending')");
  await evaluate("(() => { const t = hq.el.querySelector('.send textarea'); t.value = '网页上发的'; t.dispatchEvent(new Event('input')); hq.el.querySelector('.go').click(); })()");
  const live = "[...hq.el.querySelectorAll('.live .hm.user.pending')].map((e) => e.textContent)";
  await until(`${live}.length === 2`);
  assert.deepEqual(await evaluate(live), ['排队中电脑上排的', '网页上发的']); // (its own: not in the queue yet)
  histQueue = [...histQueue, { text: '网页上发的', at: Date.now() }];
  await until(`${live}.join() === '排队中电脑上排的,排队中网页上发的'`);
  histQueue = []; histFeed.push({ role: 'user', text: '电脑上排的' }, { role: 'user', text: '网页上发的' });
  await until(`${live}.length === 0`);
  assert.equal(await evaluate("hq.el.querySelectorAll('.hNew .hm.user').length"), 2);
  termBusy = false; await evaluate('closeConv(hq)'); histFeed = null; histQueue = null;
  console.log('browser 排队中 ok');
  // 停止 before Claude took a long message in: Claude puts it back in its box as [Pasted text #2 +4 lines] (4: its new
  // lines). One sent from here comes back here whole, its bubble (Markdown drawn) gone, Claude's box emptied (Ctrl+C);
  // one not sent from here stays in Claude's box, not taken out as the stand-in
  termBusy = true; histFeed = [];
  const claudeShow = (rows) => claudeRes.write(`event: data\ndata: ${JSON.stringify('\x1b[2J\x1b[H' + rows.join('\r\n'))}\n\n`), RULE = '─'.repeat(60);
  const longMsg = '**改版**一下界面\n- 第一条 `a.html`\n- 第二条\n- 第三条\n最后一行';
  await evaluate("window.hp = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, hp)");
  await until("hp.live === 'busy'");
  await evaluate(`(() => { const t = hp.el.querySelector('.send textarea'); t.value = ${JSON.stringify(longMsg)}; t.dispatchEvent(new Event('input')); hp.el.querySelector('.go').click(); })()`);
  await until("!hp.el.querySelector('.send textarea').value");
  histFeed.push({ role: 'user', text: longMsg, at: Date.now(), p: 'P0', u: 'U1' }); // (its record line and the one before it, as the service gives them)
  await until("!!hp.el.querySelector('.hNew .hm.user')?.textContent.includes('改版') && !hp.el.querySelector('.live .hm.user')");
  inputs.length = 0;
  await evaluate("hp.el.querySelector('.go').click()"); // 停止
  for (let i = 0; i < 40 && !inputs.includes('\x1b'); i++) await new Promise((ok) => setTimeout(ok, 50));
  claudeShow([RULE, '❯ [Pasted text #2 +4 lines]', RULE, '  ? for shortcuts']);
  await until(`hp.el.querySelector('.send textarea').value === ${JSON.stringify(longMsg)}`);
  assert.deepEqual(await evaluate("[!!hp.el.querySelector('.hNew .hm.user'), document.querySelector('#toast').textContent]"), [false, '已停止，消息放回了输入框']);
  // it goes in 2 s, or at once when clicked
  assert.deepEqual(await evaluate("(() => { const t = document.querySelector('#toast'), up = t.style.display; t.click(); return [up, t.style.display]; })()"), ['block', 'none']);
  assert.ok(inputs.includes('\x03'), JSON.stringify(inputs));
  await evaluate("(() => { const t = hp.el.querySelector('.send textarea'); t.value = ''; t.dispatchEvent(new Event('input')); })()");
  claudeShow(['✻ Thinking… (3s · esc to interrupt)', RULE, '❯ ', RULE]);
  await until("hp.live === 'busy' && hp.el.querySelector('.go').dataset.m === 'stop'");
  inputs.length = 0;
  await evaluate("hp.el.querySelector('.go').click()");
  for (let i = 0; i < 40 && !inputs.includes('\x1b'); i++) await new Promise((ok) => setTimeout(ok, 50));
  claudeShow([RULE, '❯ [Pasted text #3 +9 lines]', RULE, '  ? for shortcuts']);
  await until("/还在「终端」的输入框里/.test(document.querySelector('#toast').textContent)");
  await new Promise((ok) => setTimeout(ok, 400));
  assert.deepEqual([inputs.includes('\x03'), await evaluate("hp.el.querySelector('.send textarea').value")], [false, '']);
  termBusy = false; await evaluate("closeConv(hp); document.querySelector('#toast').style.display = 'none'"); histFeed = null; claudeRes = null; // (its note off the page: the next test points where it sits)
  console.log('browser 停止 a long message ok');
  // 对话's ticks down its left: one a message of yours, the one you're reading marked (at the end: the last); the mouse on
  // one, it and its answer's start in the card; a click scrolls there; in 终端, none
  histFeed = [1, 2, 3, 4].flatMap((i) => [{ role: 'user', text: `第${i}问` }, { role: 'claude', text: `回答${i}。` + '很长的一段话。\n\n'.repeat(40) }]);
  await evaluate("window.hn = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, hn)");
  const navOn = "[...hn.el.querySelectorAll('.nav .navT')].findIndex((t) => t.matches('.on'))";
  await until(`hn.el.querySelectorAll('.nav .navT').length === 4 && ${navOn} === 3`);
  // the words start right of the ticks: a line's first letter under the mouse is the reply's (the ticks once took it, and
  // a selection begun there began elsewhere); only the ticks take the mouse, not the strip above and below them
  assert.deepEqual(await evaluate(`(() => { const r = [...hn.el.querySelectorAll('.hm.claude')].pop().getBoundingClientRect(), y = hn.el.querySelector('.msgs').getBoundingClientRect().bottom - 30;
    const nav = hn.el.querySelector('.nav').getBoundingClientRect(), t = hn.el.querySelector('.nav .navT').getBoundingClientRect();
    return [nav.right < r.left, !!document.elementFromPoint(r.left + 1, y)?.closest('.hm.claude'), !document.elementFromPoint(nav.left + 10, t.top - 10)?.closest('.nav')]; })()`), [true, true, true]);
  // every line on whole screen pixels, all as thick (a line on part of one is drawn fainter over two)
  assert.ok(await evaluate(`[...hn.el.querySelectorAll('.nav .navT')].every((e) => { const y = (e.getBoundingClientRect().top + parseFloat(e.style.getPropertyValue('--o'))) * devicePixelRatio;
    return Math.abs(y - Math.round(y)) < 0.02 && e.style.getPropertyValue('--t') === hn.el.querySelector('.nav .navT').style.getPropertyValue('--t'); })`));
  // the mouse on the second: it longest, those around it less and less; off the ticks, back as they were
  const widths = "[...hn.el.querySelectorAll('.nav .navT')].map((e) => e.style.getPropertyValue('--w')).join()";
  const card = await evaluate(`(() => { const t = hn.el.querySelectorAll('.nav .navT')[1]; t.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    return [t.title || t.dataset.tip, ${widths}, (t.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })), ${widths})]; })()`);
  assert.deepEqual(card.slice(1), ['15px,20px,15px,12px', ',,,']);
  assert.ok(card[0].startsWith('第2问\n回答2。很长的一段话。') && card[0].endsWith('…') && card[0].length < 150, card[0]);
  await evaluate("hn.el.querySelectorAll('.nav .navT')[1].click()"); // (the first: at the list's top, no scrolling it higher)
  await until(`${navOn} === 1 && (() => { const u = hn.el.querySelectorAll('.hm.user')[1].getBoundingClientRect().top - hn.el.querySelector('.msgs').getBoundingClientRect().top; return u > 4 && u < 20; })()`);
  await evaluate("hn.el.querySelector('[data-v=term]').click()");
  await until("getComputedStyle(hn.el.querySelector('.nav')).display === 'none'");
  await evaluate('closeConv(hn)'); histFeed = null;
  console.log('browser 对话 ticks ok');
  // Gemini: its kind in the list's filter and in 新对话; a Gemini conversation under its A1 ring and star, opened in its
  // terminal (no 对话 view), the service asked for it as a Gemini one on its own account; a new one, on the account
  // picked, takes its id once the list has it by its terminal's key, its account in the status bar
  const opened = async () => { for (let i = 0; i < 100 && !openBodies.length; i++) await new Promise((r) => setTimeout(r, 50)); return openBodies.shift(); };
  // a change to the list made in the page and in the fake service's state alike: the page's load every 5 s takes the
  // service's, and one made in the page alone was gone with it (GEM1 not found, now and then)
  const both = (change, then = '') => { new Function('state', change)(state); return evaluate(`${change}; ${then}`); };
  openBodies.length = 0;
  // On a Mac the local path also begins with /. A second machine can even have the very same folder.
  await evaluate(`{
    const dir = '/Users/test/work';
    state.win = false; state.usage.accounts[0].id = 'stable'; state.usage.rec = 0;
    state.sessions.push({ id: 'local', title: 'local', acct: 0, cwd: dir, at: Date.now() },
      { id: 'remote', title: 'remote', acct: -1, cwd: dir, mac: 'other', macCwd: dir, at: Date.now() });
    menuAt = 0; listMode = 'dirs'; renderChats();
    document.querySelector('#view [data-newin="/Users/test/work"]:not([data-remote])').click();
    if (document.querySelector('#sheet.on')) document.querySelector('#sheetIn [data-k="claude"]')?.click();
  }`);
  const local = await opened();
  assert.deepEqual([local?.dir, local?.mac, local?.accountId], ['/Users/test/work', undefined, 'stable']);
  await evaluate('closeConv(focusG.active)');
  await evaluate("menuAt = 0; document.querySelector('#view [data-remote=remote]').click()");
  const remote = await opened();
  assert.deepEqual([remote?.mac, remote?.from, remote?.dir], ['other', 'remote', undefined]);
  await evaluate('closeConv(focusG.active); load()');
  openBodies.length = 0;
  console.log('browser local and remote Mac folders ok');
  // 休眠: one ended after an hour left stays in 运行中, greyed; opened, it goes on at once on its own account (none asked).
  // A tab of one that went to rest out of sight: shown again, it goes on, once (a page reconnecting asks live: not counted)
  const fresh = async () => { for (let i = 0; i < 200; i++) { const k = openBodies.findIndex((b) => !b.live); if (k >= 0) return openBodies.splice(k, 1)[0]; await new Promise((r) => setTimeout(r, 50)); } };
  await both("state.sessions.push({ id: 'DZ1', title: '休眠的', acct: 0, cwd: 'C:/test', at: Date.now(), pid: null, doze: true })", "listMode = 'run'; folded.delete('run'); renderChats()");
  assert.deepEqual(await evaluate(`(() => { const r = document.querySelector('#view [data-sec="run"] [data-open="DZ1"]'); return [!!r, r?.classList.contains('doze'), r?.title.includes('休眠中')]; })()`), [true, true, true]);
  historyId = 'DZ1'; // the fake's record says whose it is: the pane keeps its id
  await evaluate("menuAt = 0; document.querySelector('#view [data-open=\"DZ1\"]').click()");
  const dz = await fresh();
  assert.deepEqual([dz?.id, dz?.acct], ['DZ1', 1]);
  await both("Object.assign(state.sessions.find((x) => x.id === 'DZ1'), { doze: false, pid: 77 })", "convOf('DZ1').sync()");
  await both("Object.assign(state.sessions.find((x) => x.id === 'DZ1'), { doze: true, pid: null })", "{ const c = convOf('DZ1'); c.sleep(); c.wake(); c.sleep(); c.wake(); }");
  const dz2 = await fresh();
  assert.deepEqual([dz2?.id, dz2?.acct], ['DZ1', 1]);
  await new Promise((r) => setTimeout(r, 400)); assert.equal(openBodies.filter((b) => !b.live).length, 0); // once
  await evaluate("closeConv(convOf('DZ1'))"); historyId = 'A';
  await both("state.sessions = state.sessions.filter((x) => x.id !== 'DZ1')", "listMode = 'dirs'; renderChats()");
  openBodies.length = 0;
  console.log('browser 休眠 ok');
  await both("state.gemini = [{ label: 'g@example.com', on: true }]; state.sessions.push({ id: 'GEM1', gem: true, title: 'Gemini 对话', acct: 0, cwd: 'C:/test', at: Date.now(), pid: null })", "listKind = 'all'; renderChats()");
  assert.deepEqual(await evaluate(`(() => { const r = document.querySelector('#view [data-open="GEM1"]');
    return [r.querySelector('.ac').textContent, r.querySelector('.mk').dataset.tip ?? r.querySelector('.mk').title, [...document.querySelectorAll('.kinds button')].map((b) => (b.querySelector('svg') ? 'mark:' : '') + (b.getAttribute('aria-label') ?? b.textContent)).join()]; })()`), ['A1', 'Gemini', '全部,mark:Claude,mark:Gemini']);
  await evaluate("document.querySelector('[data-kind=\"gem\"]').click()");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#view [data-open]')].map((r) => r.dataset.open)"), ['GEM1']);
  await evaluate("document.querySelector('[data-kind=\"all\"]').click()");
  historyId = 'GEM1'; histFeed = [{ role: 'user', text: 'hi\n附件：C:\\Users\\me\\.claude-multi\\uploads\\20261121T010203-abcdef-猫.png', at: 1 }, { role: 'claude', text: 'Hi! How can I help you today?' }];
  termGem = '\r\n> 你是什么模型\r\n⣟  Generating...\r\n────────\r\n';
  await evaluate("document.querySelector('#view [data-open=\"GEM1\"]').click()"); // (one not running: started, as a Claude one)
  const rb = await opened();
  assert.deepEqual([rb.id, rb.acct, rb.gem], ['GEM1', 1, true]);
  // 对话 first, as a Claude one's, its record asked for as a Gemini one's, its replies headed Gemini
  await until("focusG.active.el.querySelector('.who')");
  assert.deepEqual(await evaluate("[focusG.active.id, !!focusG.active.el.querySelector('.seg'), focusG.active.el.querySelector('.seg .on').dataset.v, focusG.active.el.querySelector('.who').textContent]"), ['GEM1', true, 'hist', 'Gemini']);
  assert.ok(histUrls.some((u) => /[?&]gem=1/.test(u) && /id=GEM1/.test(u)), histUrls.join(' '));
  // a picture it was sent (as a file: 附件：its path): itself in the bubble, small, its name under it
  assert.deepEqual(await evaluate("(() => { const a = focusG.active.el.querySelector('.hm.user a.att.pic'); return a && [a.querySelector('img').getAttribute('src'), a.textContent]; })()"),
    [`/api/file?n=${encodeURIComponent('20261121T010203-abcdef-猫.png')}`, '附件：猫.png']);
  // one picked for it: shown small in the box too (it still goes as a file, by its path), any other file by its name
  assert.deepEqual(await evaluate(`(() => { focusG.active.attach([new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' }), new File(['x'], '论文.pdf', { type: 'application/pdf' })]);
    const box = focusG.active.el.querySelector('.send .atts'), out = [...box.querySelectorAll('.att')].map((x) => [x.className, !!x.querySelector('img'), x.textContent]);
    window.removedPreview = box.querySelector('img').src;
    box.querySelectorAll('[data-unatt]').forEach(() => box.querySelector('[data-unatt]').click());
    return [out, box.querySelectorAll('.att').length]; })()`), [[['att', true, ''], ['att file', false, '论文.pdf']], 0]);
  assert.equal(await evaluate("fetch(removedPreview).then(() => false, () => true)"), true);
  // agy at work on its screen: 正在回复 at once (the list's word comes seconds later), its tab turning too
  await until("focusG.active.live === 'busy'");
  assert.match(await evaluate("focusG.active.el.querySelector('.live .busy')?.textContent"), /^Gemini 正在回复 · \d+s$/); // how long: since the page saw it start (agy's screen says none)
  // what waits in its queue (as agy 1.5 shows it): 排队中; its thought summary (▸ too) isn't one
  const gemShow = (rows) => gemRes.write(`event: data\ndata: ${JSON.stringify('\x1b[2J\x1b[H' + rows.join('\r\n'))}\n\n`), R = '─'.repeat(60);
  gemShow([R, '> 你是什么模型', '▸ Thought for 5s, 203 tokens', '⣟  Generating...', '▸ 再写一首，关于冬天 (alt+m to send immediately)', R, '>', R]);
  await until("[...focusG.active.el.querySelectorAll('.live .hm.user.pending')].some((e) => /排队中/.test(e.textContent) && /再写一首，关于冬天/.test(e.textContent))");
  assert.equal(await evaluate("focusG.active.el.querySelectorAll('.live .hm.user.pending').length"), 1);
  // a question (Run this command?, as agy 1.5 asks it): in 对话 with its options; one picked: the arrow keys to it, Enter
  gemShow([R, '> 删掉 junk.txt', '● Ran (Remove-Item .\\junk.txt) (ctrl+o to expand)', 'Command', R, 'Requesting permission for:', '   Remove-Item .\\junk.txt', 'Run this command?',
    '> 1. Yes, run command', "  2. Yes, and always allow in this conversation for commands that start with 'Remove-Item'", '  3. Yes, and always allow (Persist to settings.json)', '  4. No, cancel',
    '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command', 'Gemini 账号 A1']);
  await until("focusG.active.el.querySelector('.live .ask [data-pick]')");
  assert.deepEqual(await evaluate("[focusG.active.live, focusG.active.el.querySelectorAll('.live .ask [data-pick]').length, /Run this command\\?/.test(focusG.active.el.querySelector('.live .ask').textContent)]"), ['ask', 4, true]);
  inputs.length = 0;
  await evaluate("focusG.active.el.querySelector('.live .ask [data-pick=\"4\"]').click()");
  for (let i = 0; i < 60 && inputs.length < 4; i++) await new Promise((r) => setTimeout(r, 50)); // (the keys on their way)
  assert.deepEqual(inputs, ['\x1b[B', '\x1b[B', '\x1b[B', '\r']);
  // its own question (as agy 1.5 asks it): 「Write-in...」 picked, opened with Enter; its box open, 对话 says to write the
  // answer below (no 正在回复), and what's sent is the answer: pasted, then Enter
  gemShow([R, '? 你最喜欢哪种颜色？', 'Question', R, 'Question 1/1: 你最喜欢哪种颜色？', '> 1. 红', '  2. 绿', '  3. 蓝', '  4. Write-in...', '  ↑/↓ Navigate · enter Select · esc Skip', 'Gemini 账号 A1']);
  await until("focusG.active.el.querySelectorAll('.live .ask [data-pick]').length === 4");
  inputs.length = 0;
  await evaluate("focusG.active.el.querySelector('.live .ask [data-pick=\"4\"]').click()");
  for (let i = 0; i < 60 && inputs.length < 4; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inputs, ['\x1b[B', '\x1b[B', '\x1b[B', '\r']);
  gemShow([R, 'Question 1/1: 你最喜欢哪种颜色？', '  1. 红', '  2. 绿', '  3. 蓝', '> 4. Write-in...', '  Your answer:', '  enter Submit · esc Back', 'Gemini 账号 A1']);
  await until("/写你的回答/.test(focusG.active.el.querySelector('.live')?.textContent ?? '')");
  assert.deepEqual(await evaluate("[focusG.active.live, !!focusG.active.el.querySelector('.live .busy')]"), ['', false]);
  inputs.length = 0;
  await evaluate("{ const c = focusG.active, t = c.el.querySelector('.send textarea'); t.value = '紫色'; t.dispatchEvent(new Event('input')); c.el.querySelector('.go').click(); }");
  for (let i = 0; i < 60 && inputs.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inputs.slice(0, 2), ['\x1b[200~紫色\x1b[201~', '\r']);
  assert.equal(await evaluate("!!focusG.active.el.querySelector('.live .hm.user.pending')"), false); // an answer, not a message waiting for the record
  // a picture sent (as a file: 附件：its path): itself in the grey copy too, while the record hasn't the message yet; a
  // long message's files under its fold, not hidden in it
  gemShow([R, '>', R]);
  await until("!/写你的回答/.test(focusG.active.el.querySelector('.live')?.textContent ?? '')");
  const longWords = '很长的一段。'.repeat(150), pic = '20261126T023849-6dacb4-图.png';
  await evaluate(`{ const c = focusG.active, t = c.el.querySelector('.send textarea'); c.attach([new File([new Uint8Array([137, 80, 78, 71])], '${pic}', { type: 'image/png' })]);
    t.value = '${longWords}'; t.dispatchEvent(new Event('input')); c.el.querySelector('.go').click(); }`);
  await until("focusG.active.el.querySelector('.live .hm.user.pending a.att.pic img')");
  assert.equal(await evaluate("focusG.active.el.querySelector('.live .hm.user.pending a.att.pic img').getAttribute('src')"), `/api/file?n=${encodeURIComponent(pic)}`);
  histFeed.push({ role: 'user', text: `${longWords}\n附件：C:/uploads/${pic}`, at: Date.now() });
  await until("!focusG.active.el.querySelector('.live .hm.user.pending')");
  assert.deepEqual(await evaluate("(() => { const b = [...focusG.active.el.querySelectorAll('.hNew .hm.user.long')].at(-1); return [!!b.querySelector(':scope > .atts a.att.pic img'), !b.querySelector('.clip .atts')]; })()"), [true, true]);
  // agy drops some characters pasted into it (×, –, ⚠ reach it as NUL): its record's message without them is the one
  // sent, its grey copy gone
  await evaluate("{ const c = focusG.active, t = c.el.querySelector('.send textarea'); t.value = '⚠ 1366×768，误差 1.2–1.5%'; t.dispatchEvent(new Event('input')); c.el.querySelector('.go').click(); }");
  await until("focusG.active.el.querySelector('.live .hm.user.pending')");
  histFeed.push({ role: 'user', text: '1366768，误差 1.21.5%', at: Date.now() });
  await until("!focusG.active.el.querySelector('.live .hm.user.pending')");
  // other Gemini ones running: going to another account asks first, as a second step of the sheet: each one named (the
  // one switched too), one answering marked (cut short, you tell it to go on); 返回: the sheet as it was, nothing sent.
  // One in a terminal window: said, no second step, nothing sent
  openBodies.length = 0;
  await both("state.gemini = [{ label: 'g1@example.com', on: true }, { label: 'g2@example.com', on: false }]; state.sessions.push({ id: 'GEM9', gem: true, title: 'c', acct: 0, cwd: 'C:/t', at: 1, pid: 9, where: 'pc' })", 'focusG.active.acct = 1; focusG.active.swap()');
  await until("document.querySelector('#swapGo')");
  await evaluate("document.querySelector('#swapGo').click()");
  await until("document.querySelector('#toast').textContent === '电脑终端窗口里还有 Gemini 对话在运行（c）：先在那里结束，才能换到 A2'");
  assert.deepEqual(await evaluate("[!!document.querySelector('#gemGo'), !!document.querySelector('#swapGo')]"), [false, true]);
  await both("state.sessions = state.sessions.filter((x) => x.id !== 'GEM9'); state.sessions.push({ id: 'GEM8', gem: true, title: 'b', acct: 0, cwd: 'C:/t', at: 1, pid: 8, where: 'web', busy: true })");
  await evaluate("document.querySelector('#swapGo').click()");
  await until("document.querySelector('#gemGo')");
  assert.match(await evaluate("document.querySelector('#sheetIn').textContent"), /确认换到 Gemini 账号 A2？[\s\S]*下面 2 个运行中的对话会先关掉，再在 A2 上自动接着开[\s\S]*换好后要你在那个对话里说一声「继续」[\s\S]*返回\s*确认，换到 A2/);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.gemAlong > div')].map((d) => [d.firstChild.textContent === focusG.active.title || d.firstChild.textContent, d.querySelector('.pill')?.textContent ?? ''])").then((l) => l.at(-1)), ['b', '正在回答 · 会被打断']);
  assert.equal(await evaluate("document.querySelectorAll('.gemAlong > div').length"), 2);
  await evaluate("document.querySelector('#gemBack').click()");
  await new Promise((ok) => setTimeout(ok, 300));
  assert.deepEqual([await evaluate("[document.querySelector('#sheet').classList.contains('on'), !!document.querySelector('#swapGo'), !!document.querySelector('#gemGo')].join()"), openBodies.length], ['true,true,false', 0]);
  await evaluate('sheetOff()');
  // 换账号继续 on another Gemini account (its quota on the card): the service asked to end it here and go on there (the
  // other one going along, as confirmed)
  openBodies.length = 0;
  await both("state.gemini = [{ label: 'g1@example.com', on: true }, { label: 'g2@example.com', on: false, windows: [{ k: 'five_hour', pct: 30, reset: '1小时' }] }]", 'focusG.active.acct = 1; focusG.active.swap()');
  await until("document.querySelector('#sheetIn [data-a=\"2\"]')");
  assert.match(await evaluate("document.querySelector('#sheetIn [data-a=\"2\"]').textContent"), /A2 · g2@example\.com\s*额度用了 30%/);
  await evaluate("document.querySelector('#sheetIn [data-a=\"2\"]').click(); document.querySelector('#swapGo').click()");
  await until("document.querySelector('#gemGo')"); // (the second step: nothing sent till 确认)
  assert.equal(openBodies.length, 0);
  await evaluate("document.querySelector('#gemGo').click()");
  const sw = await opened();
  assert.deepEqual([sw?.id, sw?.gem, sw?.swap, sw?.acct, sw?.move], ['GEM1', true, true, 2, true]);
  await both("state.sessions = state.sessions.filter((x) => x.id !== 'GEM8')");
  await until("/已换到 Gemini 账号 A2/.test(document.querySelector('#toast').textContent)");
  await both("Object.assign(state.sessions.find((x) => x.id === 'GEM1'), { acct: 1, pid: 123 })", 'focusG.active.sync()'); // the list: running here, on A2 now (the one on)
  await until('focusG.active.acct === 2');
  // moved along by another one's switch (one Gemini account on at a time): its page told which account, not asking
  await both("Object.assign(state.sessions.find((x) => x.id === 'GEM1'), { acct: 0 })");
  gemRes.write(`event: switched\ndata: ${JSON.stringify({ key: 'moved', acct: 1 })}\n\n`);
  await until("/已换到 Gemini 账号 A1/.test(document.querySelector('#toast').textContent) && focusG.active.acct === 1");
  await both("state.gemini = [{ label: 'g@example.com', on: true }]; Object.assign(state.sessions.find((x) => x.id === 'GEM1'), { acct: 0, pid: null })");
  historyId = 'A'; histFeed = null; termGem = ''; gemRes = null;
  await evaluate('closeConv(focusG.active)');
  assert.ok(openBodies.every((b) => b.live && b.gem), JSON.stringify(openBodies)); // any more: reconnects to it, never a second agy
  openBodies.length = 0;
  // a folder's ＋ asks which first too (GPT there: a Codex account only, the key isn't one); Gemini picked: started at
  // once in that folder, on the account on
  await evaluate("menuAt = 0; listMode = 'dirs'; renderChats(); document.querySelector('#view [data-newin=\"C:/test\"]').click()");
  assert.deepEqual(await evaluate("[document.querySelector('#sheetIn .stitle').textContent, ...[...document.querySelectorAll('#sheetIn [data-k]')].map((b) => `${b.dataset.k}:${b.disabled}`)]"),
    ['在「test」开新对话', 'claude:false', 'gpt:true', 'gem:false']);
  await evaluate("document.querySelector('#sheetIn [data-k=\"gem\"]').click()");
  const fb = await opened();
  assert.deepEqual([fb.dir, fb.acct, fb.gem, await evaluate("document.querySelector('#sheet').classList.contains('on')")], ['C:/test', 1, true, false]);
  await evaluate('closeConv(focusG.active)');
  openBodies.length = 0;
  historyId = null; histFeed = []; // a fresh agy has no record, even if /api/history beats the list
  await evaluate("document.querySelector('[data-new]').click()");
  await evaluate("document.querySelector('[data-k=\"gem\"]').click()");
  assert.equal(await evaluate("[...document.querySelectorAll('#sheetIn [data-a]')].map((b) => b.textContent).join()"), 'A1 · g@example.com');
  await evaluate("{ const i = document.querySelector('#dirIn'); i.value = 'C:/test'; i.dispatchEvent(new Event('input')); document.querySelector('#start').click(); }");
  const nb = await opened();
  assert.deepEqual([nb.dir, nb.acct, nb.gem, nb.id], ['C:/test', 1, true, undefined]);
  await until("focusG.active?.where() === 'pty'");
  assert.equal(await evaluate('focusG.active.id'), null);
  historyId = 'GEM2';
  await both("state.sessions.push({ id: 'GEM2', gem: true, key: 'fixture', title: '新的', acct: 0, cwd: 'C:/test', at: Date.now(), pid: 123, where: 'web' })", 'focusG.active.sync(); drawHere()');
  assert.deepEqual(await evaluate("[focusG.active.id, document.querySelector('#here').textContent.includes('Gemini 账号 A1')]"), ['GEM2', true]);
  await evaluate('closeConv(focusG.active)');
  await both('state.sessions = state.sessions.filter((x) => !x.gem); state.gemini = []', 'renderChats()');
  console.log('browser Gemini ok');
  // GPT (Codex): its status row on its screen, 正在回复 at once (the service's word comes seconds later, none here); the
  // row gone while its answer streams: held still; 停止: not
  const codex = (row) => `\x1b[2J\x1b[H› 写一篇短文\r\n\r\n${row}\r\n\r\n› Ask Codex to do anything\r\n`;
  historyId = 'GPT1'; histFeed = []; termGem = codex('• Working (3s • esc to interrupt)');
  // Restore in the same tick as the session list. An older poll between two CDP calls can remove the fixture's PID.
  await both("state.sessions.push({ id: 'GPT1', gpt: true, title: 'GPT', acct: 0, cwd: 'C:/test', at: Date.now(), pid: 123 })",
    "window.hg = makeConv({ id: 'GPT1', gpt: true }, 'GPT'); addConv(focusG, hg)");
  await until("hg.live === 'busy'");
  assert.match(await evaluate("hg.el.querySelector('.live .busy')?.textContent"), /^GPT 正在回复 · \d+s$/);
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• # 短文'))}\n\n`);
  await new Promise((ok) => setTimeout(ok, 700)); // (its redraw: 200 ms after the screen changes)
  assert.deepEqual(await evaluate("[hg.live, hg.el.querySelector('.go').classList.contains('stop')]"), ['busy', true]);
  await evaluate("hg.el.querySelector('.go').click()");
  await until("hg.live === ''");
  // 停止 with its row still up a moment (Codex not out of it yet): gone, not held again (the hold's 8 s, past until's 5)
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• Working (9s • esc to interrupt)'))}\n\n`);
  await until("hg.live === 'busy'");
  await evaluate("hg.el.querySelector('.go').click()");
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• Working (10s • esc to interrupt)'))}\n\n`);
  await new Promise((ok) => setTimeout(ok, 500)); // (drawn with the row after 停止)
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex(''))}\n\n`);
  await until("hg.live === ''");
  // a message sent while it isn't up yet (its conversation loading, then its plugins' MCP servers starting): Codex holds
  // it till it is, and its bubble says so; GPT 正在启动, not 正在回复
  gemRes.write(`event: data\ndata: ${JSON.stringify('\x1b[2J\x1b[H  Resuming session…\r\n\r\n› 统计一下\r\n\r\n  Waiting for startup  · esc cancel\r\n')}\n\n`);
  await new Promise((ok) => setTimeout(ok, 500));
  await evaluate("{ hg.el.querySelector('.send textarea').value = '统计一下'; hg.el.querySelector('.go').click(); }");
  await until("hg.el.querySelector('.live .hm.user.pending .lab')?.textContent === 'GPT 还在启动，启动完会自动发出'");
  assert.equal(await evaluate("hg.el.querySelector('.live .busy')"), null);
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• Starting MCP servers (1/2): computer-use (2s • esc to interrupt)'))}\n\n`);
  await until("/^GPT 正在启动 · \\d+s$/.test(hg.el.querySelector('.live .busy')?.textContent ?? '')");
  assert.equal(await evaluate("hg.el.querySelector('.live .hm.user.pending .lab')?.textContent"), 'GPT 还在启动，启动完会自动发出');
  // up: the bubble waits as any (its record brings it)
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• Working (1s • esc to interrupt)'))}\n\n`);
  await until("/^GPT 正在回复/.test(hg.el.querySelector('.live .busy')?.textContent ?? '')");
  assert.equal(await evaluate("hg.el.querySelector('.live .hm.user.pending .lab')"), null);
  // its own question (files to edit, as 0.177 draws it in place of its box): a card with what it asks and its options, as
  // Claude's, not 正在回复 (nor 停止: Esc would cancel what it asks); its tab waits; a message isn't typed into it (kept
  // in the box, said why); an option clicked: the arrow keys to it, then Enter. Answered: the card gone, at work again
  const codexAsks = '\x1b[2J\x1b[H' + ['› 改个文件', '', '• Added a.txt (+1 -0)', '', '  Would you like to make the following edits?', '', '  Description: Apply proposed file edits', '', '',
    '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for these files (a)", '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\r\n');
  gemRes.write(`event: data\ndata: ${JSON.stringify(codexAsks)}\n\n`);
  await until("hg.live === 'ask' && !!hg.el.querySelector('.live .ask .pick')");
  assert.deepEqual(await evaluate("[hg.el.querySelector('.live .ask .q').textContent, [...hg.el.querySelectorAll('.live .ask .pick')].map((b) => b.textContent), !!hg.el.querySelector('.live .busy'), hg.el.querySelector('.go').classList.contains('stop'), !!hg.g.strip.querySelector('.tab.on .x.ask')]"),
    ['Would you like to make the following edits?\nDescription: Apply proposed file edits', ['1Yes, proceed', "2Yes, and don't ask again for these files", '3No, and tell Codex what to do differently'], false, false, true]);
  inputs.length = 0;
  await evaluate("{ const t = hg.el.querySelector('.send textarea'); t.value = '先别改'; t.dispatchEvent(new Event('input')); hg.el.querySelector('.go').click(); }");
  await until("/GPT 在等你先在上面选一项/.test(document.querySelector('#toast').textContent)");
  assert.deepEqual([inputs, await evaluate("hg.el.querySelector('.send textarea').value")], [[], '先别改']);
  await evaluate("{ const t = hg.el.querySelector('.send textarea'); t.value = ''; t.dispatchEvent(new Event('input')); hg.el.querySelector('.live .ask [data-pick=\"2\"]').click(); }");
  for (let i = 0; i < 60 && inputs.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inputs, ['\x1b[B', '\r']);
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• Working (2s • esc to interrupt)'))}\n\n`);
  await until("hg.live === 'busy' && !hg.el.querySelector('.live .ask')");
  // a question of its own (request_user_input_async), it sleeping till you answer: the service says it waits (its
  // record), its screen still at work. Not 正在回复 (nor 停止), a line saying so, its tab waits; the answer sent as any
  // message: at work again at once (the service sees it seconds later)
  histFeed = [{ role: 'user', text: '统计一下', at: Date.now() }]; await until("!hg.el.querySelector('.live .hm.user.pending')"); // (the one sent above, in)
  await both("Object.assign(state.sessions.find((x) => x.id === 'GPT1'), { wait: true, busy: false })");
  gemRes.write(`event: data\ndata: ${JSON.stringify(codex('• Working (3m 2s • esc to interrupt)'))}\n\n`);
  await until("hg.live === 'ask'");
  assert.deepEqual(await evaluate("[hg.el.querySelector('.live .busy')?.textContent, hg.el.querySelector('.live .busy.still') != null, hg.el.querySelector('.go').classList.contains('stop'), !!hg.g.strip.querySelector('.tab.on .x.ask'), !!hg.g.strip.querySelector('.tab.on .spin')]"),
    ['GPT 在等你回答上面的问题，直接回复就行', true, false, true, false]);
  inputs.length = 0;
  await evaluate("{ const t = hg.el.querySelector('.send textarea'); t.value = '先做甲'; t.dispatchEvent(new Event('input')); hg.el.querySelector('.go').click(); }");
  await until("hg.live === 'busy'");
  for (let i = 0; i < 60 && inputs.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(inputs, ['\x1b[200~先做甲\x1b[201~', '\r']);
  await both("delete state.sessions.find((x) => x.id === 'GPT1').wait");
  await evaluate("closeConv(hg); document.querySelector('#toast').style.display = 'none'"); await both("state.sessions = state.sessions.filter((x) => x.id !== 'GPT1')"); // (its note off the page: the next test points where it sits)
  historyId = 'A'; histFeed = null; termGem = ''; gemRes = null;
  console.log('browser GPT 正在回复 ok');
  // a picture clicked: big in the middle of the page (no new tab), Esc puts it away; Ctrl+click left to the browser
  assert.equal(await evaluate(`(() => { const src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', a = document.createElement('a');
    a.className = 'hm img'; a.href = src; a.target = '_blank'; a.innerHTML = '<img alt="">'; document.body.append(a);
    let ctrlLeft = null; a.addEventListener('click', (e) => { if (e.ctrlKey) { ctrlLeft = !e.defaultPrevented; e.preventDefault(); } });
    a.querySelector('img').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const z = document.querySelector('#zoom'), up = !z.hidden && z.querySelector('img').getAttribute('src') === src && document.activeElement === z;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); const gone = z.hidden;
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); const stayed = z.hidden;
    a.remove(); return [up, gone, stayed, ctrlLeft].join(' | '); })()`), 'true | true | true | true');
  console.log('browser picture shown big ok');
  // / in a conversation's box: its commands, asked for once; those beginning with what's typed first, then those with it
  // inside; ↓ and Tab take one (its name and a space); Enter takes the one chosen, not sent; Esc leaves the list; a GPT
  // one's box: none
  assert.equal(await evaluate(`(async () => {
    const c = makeConv({ id: 'A' }, 'Test conversation'); addConv(focusG, c);
    const box = c.el.querySelector('.send textarea'), list = c.el.querySelector('.slash'), wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const type = async (v) => { box.value = v; box.dispatchEvent(new Event('input')); await wait(200); };
    const key = (k) => box.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const names = () => list.hidden ? 'hidden' : [...list.querySelectorAll('b')].map((b) => b.textContent).join(' ');
    const out = [];
    box.focus(); await type('/us'); out.push(names());
    key('ArrowDown'); key('Tab'); out.push(JSON.stringify(box.value), names());
    await type('/cle'); key('Enter'); out.push(JSON.stringify(box.value));
    await type('/s'); key('Escape'); out.push(names());
    box.blur(); await type('/pon'); out.push(names()); // a draft put back, the box not typed in: no list
    closeConv(c);
    return out.join(' | '); })()`), '/usage /usage-credits /status | "/usage-credits " | hidden | "/clear " | hidden | hidden');
  // a Mac's: what Claude Code lists on that Mac, its skills too (a command found by another name: /reset is /clear), a line
  // while it's read there (the first time a few seconds); a GPT one's: a line saying why, not asked for
  historyId = 'M';
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = [];
    const m = makeConv({ id: 'M', mac: 'la-a1' }, 'Mac'); addConv(focusG, m); await wait(300);
    const mb = m.el.querySelector('.send textarea'); mb.focus(); mb.value = '/re'; mb.dispatchEvent(new Event('input')); out.push(m.el.querySelector('.slash').textContent); await wait(200);
    out.push(m.el.querySelector('.slash').textContent); mb.value = '/ma'; mb.dispatchEvent(new Event('input')); out.push(m.el.querySelector('.slash').textContent); closeConv(m);
    const g = makeConv({ id: 'G', gpt: true }, 'GPT'); addConv(focusG, g);
    const gb = g.el.querySelector('.send textarea'); gb.focus(); gb.value = '/'; gb.dispatchEvent(new Event('input')); await wait(200);
    out.push(g.el.querySelector('.slash').hidden ? 'hidden' : g.el.querySelector('.slash').textContent); closeConv(g);
    return out.join(' | '); })()`), '正在从 Mac 读命令和技能…（第一次要几秒） | /clear[name]Start anew | /maintain-formal-verification-skilla Mac skill | GPT（Codex）对话的命令这里列不出，可以直接打完整的命令');
  historyId = 'A';
  // A asked once (its list kept), the Mac's asked, the GPT one's not. (Not M's count: a tab left open by the tests before
  // takes M's record too, as the stand-in service gives every record that id, and may ask for itself)
  assert.ok(cmdAsks.filter((x) => x === 'A').length === 1 && cmdAsks.includes('M') && !cmdAsks.includes('G'), JSON.stringify(cmdAsks));
  console.log('browser / commands ok');
  // 预览: a path of this PC in a reply's code is a link (its name; other code isn't); it opens in a pane beside the
  // conversation, a tab each: a folder lists its folders and files, a file of it opens in a tab of its own (an Office one
  // says it's being made a PDF), the tabs before kept as they were; ← one up in the tab; one not there or a service before
  // 预览 say so, one the browser can't show offers its download; × closes a tab, the last one the pane; Esc leaves it
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), d = document.createElement('div'); d.className = 'hm claude';
    d.innerHTML = md('看 \\\`D:\\\\figs\\\` 和 \\\`npm i\\\`'); document.body.append(d);
    const out = [d.querySelectorAll('a.peek').length, d.querySelector('a.peek').textContent, d.querySelector('code').textContent];
    d.querySelector('a.peek').click(); await wait(300);
    const pv = document.querySelector('#peek'), on = () => pv.querySelector('.pvBody:not([hidden])');
    const rows = () => [...on().querySelectorAll('.pvRow span')].map((s) => s.textContent).join(','), tabs = () => [...pv.querySelectorAll('.pvTab span')].map((s) => s.textContent).join(',');
    const open = async (n) => { [...on().querySelectorAll('.pvRow')].find((r) => r.textContent === n).click(); await wait(300); };
    out.push(!pv.hidden && !document.querySelector('#pvSash').hidden, tabs(), rows());
    const dl = pv.querySelector('[data-pv=dl]'); out.push(dl.hidden); // a folder: nothing to download
    await open('图7.pptx'); out.push(tabs(), on().querySelector('.pvWait')?.textContent ?? 'loaded', decodeURIComponent(on().querySelector('iframe').getAttribute('src')));
    out.push(dl.hidden, decodeURIComponent(dl.getAttribute('href')), dl.getAttribute('download')); // shown as its PDF, downloaded as itself
    const deck = on(); pv.querySelector('[data-pvt="0"]').click(); await wait(100); out.push(rows(), deck.isConnected && !!deck.querySelector('iframe'));
    pv.querySelector('[data-pvt="1"]').click(); pv.querySelector('[data-pv=up]').click(); await wait(300); out.push(tabs(), rows());
    pv.querySelector('[data-pvt="0"]').click(); await open('x.exe'); out.push(!!on().querySelector('.pvWait a[download]'));
    preview('D:\\\\figs\\\\a.png'); await wait(300); out.push(on().querySelector('.pvMedia')?.tagName); // a picture in the pane itself, fitted to it
    preview('D:\\\\figs\\\\missing.png'); await wait(300); out.push(on().querySelector('.pvWait').textContent);
    preview('D:\\\\figs\\\\oldsvc.png'); await wait(300); out.push(on().querySelector('.pvWait').textContent);
    pv.querySelector('.pvTab.on .x').click(); out.push(tabs());
    // Esc: a phone's pane (it covers the page) closes, a computer's stays (there Esc stops Claude); ✕ closes them all
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); out.push(pv.hidden === NARROW.matches);
    if (!pv.hidden) pv.querySelector('[data-pv=close]').click(); out.push(pv.hidden, document.querySelector('#pvSash').hidden, tabs() || 'none');
    d.remove(); return out.join(' | '); })()`),
    '1 | figs | npm i | true | figs | old,图7.pptx,a.png,x.exe | true | figs,图7.pptx | 正在用 PowerPoint 转成 PDF…（第一次要几秒） | /api/peek/图7.pptx?path=D:\\figs\\图7.pptx'
    + ' | false | /api/peek/图7.pptx?path=D:\\figs\\图7.pptx&raw=1 | 图7.pptx'
    + ' | old,图7.pptx,a.png,x.exe | true | figs,figs | old,图7.pptx,a.png,x.exe | true | IMG | 没有这个文件：D:\\figs\\missing.png | 预览要等网页服务重启后才能用'
    + ' | figs,figs,x.exe,a.png,missing.png | true | true | true | none');
  console.log('browser 预览 ok');
  // 提示: the page's own card, never the browser's: over a hinted thing inside another, neither keeps its title while the
  // mouse is there (the browser would show the outer one), the card says the inner's; a click takes the card away and
  // the titles stay aside till the mouse leaves; drawn anew under the mouse while the card waits, it comes all the same
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), d = document.createElement('div');
    d.title = '外面'; d.innerHTML = '<span title="里面">x</span>'; d.style.cssText = 'position:fixed;left:300px;top:300px;padding:20px'; document.body.append(d);
    const tip = document.querySelector('#tip'), ev = (t, el, rel) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, relatedTarget: rel ?? null, clientX: 320, clientY: 320 }));
    const titled = () => [d, d.firstChild].filter((e) => e.hasAttribute('title')).length, card = () => tip.classList.contains('show') && tip.textContent, out = [];
    ev('mouseover', d.firstChild); await wait(600); out.push(card(), titled());
    ev('mousedown', d.firstChild); out.push(card(), titled());
    ev('mouseout', d.firstChild, document.body); out.push(titled());
    ev('mouseover', d.firstChild); await wait(200); d.innerHTML = '<span title="里面">x</span>'; ev('mouseover', d.firstChild); await wait(400); out.push(card());
    ev('mouseout', d.firstChild, document.body); out.push(titled()); d.remove();
    return out.join(' | '); })()`), '里面 | 0 | false | 0 | 2 | 里面 | 2');
  console.log('browser hints ok');

  // --- a computer's window again (the phone's above), and a real mouse: a button hidden by its style takes no click
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await new Promise((r) => setTimeout(r, 200));
  const click = async ([x, y]) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }); };
  const at = (sel) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const pvTabs = () => evaluate("[...document.querySelectorAll('#peek .pvTab span')].map((s) => s.textContent).join(',') + (document.querySelector('#peek').classList.contains('min') ? ' min' : '')");
  // 预览's tabs: each its own × to a mouse (the shown one's, another's on hover), a middle click too; 收起: a strip of their
  // marks (the sash gone), a mark's × on hover closing it there, a mark clicked or a path opened bringing the pane back
  await evaluate("preview('D:\\\\figs'); preview('D:\\\\figs\\\\a.png')"); await new Promise((r) => setTimeout(r, 300));
  await click(await at('#peek .pvTab.on .x')); assert.equal(await pvTabs(), 'figs');
  await evaluate("preview('D:\\\\figs\\\\a.png')"); await click(await at('#peek [data-pvt="0"] .x')); assert.equal(await pvTabs(), 'a.png');
  await evaluate("preview('D:\\\\figs'); window.pvCloseButton = document.querySelector('#peek [data-pvx]')");
  await click(await at('#peek [data-pv=min]'));
  await until('pv.on.dir');
  assert.ok(await evaluate('pvCloseButton.isConnected')); // loading a folder must not replace a button mid-click
  assert.equal(await evaluate("[document.querySelector('#peek').offsetWidth < 60, document.querySelector('#pvSash').hidden].join()"), 'true,true');
  assert.equal(await pvTabs(), 'a.png,figs min');
  await click(await at('#peek [data-pvt="0"] .x')); assert.equal(await pvTabs(), 'figs min');
  await click(await at('#peek [data-pvt="0"]')); assert.equal(await pvTabs(), 'figs');
  await click(await at('#peek [data-pv=min]')); await evaluate("preview('D:\\\\figs\\\\a.png')"); assert.equal(await pvTabs(), 'figs,a.png');
  await evaluate("document.querySelector('#peek [data-pvt=\"0\"]').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))"); assert.equal(await pvTabs(), 'a.png');
  await click(await at('#peek [data-pv=close]')); assert.equal(await evaluate("document.querySelector('#peek').hidden"), true);
  console.log('browser 预览 tabs closed one by one, 收起 ok');
  // 收起这一栏: a column a strip of its tabs' marks, its conversation asleep (not among those looked at: the mock's record names any one A, so by which), the focus on the
  // other; kept over a reload; its mark clicked opens it at that one (its terminal sized again); the last open column
  // closed, the strip opens
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = [];
    for (const c of allConvs()) closeConv(c);
    const a = makeConv({ id: 'A' }, 'A'); addConv(focusG, a); const g1 = focusG; split(g1); const g2 = focusG, b = makeConv({ id: 'B' }, 'B'); addConv(g2, b); await wait(100);
    const btn = (g) => g.el.querySelector('.fold'), real = window.fetch; let rs = 0;
    window.fetch = (u, o) => { if (String(u).includes('/api/resize')) rs++; return real(u, o); };
    a.el.querySelector('[data-v=term]').click(); await wait(500);
    out.push(groups.length, btn(g1).hidden, btn(g2).hidden);
    rs = 0; btn(g1).click(); await wait(400);
    out.push(g1.min, g1.el.offsetWidth < 60, a.el.classList.contains('on'), shownConvs().map((c) => (c === a ? 'a' : c === b ? 'b' : '?')).join(), focusG === g2, btn(g2).hidden, btn(g1).title,
      JSON.parse(localStorage.getItem('cm-layout')).groups.map((x) => !!x.min).join());
    // its terminal not sized from here meanwhile; the strip: a spinner while it answers (by the list: it's asleep), a dot
    // when it answered or asks, left unread (the mouse in the strip reads nothing)
    const sA = state.sessions.find((x) => x.id === a.id); sA.busy = true; drawTabs(g1); out.push(rs, !!g1.strip.querySelector('.spin')); sA.busy = false;
    state.notes = [{ id: a.id, kind: 'ask', at: 1, by: 'you' }]; drawTabs(g1); const x = g1.strip.querySelector('.x');
    out.push(x.className, getComputedStyle(x).visibility, getComputedStyle(x, '::after').display); readShown(g1); out.push(state.notes.length); state.notes = []; drawTabs(g1);
    g1.strip.querySelector('[data-i="0"]').click(); await wait(400);
    out.push(g1.min, a.el.classList.contains('on'), shownConvs().map((c) => (c === a ? 'a' : c === b ? 'b' : '?')).join(), focusG === g1, rs > 0);
    a.el.querySelector('[data-v=hist]').click(); window.fetch = real;
    btn(g1).click(); closeConv(b); await wait(100);
    out.push(groups.length, g1.min, a.el.classList.contains('on'));
    // shown, its screen idle while the list says it's at it (its teammates working): its tab still turns
    // (its row found again: the page reads its list every few seconds, and the one found before the waits above may be out of it)
    const sNow = state.sessions.find((x) => x.id === a.id);
    a.live = ''; sNow.busy = true; drawTabs(g1); out.push(a.started, !!g1.strip.querySelector('.tab.on .spin')); sNow.busy = false; drawTabs(g1);
    closeConv(a); return out.join(' | '); })()`),
    '2 | false | false | true | true | false | b | true | true | 展开这一栏 | true,false | 0 | true | x ask | visible | block | 1 | false | true | a,b | true | true | 1 | false | true | true | true');
  console.log('browser 收起这一栏 ok');
  // 项目's 展开: its conversations the tabs of one column, as its card lists them (one not open yet a tab behind, nothing
  // started), the one you were on still shown; every other open tab in a column beside it, collapsed. Its mark there brings
  // that column back; 展开 again from there: the 项目's first shown. An empty 项目: no 展开
  historyId = undefined; // (the fake's record names no one here: each pane keeps its own id)
  await both("state.sessions.push({ id: 'PA', title: 'paper a', acct: 0, cwd: 'F:/other', at: Date.now() - 5000, pid: null }, { id: 'PB', title: 'paper b', acct: 0, cwd: 'F:/other', at: Date.now() - 9000, pid: null })");
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = [], cols = () => groups.map((g) => g.tabs.map((c) => c.id).join('+') + (g.min ? ' min' : '')).join(' / ');
    for (const c of allConvs()) closeConv(c);
    await projPost({ op: 'new', name: '论文' }); await projPost({ op: 'new', name: '空的' }); await load();
    const [p, none] = state.projects.slice(-2).map((x) => x.id); await projPost({ op: 'add', id: p, conv: ['PB', 'PA'] }); await load();
    const a = makeConv({ id: 'A' }, 'A'); addConv(focusG, a); split(focusG); const b = makeConv({ id: 'PB' }, 'paper b'); addConv(focusG, b); await wait(100);
    const btn = () => document.querySelector('#view [data-pshow="' + p + '"]');
    menuAt = 0; side = 'chats'; listMode = 'proj'; folded.delete('p:' + p); renderChats();
    out.push(cols(), !!document.querySelector('#view [data-pshow="' + none + '"]'));
    btn().click(); await wait(300);
    out.push(cols(), focusG === groups[0], focusG.active === b, b.el.classList.contains('on'), a.el.classList.contains('on'), groups[1].el.offsetWidth < 60,
      convOf('PA')?.started, document.querySelector('#view [data-sec="p:' + p + '"]').open, JSON.parse(localStorage.getItem('cm-layout')).groups.map((x) => x.tabs.join('+') + (x.min ? ' min' : '')).join(' / '));
    groups[1].strip.querySelector('[data-i="0"]').click(); await wait(300); out.push(cols(), focusG.active === a);
    menuAt = 0; btn().click(); await wait(300); out.push(cols(), focusG.active.id, a.el.classList.contains('on'));
    for (const c of allConvs()) closeConv(c); await projPost({ op: 'drop', id: p }); await projPost({ op: 'drop', id: none }); listMode = 'dirs'; await load();
    out.push(groups.length); return out.join(' | '); })()`),
    'A / PB | false | PA+PB / A min | true | true | true | false | true | false | true | PA+PB / A min | PA+PB / A | true | PA+PB / A min | PA | false | 1');
  await both("state.sessions = state.sessions.filter((x) => !/^P[AB]$/.test(x.id))", 'renderChats()');
  console.log('browser 项目 展开 ok');
  // 关闭这一栏的全部标签: a column's button (not an empty column's; a collapsed one's too) closes its tabs, the shown one
  // last (one behind, never shown, isn't started on the way), what they notified left unread; the column goes with them
  // while another is left
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = [], shut = (g) => g.el.querySelector('.shut'), vis = (g) => getComputedStyle(shut(g)).display !== 'none';
    for (const c of allConvs()) closeConv(c);
    out.push(vis(focusG));
    const a = makeConv({ id: 'A' }, 'A'); addConv(focusG, a); const g1 = focusG; split(g1); const g2 = focusG, b = makeConv({ id: 'B1' }, 'B1'); addConv(g2, b);
    const c = makeConv({ id: 'B2', acct: 1 }, 'B2'); c.g = g2; g2.tabs.push(c); g2.body.append(c.el); drawTabs(g2); await wait(100);
    out.push(vis(g1), vis(g2)); fold(g1, true); out.push(vis(g1), shut(g1).offsetTop < g1.strip.offsetTop); fold(g1, false); focusGroup(g2);
    state.notes = [{ id: 'B2', kind: 'done', at: 1, by: 'you' }];
    shut(g2).click(); // closeAll is synchronous. The next state poll replaces the browser-only notification fixture.
    out.push(groups.length, focusG === g1, allConvs().length, b.closed, c.closed, c.started, state.notes.length); state.notes = [];
    shut(g1).click(); await wait(200);
    out.push(groups.length, allConvs().length, a.closed, vis(g1)); return out.join(' | '); })()`),
    'false | true | true | true | true | 1 | true | 1 | true | true | false | 1 | 1 | 0 | true | false');
  historyId = 'A';
  console.log('browser 关闭全部标签 ok');
  // a conversation's folder: a button (no account, nor where it runs); the mouse on it, what's in it (a folder gone into,
  // ← back; a file opened in 预览), gone when the mouse leaves; clicked, the folder in 预览. A Mac's own folder: its name
  const move = async ([x, y]) => { await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }); };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const popRows = "(() => { const p = document.querySelector('.dirPop'); return p.hidden ? 'hidden' : [...p.querySelectorAll('.pvRow span')].map((s) => s.textContent).join(','); })()";
  const rowAt = (n) => evaluate(`(() => { const r = [...document.querySelectorAll('.dirPop .pvRow')].find((x) => x.textContent === ${JSON.stringify(n)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  assert.equal(await evaluate("(async () => { window.fa = makeConv({ id: 'A' }, 'A'); addConv(focusG, fa); await new Promise((ok) => setTimeout(ok, 200)); return fa.el.querySelector('.path').textContent; })()"), 'test');
  await move(await at('.pane.on button.dirBtn')); await pause(450);
  assert.equal(await evaluate(popRows), 'sub,a.png,b.md'); assert.equal(await evaluate("document.querySelector('.dpHead').textContent"), 'C:/test');
  await click(await rowAt('sub')); await pause(150); assert.equal(await evaluate(popRows), 'c.txt');
  await click(await at('.dirPop [data-dpup]')); await pause(150); assert.equal(await evaluate(popRows), 'sub,a.png,b.md');
  await click(await rowAt('a.png')); await pause(150); assert.equal(await evaluate(popRows), 'hidden'); assert.equal(await pvTabs(), 'a.png');
  await move(await at('.pane.on button.dirBtn')); await pause(450); assert.equal(await evaluate(popRows), 'sub,a.png,b.md');
  await move(await at('.pane.on .msgs')); await pause(450); assert.equal(await evaluate(popRows), 'hidden');
  await click(await at('.pane.on button.dirBtn')); await pause(300); assert.equal(await evaluate(popRows), 'hidden'); assert.equal(await pvTabs(), 'a.png,test');
  assert.equal(await evaluate(`(() => { document.querySelector('#peek [data-pv=close]').click(); closeConv(fa);
    const m = makeConv({ dir: '/Users/me/x', acct: 1 }, 'm'); m.sync(); const s = m.el.querySelector('.dirBtn'), r = [s.tagName, s.title, s.textContent].join(' | '); m.close(); return r; })()`), 'SPAN | /Users/me/x | x');
  console.log('browser folder button ok');
  // 右键 a path (a computer's): Codex's menu; 在电脑上打开 asks the service and says its words (one before it: restart it),
  // 下载 the file itself, the path and a text file's words copied; a folder's menu (a link's, 预览's tab) its own
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = [], real = window.fetch, shell = [], d = document.createElement('div'); d.className = 'hm claude';
    window.fetch = async (u, o) => { u = String(u);
      if (u === '/api/shell') { shell.push(JSON.parse(o.body).how); return shell.length === 1 ? new Response('{"said":"run.bat 是程序或脚本"}') : new Response('{"err":"没有这个地址"}', { status: 404 }); }
      if (u.includes('x.md') && u.includes('warm=1')) return new Response('{"type":"text/plain; charset=utf-8"}');
      if (u.includes('x.md')) return new Response('第一行\\n第二行');
      return real(u, o); };
    d.innerHTML = peekLink('D:\\\\a\\\\x.md') + peekLink('D:\\\\a'); document.body.append(d);
    const [f, fo] = d.querySelectorAll('a.peek'), menu = document.querySelector('#cmenu'), toastNow = () => document.querySelector('#toast').textContent;
    const ctx = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    const items = () => [...menu.querySelectorAll('button')].map((b) => b.dataset.m).join(), pick = async (k) => { menu.querySelector('[data-m=' + k + ']').click(); await wait(80); };
    out.push(+getComputedStyle(menu).zIndex > +getComputedStyle(document.querySelector('.dirPop')).zIndex); // (opened on the folder button's rows: over them)
    out.push(ctx(f), menu.hidden, items(), !!menu.querySelector('.msep'), !!menu.querySelector('[data-m=open] small'));
    await pick('open'); out.push(toastNow());
    ctx(f); await pick('reveal'); out.push(shell.join(), toastNow());
    ctx(f); await pick('copy'); out.push(window.copied);
    ctx(f); await pick('text'); out.push(window.copied);
    const ac = HTMLAnchorElement.prototype.click; let dl = null; HTMLAnchorElement.prototype.click = function () { dl = [decodeURIComponent(this.getAttribute('href')), this.download]; };
    ctx(f); await pick('dl'); HTMLAnchorElement.prototype.click = ac; out.push(...dl);
    ctx(fo); out.push(items()); menu.hidden = true;
    window.fetch = real; preview('D:\\\\figs'); await wait(300); ctx(document.querySelector('#peek [data-pvt="0"]')); out.push(items()); menu.hidden = true;
    document.querySelector('#peek [data-pv=close]').click(); d.remove(); return out.join(' | '); })()`),
    'true | false | false | pv,open,with,reveal,dl,copy,text | true | false | run.bat 是程序或脚本 | open,reveal | 这一项要等网页服务重启后才能用 | D:\\a\\x.md | 第一行\n第二行'
    + ' | /api/peek/x.md?path=D:\\a\\x.md&raw=1 | x.md | pv,open,copy | pv,open,copy');
  console.log('browser 右键 a path ok');
  // a text file in 预览: numbered lines in its language's colors (a string over two lines colored on both), not wrapped
  // till 换行; MATLAB's .m, in GBK too (右键's 复制文件内容 as well), PowerShell's UTF-16; a Markdown one as a reply shows
  // it, 源码 as written; 复制 the whole file
  assert.equal(await evaluate(`(async () => {
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = [], real = window.fetch, enc = (s) => new TextEncoder().encode(s);
    const files = { 'a.py': enc('import os\\n# 注释\\ns = """多\\n行"""\\n'), 'g.m': new Uint8Array([37, 32, 0xd6, 0xd0, 0xce, 0xc4, 10, 120, 32, 61, 32, 49, 59]), 'r.md': enc('# 标题\\n\\n正文\\n'), 'u.ps1': new Uint8Array([0xff, 0xfe, ...[...'Get-Date'].flatMap((c) => [c.charCodeAt(0), 0])]) };
    window.fetch = async (u, o) => { u = String(u); const f = /\\/api\\/peek\\/([^?]+)/.exec(u)?.[1];
      if (!files[f]) return real(u, o);
      return u.includes('warm=1') ? new Response('{"type":"text/plain; charset=utf-8"}') : new Response(files[f]); };
    const body = () => document.querySelector('#peek .pvBody:not([hidden])'), btn = (k) => document.querySelector('#peek [data-pv=' + k + ']');
    const shown = () => ['copy', 'src', 'wrap'].filter((k) => !btn(k).hidden).join('+'), code = () => body().querySelector('.pvCode');
    preview('C:\\\\code\\\\a.py'); await wait(300);
    const ls = body().querySelectorAll('.pvCode .l');
    out.push(ls.length, !!ls[0].querySelector('.hljs-keyword'), ls[1].querySelector('.hljs-comment')?.textContent, ls[2].querySelector('.hljs-string')?.textContent,
      ls[3].querySelector('.hljs-string')?.textContent, code().classList.contains('wrap'), getComputedStyle(ls[0]).whiteSpace, shown());
    btn('wrap').click(); out.push(code().classList.contains('wrap'), btn('wrap').classList.contains('on'), getComputedStyle(ls[0]).whiteSpace);
    btn('copy').click(); await wait(50); out.push(window.copied === new TextDecoder().decode(files['a.py']));
    preview('C:\\\\code\\\\g.m'); await wait(300); out.push(body().querySelector('.hljs-comment')?.textContent, body().querySelectorAll('.l').length);
    await fileAct('text', { p: 'C:\\\\code\\\\g.m' }); out.push(JSON.stringify(window.copied));
    preview('C:\\\\code\\\\u.ps1'); await wait(300); out.push(body().textContent);
    preview('C:\\\\code\\\\r.md'); await wait(300); out.push(body().querySelector('.pvMd b.h')?.textContent, shown());
    btn('src').click(); out.push(body().querySelectorAll('.pvCode .l').length, btn('src').classList.contains('on'), shown());
    window.fetch = real; btn('close').click(); return out.join(' | '); })()`),
    '4 | true | # 注释 | """多 | 行""" | false | pre | copy+wrap | true | true | pre-wrap | true | % 中文 | 2 | "% 中文\\nx = 1;" | Get-Date | 标题 | copy+src | 3 | true | copy+src+wrap');
  console.log('browser 预览 code ok');
  // the service's state: an answer back after a newer one's is dropped (a name changed since came back as it was); while
  // one is out, the 5 s look doesn't ask again
  {
    const a = state.sessions.find((s) => s.id === 'A'), was = a.title;
    let answer; stateHold = new Promise((r) => (answer = r));
    await evaluate('window.oldLook = load(); 0'); // asked first, answered last
    for (let i = 0; i < 100 && !stateHeld; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(stateHeld, 'the first look held');
    a.title = '刚改的名字';
    assert.equal(await evaluate('load()'), '');
    assert.equal(await evaluate("state.sessions.find((s) => s.id === 'A').title"), '刚改的名字');
    answer(); assert.equal(await evaluate('window.oldLook'), '');
    assert.equal(await evaluate("state.sessions.find((s) => s.id === 'A').title"), '刚改的名字');
    assert.equal(await evaluate('loadsOut'), 0);
    a.title = was; await evaluate('load()');
  }
  console.log('browser 状态 新旧 ok');
  state.warnings = ['Gemini 需要内置 SQLite']; await evaluate('load()');
  assert.equal(await evaluate("document.querySelector('#toast').textContent"), state.warnings[0]);
  delete state.warnings;
  // 设置's 重启网页服务: asked once you say yes; the service still here when it ended (it failed): why; a new one answering
  // (another up): the page reloaded. Last, as the reload starts the page anew
  state.up = 1; await evaluate('load()');
  const tap = "window.confirm = () => true; document.querySelector('#gear').click(); document.querySelector('[data-restart]').click()";
  await evaluate(tap); await until('rstFrom === 1'); assert.equal(restarts, 1);
  state.restartErr = '旧的网页服务 15 秒还没退出'; await evaluate('load()');
  assert.deepEqual(await evaluate("[rstFrom, document.querySelector('#toast').textContent]"), [null, '重启没成功：旧的网页服务 15 秒还没退出']);
  state.restartErr = null; await evaluate(tap); await until('rstFrom === 1'); assert.equal(restarts, 2);
  await evaluate('window.before = 1'); state.up = 2;
  let anew = false; // the old page's context goes as it reloads: an evaluate then throws
  for (let i = 0; i < 200 && !anew; i++) { try { anew = await evaluate("!window.before && document.readyState === 'complete'"); } catch {} if (!anew) await new Promise((r) => setTimeout(r, 50)); }
  assert.ok(anew, 'reloaded');
  console.log('browser 重启网页服务 ok');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => {
  if (socket?.readyState === WebSocket.OPEN) { await call('Browser.close').catch(() => {}); socket.close(); }
  // Let Chromium release the profile on Windows. Killing it right after Browser.close can leave worker files locked.
  if (proc?.exitCode === null && proc.signalCode === null) {
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    const wait = () => Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
    await wait();
    if (proc.exitCode === null && proc.signalCode === null) { proc.kill(); await wait(); }
  }
  for (const p of pending.values()) p.reject(Error('Browser closed')); pending.clear();
  server.closeAllConnections(); server.close();
  const cleanup = path.resolve(profile);
  if (path.dirname(cleanup) !== path.resolve(os.tmpdir()) || !path.basename(cleanup).startsWith('cm-browser-test-')) throw Error('Unexpected test profile path');
  fs.rmSync(cleanup, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
