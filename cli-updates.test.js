'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCliUpdates } = require('./cli-updates');

const programs = { codex: { file: 'node', pre: ['codex.js'], env: { CODEX_MANAGED_BY_NPM: '1' } }, agy: { file: 'agy' }, claude: { file: 'claude' } };
const out = (stdout) => ({ status: 0, stdout });
test('checks share work, read the service launchers and use the selected Claude Code channel and agy platform', async () => {
  const calls = [], urls = [];
  let channel = 'stable';
  const versions = createCliUpdates({
    programs, settings: () => ({ autoUpdatesChannel: channel }), platform: 'win32', arch: 'arm64',
    run: async (file, args, opts) => {
      calls.push([file, args, opts.env.CODEX_MANAGED_BY_NPM, opts.env.DISABLE_AUTOUPDATER, opts.timeout]);
      return out({ node: 'codex-cli 0.99.9\r\n', agy: '1.6.4\n', claude: '2.1.354 (Claude Code)' }[file]);
    },
    request: async (url, options) => {
      urls.push([url, options.redirect, !!options.signal]);
      return url.includes('claude.ai') ? new Response(channel === 'stable' ? '2.1.352' : '2.1.355\n')
        : Response.json({ version: url.includes('npmjs') ? '0.100.0' : '1.6.4', url: 'https://not-an-update.invalid' });
    },
  });
  assert.deepEqual(versions.state(), { at: 0, items: [], checking: false });
  const first = versions.check();
  assert.equal(versions.state().checking, true);
  assert.equal(versions.check(), first);
  const result = await first;
  assert.deepEqual(result.items, [
    { id: 'codex', version: '0.99.9', latest: '0.100.0', status: 'available' },
    { id: 'agy', version: '1.6.4', latest: '1.6.4', status: 'current' },
    { id: 'claude', version: '2.1.354', latest: '2.1.352', channel: 'stable', status: 'ahead' },
  ]);
  assert.deepEqual(calls.map(([file, args]) => [file, args]), [['node', ['codex.js', '--version']], ['agy', ['--version']], ['claude', ['--version']]]);
  assert.equal(calls[0][2], '1');
  assert.ok(calls.every(([, , , disabled, timeout]) => disabled === '1' && timeout <= 5000));
  assert.ok(urls.every(([, redirect, timed]) => redirect === 'error' && timed));
  assert.equal(urls[0][0], 'https://registry.npmjs.org/@openai%2fcodex/latest');
  assert.match(urls[1][0], /\/manifests\/windows_arm64\.json$/);
  assert.equal(urls[2][0], 'https://downloads.claude.ai/claude-code-releases/stable');
  assert.deepEqual(versions.state(), result);
  assert.ok(result.at > 0 && !result.checking);
  channel = 'latest';
  assert.equal((await versions.check()).items[2].status, 'available');
  assert.equal(urls.at(-1)[0], 'https://downloads.claude.ai/claude-code-releases/latest');
});

test('missing, broken and unreachable tools stay distinct without disclosing paths or CLI output', async () => {
  const urls = [];
  const versions = createCliUpdates({
    programs: { ...programs, agy: { file: null } }, settings: () => null,
    run: async (file) => file === 'node' ? { status: 1, stdout: '0.1.1', stderr: 'secret' } : out('2.1.354 (Claude Code)'),
    request: async (url) => { urls.push(url); throw Error('secret'); },
  });
  const { items } = await versions.check();
  assert.deepEqual(items, [{ id: 'codex', status: 'unreadable' }, { id: 'agy', status: 'missing' },
    { id: 'claude', status: 'offline', version: '2.1.354', channel: 'latest' }]);
  assert.deepEqual(urls, ['https://downloads.claude.ai/claude-code-releases/latest', 'https://registry.npmjs.org/-/package/@anthropic-ai%2fclaude-code/dist-tags']);
});

test('Claude Code falls back to the same channel on npm when its download site is blocked or answers with a page', async () => {
  for (const blocked of [() => { throw Error('ECONNRESET'); }, () => new Response('', { status: 403 }), () => new Response('<html>')])
    for (const [channel, latest, status] of [['stable', '2.1.352', 'ahead'], ['latest', '2.1.358', 'available']]) {
      const v = createCliUpdates({ programs: { claude: programs.claude }, settings: () => ({ autoUpdatesChannel: channel }), run: async () => out('2.1.354 (Claude Code)'),
        request: async (url) => url.includes('claude.ai') ? blocked() : Response.json({ stable: '2.1.352', latest: '2.1.358', next: '2.1.400' }) });
      assert.deepEqual((await v.check()).items, [{ id: 'claude', version: '2.1.354', channel, latest, status }]);
    }
});

test('release metadata is data only, newer previews cannot trigger a downgrade', async () => {
  for (const [version, latest, expected] of [['1.2.3-alpha.9', '1.2.3', 'available'], ['1.3.0-rc.2', '1.2.9', 'ahead'],
    ['1.2.3+build', '1.2.3', 'current'], ['1.2.3', '1.9.0 & echo bad', 'offline'], ['1.2.3', '1.9.0-beta', 'offline'],
    ['<b>1.2.3</b>', '2.0.0', 'unreadable'], ['1.2.3', null, 'offline']]) {
    const v = createCliUpdates({ programs: { codex: programs.codex }, run: async () => out('codex-cli ' + version),
      request: async () => latest ? Response.json({ version: latest }) : new Response('oops', { status: 500 }) });
    const [item] = (await v.check()).items;
    assert.equal(item.status, expected);
    if (['offline', 'unreadable'].includes(expected)) assert.equal(item.latest, undefined);
  }
});
