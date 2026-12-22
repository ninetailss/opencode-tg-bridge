// Тесты TunnelManager с фейковыми дочерними процессами (без сети и реальных бинарников).
// Запуск: node test/tunnel-tests.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.TG_BRIDGE_QUIET = '1';
const { TunnelManager, extractTunnelUrl, normalizeTunnelUrl, TUNNEL_DEFAULTS } = await import('../src/tunnel.js');
const { Store } = await import('../src/store.js');

const TEST_ROOT = path.join(os.tmpdir(), `tg-bridge-tunnel-tests-${Date.now()}`);
fs.mkdirSync(TEST_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.exitCode = null;
    this.signalCode = null;
    this.exited = false;
    this.killCalls = 0;
  }
  data(text, stream = 'stderr') {
    (stream === 'stdout' ? this.stdout : this.stderr).emit('data', Buffer.from(String(text)));
  }
  exit(code = 0, signal = null) {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }
  kill(signal) {
    this.killCalls++;
    if (this.exited) return true;
    const sig = signal || 'SIGTERM';
    setImmediate(() => this.exit(null, sig));
    return true;
  }
}

function makeSpawner() {
  const calls = [];
  let pid = 2000;
  const spawnImpl = (bin, args, opts) => {
    const child = new FakeChild(++pid);
    calls.push({ bin, args, opts, child });
    return child;
  };
  return { calls, spawnImpl };
}

async function waitFor(pred, label = 'условие', timeout = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (pred()) return;
    await sleep(10);
  }
  throw new Error('Таймаут ожидания: ' + label);
}

const FAST = {
  cloudflaredUrlTimeoutMs: 90,
  sshUrlTimeoutMs: 90,
  retryDelayMs: 50,
  failureDelayMs: 60,
  killGraceMs: 60,
  forceTimeoutMs: 3000,
  forcePollMs: 10,
};

function makeManager({ bins = { cloudflared: 'C:/fake/cloudflared.exe', ssh: 'C:/fake/ssh.exe' }, config = { port: 4097, publicUrl: '' }, timings = FAST, onChange, storePath, sshKeyDir, ensureSshKey } = {}) {
  const spawner = makeSpawner();
  const events = [];
  const logs = [];
  const store = new Store(storePath || path.join(TEST_ROOT, `state-${Math.random().toString(16).slice(2)}.json`));
  const manager = new TunnelManager({
    getConfig: () => ({ port: 4097, publicUrl: '', ...config }),
    store,
    log: (level, msg) => logs.push(`${level} ${msg}`),
    onUrlChange: (newUrl, oldUrl, info) => {
      events.push({ newUrl, oldUrl, provider: info.provider, status: info.status });
      if (onChange) onChange(newUrl, oldUrl, info);
    },
    findBinary: async (name) => bins[name] ?? null,
    spawnImpl: spawner.spawnImpl,
    killTreeImpl: (child) => child.kill(),
    timings,
    sshKeyDir: sshKeyDir || path.join(TEST_ROOT, 'sshkeys'),
    ensureSshKey: ensureSshKey || (async () => 'C:/fake/id_ed25519'),
  });
  return { manager, store, spawner, events, logs };
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failures.push({ name, err }); console.log('  ✗ ' + name + '\n    ' + (err?.stack || err)); }
}

console.log('\n[tunnel]');

