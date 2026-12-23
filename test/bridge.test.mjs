// main.js over real HTTP, with a fake Editor. What is kept here is what does harm, or lies, when it breaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { builtinModules, createRequire } from 'node:module';
import { boot, started, autoStart, post, occupy, PORT, ROOT } from './helper.mjs';

const require = createRequire(import.meta.url);
const KNOWN = 'db://assets/a.png', GONE = 'db://assets/gone.png';
const replies = { 'query-uuid': (url) => (url === KNOWN ? 'uuid-a' : '') }; // '': what 3.5.2 says for a deleted one

// ── who gets in ──
test('every route but /ready wants the token of this start', async (t) => {
  const { main, port, token, calls } = await started(t);
  const { routes } = (await post(port, '/ready')).body;
  assert.ok(token.length >= 32);
  calls.length = 0;
  for (const route of routes.filter((r) => r !== '/ready')) {
    for (const headers of [{}, { 'x-bridge-token': 'undefined' }, { 'x-bridge-token': `${token}0` }, { 'x-bridge-token': token.slice(0, -1) }]) {
      const r = await post(port, route, {}, { headers });
      assert.deepEqual([r.status, r.body.error.includes(token)], [401, false], route);
    }
  }
  assert.deepEqual(calls, []);
  const as = async (name) => (await post((await main.methods.start()).port, '/build-tasks', {}, { headers: { [name]: token } })).status;
  assert.deepEqual([await as('x-bridge-token'), await as('x-coir-token')], [200, 200]);
  main.methods.stop();
  assert.equal(await as('x-bridge-token'), 401, 'a new start has a new token');
});

test('no web page can read the token: other hostnames are refused, no CORS, no kept socket', async (t) => {
  const { port, token } = await started(t);
  for (const host of ['127.0.0.1:3789', 'localhost', '[::1]:3789']) assert.equal((await post(port, '/ready', {}, { headers: { host } })).body.token, token, host);
  for (const host of [`evil.example:${port}`, 'localhost.evil.example', '127.0.0.1.evil.example:3789']) {
    const r = await post(port, '/ready', {}, { headers: { host } });
    assert.deepEqual([r.status, r.body.token], [403, undefined], host);
  }
  const { headers } = await fetch(`http://127.0.0.1:${port}/ready`, { method: 'POST', headers: { origin: 'https://evil.example' } });
  assert.deepEqual([headers.get('access-control-allow-origin'), headers.get('connection')], [null, 'close']);
});

// ── cocos-bridge.json: a file nobody could read must never open a port ──
test('when it starts by itself', async (t) => {
  const OFF = { autoStart: false }, ON = { autoStart: true };
  for (const [globalConfig, config, running, warned = 0] of [
    [undefined, undefined, false], [undefined, {}, true], [{}, undefined, true],
    [ON, OFF, false], [OFF, ON, true], [OFF, {}, false],
    [ON, '{"autoStart": false,}', false, 1], [ON, { autostart: false }, false, 1], ['', {}, false, 1],
    [ON, { autoStart: 'false' }, false, 1], [undefined, { port: 70000 }, false, 1], [undefined, { port: 'abc' }, false, 1], [undefined, '3', false, 1],
  ]) {
    const { main, logs } = boot(t, { globalConfig, config }), what = JSON.stringify({ globalConfig, config });
    assert.equal((await autoStart(main)).running, running, what);
    assert.equal(logs.filter((l) => l.includes('cocos-bridge.json')).length, warned, what);
    main.unload();
    assert.equal(main.methods.status().running, false);
    t.mock.restoreAll();
  }
  const { main, project } = boot(t, { globalConfig: ON });
  fs.mkdirSync(path.join(project, 'cocos-bridge.json')); // there, but not to be read
  assert.equal((await autoStart(main)).running, false);
});

