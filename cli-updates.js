'use strict';

// Only compare the public release with the executable the service actually uses.
// Never run an updater to find out whether an update is available.
const release = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;
function compare(version, latest) {
  const local = version.split('+')[0].split('-'), parts = local[0].split('.'), target = latest.split('.');
  for (let i = 0; i < 3; i++) if (+parts[i] !== +target[i]) return +parts[i] < +target[i] ? 'available' : 'ahead';
  return local.length > 1 ? 'available' : 'current';
}

function createCliUpdates({ programs, run, settings, request = fetch, platform = process.platform, arch = process.arch }) {
  let at = 0, items = [], pending;
  // agy uses the platform manifest from https://antigravity.google/cli/install.ps1 and install.sh.
  const system = platform === 'win32' ? 'windows' : platform;
  const build = system + '_' + (arch === 'x64' ? 'amd64' : arch);
  const npm = 'https://registry.npmjs.org/';
  async function read(url, pick) {
    const r = await request(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const latest = r.ok && pick(await r.text());
    if (typeof latest !== 'string' || !release.test(latest)) throw new Error('no release');
    return latest;
  }
  async function checkOne([id, cmd]) {
    if (!cmd?.file) return { id, status: 'missing' };
    const item = { id, status: 'unreadable' };
    try {
      const { status, stdout } = await run(cmd.file, [...(cmd.pre ?? []), '--version'], {
        env: { ...process.env, ...cmd.env, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
        timeout: 5000, maxBuffer: 16384,
      });
      const version = /^(?:codex-cli |agy )?v?(\d{1,8}\.\d{1,8}\.\d{1,8}(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?: \(Claude Code\))?$/.exec(stdout.trim())?.[1];
      if (status !== 0 || !version || version.length > 64) return item;
      item.version = version;
      item.status = 'offline';
      if (id === 'claude') item.channel = settings()?.autoUpdatesChannel === 'stable' ? 'stable' : 'latest';
      item.latest = id === 'claude'
        ? await read(`https://downloads.claude.ai/claude-code-releases/${item.channel}`, (s) => s.trim())
          // Some networks can't reach downloads.claude.ai. Anthropic publishes the same channels on npm.
          .catch(() => read(npm + '-/package/@anthropic-ai%2fclaude-code/dist-tags', (s) => JSON.parse(s)[item.channel]))
        : await read(id === 'codex' ? npm + '@openai%2fcodex/latest'
          : `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${build}.json`, (s) => JSON.parse(s).version);
      item.status = compare(version, item.latest);
    } catch {} // One unavailable tool or network must not hide the others.
    return item;
  }
  const state = () => ({ at, items, checking: !!pending });
  // The hourly check and every browser share the same in-flight work.
  const check = () => pending ??= Promise.all(Object.entries(programs).map(checkOne)).then((rows) => {
    items = rows;
    at = Date.now();
    pending = null;
    return state();
  });
  return { state, check };
}

module.exports = { createCliUpdates };