await test('extractTunnelUrl / normalizeTunnelUrl', async () => {
  assert.equal(extractTunnelUrl('2026-12-19T10:00:00Z INF |  https://makes-relative-mortgages-peninsula.trycloudflare.com  |', 'cloudflared'), 'https://makes-relative-mortgages-peninsula.trycloudflare.com');
  assert.equal(extractTunnelUrl('no url here https://github.com/cloudflare/cloudflared', 'cloudflared'), null);
  const pinggyOut = '========================================\nhttp://rn-abc-1.a.free.pinggy.link\nhttps://rn-abc-1.a.free.pinggy.link\n========================================\nhttps://pinggy.io\n';
  assert.equal(extractTunnelUrl(pinggyOut, 'pinggy'), 'https://rn-abc-1.a.free.pinggy.link');
  const pinggyNew = 'You are not authenticated.\nYour tunnel will expire in 60 minutes.\nhttps://bgbhw-178-184-117-180.free.pinggy.net\nhttps://cteom-178-184-117-180.run.pinggy-free.link\n';
  assert.equal(extractTunnelUrl(pinggyNew, 'pinggy'), 'https://cteom-178-184-117-180.run.pinggy-free.link');
  assert.equal(extractTunnelUrl('visit https://pinggy.io for details', 'pinggy'), null);
  assert.equal(extractTunnelUrl('https://abc.free.pinggy.net\n', 'pinggy'), 'https://abc.free.pinggy.net');
  assert.equal(normalizeTunnelUrl(' https://abc.trycloudflare.com/// '), 'https://abc.trycloudflare.com');
});

await test('статический WEBAPP_PUBLIC_URL: туннель не запускается, URL статический', async () => {
  const { manager, spawner, store } = makeManager({ config: { port: 4097, publicUrl: 'https://static.example.com/' } });
  await manager.start();
  await sleep(60);
  assert.equal(spawner.calls.length, 0, 'cloudflared/ssh не должны запускаться');
  assert.equal(manager.getPublicUrl(), 'https://static.example.com');
  const info = manager.getInfo();
  assert.equal(info.mode, 'static');
  assert.equal(info.status, 'active');
  assert.equal(info.provider, 'static');
  assert.equal(info.url, 'https://static.example.com');
  assert.equal(store.state.tunnel.mode, 'static');
  assert.equal(store.state.tunnel.url, 'https://static.example.com');
  const again = await manager.forceReconnect();
  assert.equal(again.url, 'https://static.example.com');
  assert.equal(spawner.calls.length, 0);
  await manager.stop();
});

await test('cloudflared QUIC: URL из stderr, сохранение в state, обрыв → перезапуск и новая ссылка', async () => {
  const { manager, spawner, store, events } = makeManager();
  await manager.start();
  await waitFor(() => spawner.calls.length === 1, 'первый запуск cloudflared');
  const call1 = spawner.calls[0];
  assert.equal(call1.bin, 'C:/fake/cloudflared.exe');
  assert.deepEqual(call1.args, ['tunnel', '--url', 'http://127.0.0.1:4097', '--no-autoupdate']);
  assert.equal(manager.getPublicUrl(), '');
  call1.child.data('2026-12-19T10:00:00Z INF Thank you for trying Cloudflare Tunnel.\n2026-12-19T10:00:01Z INF |  https://abc-def-123.trycloudflare.com  |\n', 'stderr');
  const url1 = 'https://abc-def-123.trycloudflare.com';
  await waitFor(() => manager.getPublicUrl() === url1, 'URL1 активен');
  let info = manager.getInfo();
  assert.equal(info.status, 'active');
  assert.equal(info.provider, 'cloudflared');
  assert.equal(info.protocol, 'quic');
  assert.equal(info.url, url1);
  assert.equal(info.pid, call1.child.pid);
  assert.equal(store.state.tunnel.url, url1);
  assert.equal(store.state.tunnel.provider, 'cloudflared');
  await waitFor(() => events.some((e) => e.newUrl === url1 && e.oldUrl === ''), 'onUrlChange(url1)');
  // Обрыв процесса
  call1.child.exit(1, null);
  const url2 = 'https://new-tunnel-456.trycloudflare.com';
  await waitFor(() => events.some((e) => e.newUrl === '' && e.oldUrl === url1), 'onUrlChange("") при обрыве');
  await waitFor(() => spawner.calls.length === 2, 'автоперезапуск cloudflared');
  spawner.calls[1].child.data(`INF |  ${url2}  |\n`, 'stderr');
  await waitFor(() => manager.getPublicUrl() === url2, 'URL2 активен');
  info = manager.getInfo();
  assert.equal(info.status, 'active');
  assert.equal(store.state.tunnel.url, url2);
  assert.equal(info.pid, spawner.calls[1].child.pid);
  assert.ok(events.some((e) => e.newUrl === url2 && e.oldUrl === ''), 'onUrlChange(url2)');
  await manager.stop();
  await sleep(120);
  assert.equal(spawner.calls.length, 2, 'после stop() перезапусков нет');
  assert.equal(manager.getPublicUrl(), '');
  assert.ok(spawner.calls[1].child.killCalls >= 1, 'процесс убит при stop()');
});