// ── the port ──
test('50 ports from the one asked for; the one reported is the one that listens', async (t) => {
  const held = await Promise.all(Array.from({ length: 50 }, (_, i) => occupy(PORT + 10 + i)));
  t.after(() => held.forEach((s) => s.close()));
  const { main, logs, project } = boot(t, { config: { port: PORT + 10 } });
  assert.equal((await main.methods.start()).error, `no free port in ${PORT + 10}..${PORT + 59}`);
  await new Promise((ok) => { held[49].close(ok); });
  assert.deepEqual(await main.methods.start(), { running: true, port: PORT + 59, version: '3.8.8', project });
  assert.equal((await post(PORT + 59, '/ready')).body.project, project);
  assert.equal(logs.length, 2, 'said once per start, not once per attempt');
});

test('clients scan 3789–3838 on 127.0.0.1: so does this. Nothing is bound here', async (t) => {
  const asked = [];
  t.mock.method(http, 'createServer', () => Object.assign(new EventEmitter(), {
    unref() {}, close() {},
    listen(port, host) { asked.push(`${host}:${port}`); process.nextTick(() => this.emit('error', Object.assign(new Error('taken'), { code: 'EADDRINUSE' }))); },
  }));
  delete process.env.COCOS_BRIDGE_PORT;
  t.after(() => { process.env.COCOS_BRIDGE_PORT = String(PORT); });
  await boot(t).main.methods.start();
  assert.deepEqual(asked, Array.from({ length: 50 }, (_, i) => `127.0.0.1:${3789 + i}`));
});

test('start and stop overlapping: every start() answers, the last one counts', async (t) => {
  for (let ticks = 0; ticks < 5; ticks++) {
    const { main } = boot(t), first = main.methods.start();
    await new Promise((ok) => { (function later(n) { if (n) process.nextTick(later, n - 1); else { main.methods.stop(); ok(); } })(ticks); });
    const late = new Promise((ok) => { setTimeout(ok, 1000, 'no answer').unref(); });
    assert.notEqual(await Promise.race([first, late]), 'no answer', `${ticks} ticks`);
    (await occupy(PORT)).close(); // nothing left listening
    t.mock.restoreAll();
  }
  const { main } = boot(t), first = main.methods.start();
  main.methods.stop();
  const both = [main.methods.start(), main.methods.start()];
  assert.equal((await first).running, false);
  const [a, b] = await Promise.all(both);
  assert.deepEqual([a.running, b], [true, a]);
  assert.ok((await post(a.port, '/ready')).body.token);
});

// ── the routes ──
test('assets: what goes to the editor, and a deleted one is ok with uuid null', async (t) => {
  const { ask, calls, port, token } = await started(t, { replies });
  const sent = async (route, url) => { calls.length = 0; const { body } = await ask(route, { url }); return [body, calls.map((c) => c[1]).filter((m) => m !== 'query-uuid')]; };
  assert.deepEqual(await sent('/refresh', KNOWN), [{ ok: true, uuid: 'uuid-a' }, ['refresh-asset']]);
  assert.deepEqual(await sent('/refresh', GONE), [{ ok: true, uuid: null }, ['refresh-asset']]);
  assert.deepEqual(await sent('/uuid', KNOWN), [{ uuid: 'uuid-a' }, []]);
  assert.deepEqual(await sent('/reimport', KNOWN), [{ ok: true, uuid: 'uuid-a' }, ['reimport-asset']]);
  const [gone, asked] = await sent('/reimport', GONE);
  assert.deepEqual([gone.ok, asked], [false, []]);

  calls.length = 0;
  const url = 'db://assets/\u91d1.png', bytes = Buffer.from(JSON.stringify({ url })), cut = bytes.indexOf('\u91d1') + 1;
  await new Promise((ok, no) => { // in two parts, cut in the middle of a character
    const req = http.request({ host: '127.0.0.1', port, path: '/refresh', method: 'POST', headers: { 'x-bridge-token': token }, agent: false }, (res) => { res.resume().on('end', ok); });
    req.on('error', no); req.setNoDelay(true); req.write(bytes.subarray(0, cut)); setTimeout(() => req.end(bytes.subarray(cut)), 50);
  });
  assert.equal(calls[0][2], url);
});