await test('cloudflared: таймаут 15с (в тесте 90мс) → повтор с --protocol http2 → успех', async () => {
  const { manager, spawner, store } = makeManager();
  await manager.start();
  await waitFor(() => spawner.calls.length === 1, 'quic attempt');
  // не выдаём URL — должен сработать таймаут и убийство процесса
  await waitFor(() => spawner.calls.length === 2, 'http2 attempt', 3000);
  const call2 = spawner.calls[1];
  assert.ok(call2.args.includes('--protocol') && call2.args.includes('http2'), 'ожидался --protocol http2: ' + call2.args.join(' '));
  assert.ok(spawner.calls[0].child.killCalls >= 1, 'первый процесс убит по таймауту');
  const url = 'https://http2-tunnel.trycloudflare.com';
  call2.child.data(`INF |  ${url}  |\n`, 'stderr');
  await waitFor(() => manager.getPublicUrl() === url, 'http2 URL активен');
  const info = manager.getInfo();
  assert.equal(info.protocol, 'http2');
  assert.equal(info.status, 'active');
  assert.ok(info.attempts.some((a) => /cloudflared \(quic\).*не выдал URL/.test(a)), 'в attempts зафиксирован таймаут quic: ' + info.attempts.join(' | '));
  assert.equal(store.state.tunnel.url, url);
  await manager.stop();
});