test('a call that can not mean what was written is refused, with the reason; the editor is not asked', async (t) => {
  const { ask, calls } = await started(t, { replies });
  calls.length = 0;
  for (const [route, body, error] of [
    ['/refresh', {}, /"url" must be/], ['/refresh', { url: '/disk/a.png' }, /"url" must be/], ['/reimport', { url: 7 }, /"url" must be/], ['/uuid', { url: 'assets/a.png' }, /"url" must be/],
    ['/build', { platform: 'web-mobile', option: {} }, /unknown field "option" — \/build knows: platform, wait, debug, options/],
    ['/build', {}, /platform is required/], ['/refresh', null, /JSON object/],
    ['/nope', {}, /unknown route/], // a client takes these two words for an old bridge
  ]) assert.match((await ask(route, body)).body.error, error);
  assert.deepEqual(calls, []);
});

test('an editor that is busy, or throws, still gets an answer out', async (t) => {
  const boom = () => { throw new Error('boom'); };
  const { ask, port } = await started(t, { replies: { ...replies, 'query-ready': () => false, 'refresh-asset': boom, 'reimport-asset': boom } });
  assert.equal((await post(port, '/ready', null, { raw: '' })).body.ready, false);
  for (const route of ['/refresh', '/reimport']) assert.deepEqual((await ask(route, { url: KNOWN })).body, { error: 'boom' }, route);
});

// Never `command-build`: in an open editor that one rebuilds for ever (see buildOp).
test('/build: add-task, with what was asked for, and the exit code', async (t) => {
  let exit = 36; // success; 34: build failed
  const { ask, calls } = await started(t, { replies: { 'add-task': () => exit } });
  const web = { outputName: 'web-mobile', platform: 'web-mobile' };
  for (const [more, options, wait] of [
    [{}, web, false], [{ wait: true }, web, true], [{ wait: false, debug: false }, { ...web, debug: false }, false],
    [{ options: { outputName: 'out', md5Cache: true, platform: 'ios' } }, { ...web, outputName: 'out', md5Cache: true }, false],
  ]) {
    calls.length = 0;
    await ask('/build', { platform: 'web-mobile', ...more });
    assert.deepEqual(calls, [['builder', 'add-task', options, wait]]);
  }
  assert.deepEqual((await ask('/build', { platform: 'web-mobile' })).body, { started: true, platform: 'web-mobile' });
  assert.deepEqual((await ask('/build', { platform: 'web-mobile', wait: true })).body, { ok: true, code: 36, ...web });
  for (exit of [34, 0, undefined]) {
    assert.deepEqual((await ask('/build', { platform: 'web-mobile', wait: true })).body, { ok: false, code: exit ?? null, ...web });
  }
});

test('/build-tasks: the queue, and `free`, which the editor gives as a promise', async (t) => {
  const queue = { 7: { state: 'processing', progress: 0.5, message: 'm', time: 't', options: { platform: 'web-mobile' } } };
  const { ask } = await started(t, { replies: { 'query-tasks-info': () => ({ queue, free: Promise.resolve(false) }) } });
  assert.deepEqual((await ask('/build-tasks', {})).body, { free: false, tasks: [{ id: '7', state: 'processing', progress: 0.5, message: 'm', platform: 'web-mobile', time: 't' }] });
});

// The fake answers as 3.8.8 was measured to: `reload` returns first, the panels close 500 ms later, an open before that
// does nothing, and one right after may not either. The real thing: test/reload-extension.mjs.
test('/reload-extension: the path, not the name; open panels come back; itself and guesses are refused', async (t) => {
  const packages = [], up = new Set(), reloaded = [], opens = [];
  let deaf = 0, stuck;
  const { ask, project } = await started(t, {
    packages, replies: { reload: (p) => { reloaded.push(p); setTimeout(() => up.clear(), 500); } },
    panel: { has: async (id) => up.has(id), open: async (id) => { opens.push([id, up.has(id)]); if (id === stuck) await new Promise(() => {}); if (!up.has(id) && deaf-- <= 0) up.add(id); } },
  });
  const probe = path.join(project, 'probe'), link = path.join(project, 'link');
  fs.mkdirSync(probe); fs.symlinkSync(ROOT, link);
  fs.writeFileSync(path.join(probe, 'package.json'), JSON.stringify({ panels: { default: {}, log: {} } }));
  // `link`: install-global.sh installs a symlink, so the editor lists that and __dirname is the checkout
  packages.push({ name: 'cocos-bridge', path: link }, { name: 'probe', path: probe }, { name: 'twin', path: '/a' }, { name: 'twin', path: '/b' }, { name: 'off', path: '/off', enable: false }, { name: 'probe', path: '/old', enable: false });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reload = async (body) => {
    let r; ask('/reload-extension', body).then((x) => { r = x.body; });
    while (!r) { t.mock.timers.tick(50); await new Promise((ok) => { setImmediate(ok); }); }
    t.mock.timers.tick(500); // the closing of panels that is still due must not hit the next reload
    return r;
  };
  for (const [body, error] of [[{}, /required/], [{ name: 'nobody' }, /no registered/], [{ name: 'off' }, /turned off/], [{ path: '/off' }, /turned off/], [{ name: 'twin' }, /2 extensions/], [{ name: 'probe', path: probe }, /or only name/], [{ name: 'cocos-bridge' }, /itself/], [{ path: ROOT }, /itself/]]) {
    const r = await reload(body);
    assert.equal(r.ok, false); assert.match(r.error, error);
  }
  assert.deepEqual(reloaded, []);

  assert.deepEqual(await reload({ name: 'probe' }), { ok: true, name: 'probe', path: probe, reopened: [] });
  assert.deepEqual([reloaded, opens], [[probe], []]);

  up.add('probe.log'); deaf = 1;
  assert.deepEqual((await reload({ path: `${probe}/` })).reopened, ['probe.log']);
  assert.deepEqual(opens, [['probe.log', false], ['probe.log', false]], 'opened only once the old one was gone, and again when that did nothing');

  up.add('probe'); stuck = 'probe.log';
  const r = await reload({ name: 'probe' });
  assert.deepEqual([r.ok, r.reopened], [false, ['probe']]);
  assert.match(r.error, /could not reopen probe\.log/);
});

// ── what others read ──
test('docs/HTTP.md: the Routes table has the routes there are, and the fields each one reads', async (t) => {
  const rows = [...fs.readFileSync(path.join(ROOT, 'docs', 'HTTP.md'), 'utf8').matchAll(/^\| `(\/[^`]*)` \| `\{([^}]*)\}`/gm)].map((m) => [m[1], m[2].match(/\w+/g) || []]);
  const { ask, port } = await started(t);
  assert.deepEqual(rows.map((r) => r[0]).sort(), (await post(port, '/ready')).body.routes.sort());
  for (const [route, fields] of rows.filter((r) => r[0] !== '/ready')) {
    assert.equal((await ask(route, { '?': 1 })).body.error.split('knows: ')[1], fields.join(', ') || 'none', route);
  }
});

test('package.json: each menu entry leads to a method, each text is there, nothing needs installing', (t) => {
  const pkg = require('../package.json'), { menu, messages } = pkg.contributions, { main } = boot(t);
  for (const { message, label } of menu) {
    assert.equal(typeof main.methods[messages[message].methods[0]], 'function', message);
    assert.ok(label.endsWith(messages[message].methods[0]), label);
  }
  for (const [, key] of JSON.stringify(pkg).matchAll(/i18n:cocos-bridge\.(\w+)/g)) for (const lang of ['en', 'zh']) assert.ok(require(`../i18n/${lang}.js`)[key], `${lang}: ${key}`);
  // plain names only: Node 14.16 (Cocos 3.5.2) can't require 'node:fs'
  for (const [, name] of fs.readFileSync(require.resolve('..'), 'utf8').matchAll(/\brequire\('(.*?)'\)/g)) assert.ok(builtinModules.includes(name), name);
});