await test('системный прокси: после неудач QUIC/HTTP2 пробуется http2 без proxy-переменных', async () => {
  const saved = { HTTPS_PROXY: process.env.HTTPS_PROXY, HTTP_PROXY: process.env.HTTP_PROXY };
  process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
  process.env.HTTP_PROXY = 'http://127.0.0.1:7890';
  try {
    const { manager, spawner } = makeManager({ timings: { ...FAST, cloudflaredUrlTimeoutMs: 70 } });
    await manager.start();
    await waitFor(() => spawner.calls.length === 3, 'три попытки cloudflared (quic, http2, http2-no-proxy)', 4000);
    const [c1, c2, c3] = spawner.calls;
    assert.ok(!c1.args.includes('--protocol'));
    assert.ok(c2.args.includes('--protocol') && c2.args.includes('http2'));
    assert.ok(c3.args.includes('--protocol') && c3.args.includes('http2'));
    assert.equal(c3.opts.env.HTTPS_PROXY, undefined, 'в третьей попытке HTTPS_PROXY удалён');
    assert.equal(c3.opts.env.HTTP_PROXY, undefined);
    assert.equal(c1.opts.env.HTTPS_PROXY, 'http://127.0.0.1:7890');
    const url = 'https://no-proxy-http2.trycloudflare.com';
    c3.child.data(`INF | ${url} |\n`, 'stderr');
    await waitFor(() => manager.getPublicUrl() === url, 'URL после http2-no-proxy');
    assert.equal(manager.getInfo().protocol, 'http2-no-proxy');
    await manager.stop();
  } finally {
    if (saved.HTTPS_PROXY === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = saved.HTTPS_PROXY;
    if (saved.HTTP_PROXY === undefined) delete process.env.HTTP_PROXY; else process.env.HTTP_PROXY = saved.HTTP_PROXY;
  }
});

await test('cloudflared не найден → резервный SSH Pinggy с нужными аргументами и парсингом URL', async () => {
  const { manager, spawner, store, events } = makeManager({ bins: { cloudflared: null, ssh: 'C:/Windows/System32/OpenSSH/ssh.exe' } });
  await manager.start();
  await waitFor(() => spawner.calls.length === 1, 'ssh запуск');
  const call = spawner.calls[0];
  assert.equal(call.bin, 'C:/Windows/System32/OpenSSH/ssh.exe');
  assert.deepEqual(call.args, ['-T', '-i', 'C:/fake/id_ed25519', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'PreferredAuthentications=publickey', '-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=30', '-p', '443', '-R0:127.0.0.1:4097', 'a.pinggy.io']);
  assert.equal(manager.getPublicUrl(), '');
  call.child.data('You are not authenticated.\nhttp://rn-abc-1.a.free.pinggy.link\nhttps://rn-abc-1.a.free.pinggy.link\n', 'stdout');
  const url = 'https://rn-abc-1.a.free.pinggy.link';
  await waitFor(() => manager.getPublicUrl() === url, 'Pinggy URL активен');
  const info = manager.getInfo();
  assert.equal(info.provider, 'pinggy');
  assert.equal(info.protocol, 'ssh');
  assert.equal(info.status, 'active');
  assert.equal(store.state.tunnel.url, url);
  assert.equal(store.state.tunnel.provider, 'pinggy');
  assert.ok(events.some((e) => e.newUrl === url));
  await manager.stop();
});

await test('Pinggy: ошибка на 443 → повтор на порту 80 и новый домен pinggy-free.link', async () => {
  const { manager, spawner } = makeManager({ bins: { cloudflared: null, ssh: 'C:/Windows/System32/OpenSSH/ssh.exe' } });
  await manager.start();
  await waitFor(() => spawner.calls.length === 1, 'попытка 443');
  assert.ok(spawner.calls[0].args.includes('443'));
  spawner.calls[0].child.data('nikit@a.pinggy.io: Permission denied (publickey).\n', 'stderr');
  spawner.calls[0].child.exit(255, null);
  await waitFor(() => spawner.calls.length === 2, 'повтор на 80', 3000);
  const call80 = spawner.calls[1];
  assert.ok(call80.args.includes('80'), 'ожидался порт 80: ' + call80.args.join(' '));
  assert.ok(call80.args.includes('-i'), 'ключ передаётся и на порт 80');
  const url = 'https://abc-123.run.pinggy-free.link';
  call80.child.data('https://abc-123.free.pinggy.net\n' + url + '\n', 'stdout');
  await waitFor(() => manager.getPublicUrl() === url, 'URL с pinggy-free.link');
  assert.equal(manager.getInfo().provider, 'pinggy');
  assert.ok(manager.getInfo().attempts.some((a) => /:443/.test(a)), 'ошибка 443 в attempts');
  await manager.stop();
});

await test('cloudflared не выдал URL за таймаут → автоматический переход на SSH Pinggy; при обрыве SSH приоритет у Pinggy', async () => {
  const { manager, spawner, events } = makeManager({ timings: { ...FAST, cloudflaredUrlTimeoutMs: 60, sshUrlTimeoutMs: 120 } });
  await manager.start();
  await waitFor(() => spawner.calls.length === 3, 'quic, http2, затем ssh', 4000);
  assert.ok(spawner.calls[0].bin.includes('cloudflared'));
  assert.ok(spawner.calls[1].args.includes('--protocol'));
  assert.ok(spawner.calls[1].bin.includes('cloudflared'));
  assert.ok(spawner.calls[2].bin.includes('ssh'), 'третий вызов — ssh: ' + spawner.calls[2].bin);
  const url = 'https://fallback-pinggy.a.free.pinggy.link';
  spawner.calls[2].child.data(`https://fallback-pinggy.a.free.pinggy.link\n`, 'stdout');
  await waitFor(() => manager.getPublicUrl() === url, 'Pinggy URL активен');
  const info = manager.getInfo();
  assert.equal(info.provider, 'pinggy');
  assert.ok(info.attempts.filter((a) => /cloudflared/.test(a)).length === 2, 'две неудачные попытки cloudflared в attempts');
  // Обрыв SSH → автоперезапуск; последний успешный провайдер Pinggy пробуется первым
  spawner.calls[2].child.exit(255, null);
  await waitFor(() => events.some((e) => e.newUrl === '' && e.oldUrl === url), 'URL сброшен при обрыве SSH');
  await waitFor(() => spawner.calls.length === 4, 'перезапуск после обрыва SSH', 3000);
  assert.ok(spawner.calls[3].bin.includes('ssh'), 'после обрыва Pinggy сначала пробуется SSH: ' + spawner.calls[3].bin);
  const url2 = 'https://fallback-pinggy-2.a.free.pinggy.link';
  spawner.calls[3].child.data(`https://fallback-pinggy-2.a.free.pinggy.link\n`, 'stdout');
  await waitFor(() => manager.getPublicUrl() === url2, 'новый Pinggy URL');
  await manager.stop();
});

await test('forceReconnect: убивает текущий процесс, получает новый URL и уведомляет onUrlChange', async () => {
  const { manager, spawner, events } = makeManager({ timings: { ...FAST, retryDelayMs: 5000 } });
  await manager.start();
  await waitFor(() => spawner.calls.length === 1, 'первый запуск');
  const url1 = 'https://old-url.trycloudflare.com';
  spawner.calls[0].child.data(`INF | ${url1} |\n`, 'stderr');
  await waitFor(() => manager.getPublicUrl() === url1, 'URL1');
  const oldChild = spawner.calls[0].child;
  const p = manager.forceReconnect({ timeoutMs: 3000 });
  await waitFor(() => spawner.calls.length === 2, 'новый процесс после forceReconnect', 2000);
  assert.ok(oldChild.killCalls >= 1, 'старый процесс убит');
  const url2 = 'https://fresh-url.trycloudflare.com';
  spawner.calls[1].child.data(`INF | ${url2} |\n`, 'stderr');
  const info = await p;
  assert.equal(info.status, 'active');
  assert.equal(info.url, url2);
  assert.equal(manager.getPublicUrl(), url2);
  assert.ok(events.some((e) => e.newUrl === '' && e.oldUrl === url1), 'URL сброшен при переподключении');
  assert.ok(events.some((e) => e.newUrl === url2 && e.oldUrl === ''), 'новый URL сообщён');
  await manager.stop();
});

await test('оба провайдера недоступны → статус error с понятной ошибкой и повторами', async () => {
  const { manager, spawner } = makeManager({ bins: { cloudflared: null, ssh: null }, timings: { ...FAST, failureDelayMs: 80 } });
  await manager.start();
  await waitFor(() => manager.getInfo().status === 'error', 'статус error', 2000);
  const info = manager.getInfo();
  assert.match(info.lastError, /не найдены cloudflared и ssh/);
  assert.equal(info.url, null);
  assert.equal(manager.getPublicUrl(), '');
  assert.equal(spawner.calls.length, 0);
  assert.ok(info.retryAt > Date.now() - 100);
  await manager.stop();
});

await test('killSync синхронно завершает активный процесс', async () => {
  const { manager, spawner } = makeManager();
  await manager.start();
  await waitFor(() => spawner.calls.length === 1, 'запуск');
  spawner.calls[0].child.data('INF | https://kill-sync.trycloudflare.com |\n', 'stderr');
  await waitFor(() => manager.getPublicUrl() === 'https://kill-sync.trycloudflare.com', 'URL активен');
  const child = spawner.calls[0].child;
  manager.killSync();
  assert.ok(child.killCalls >= 1, 'killSync вызвал kill()');
  await manager.stop();
});

try { fs.rmSync(TEST_ROOT, { recursive: true, force: true }); } catch {}
console.log(`\nИтог: ${passed} успешно, ${failures.length} ошибок`);
if (failures.length) {
  for (const f of failures) console.error(`\nFAILED: ${f.name}\n${f.err?.stack || f.err}`);
  process.exit(1);
}
process.exit(0);
