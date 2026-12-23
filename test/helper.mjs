// main.js in this process, with a fake `Editor`. Never the real one: the home is a temp dir, and the ports are
// 21000 and up, below what Linux hands out by itself. The 3789–3838 a running editor's bridge answers on are blocked.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-bridge-'));
process.env.HOME = process.env.USERPROFILE = path.join(TMP, 'home');
fs.mkdirSync(process.env.HOME);
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// Broken code under test must not reach a real editor either, so this is in the process, not in a rule.
const portOf = (args) => { const a = [args].flat(3)[0]; return Number(a && typeof a === 'object' ? a.port : a); };
for (const [proto, method] of [[net.Server.prototype, 'listen'], [net.Socket.prototype, 'connect']]) {
  const real = proto[method];
  proto[method] = function (...args) {
    const port = portOf(args);
    if (port >= 3789 && port <= 3838) throw new Error(`port ${port} is off limits in tests: a real editor may be using it`);
    return real.apply(this, args);
  };
}

export const occupy = (port) => new Promise((ok, no) => {
  const s = net.createServer().once('error', no).listen(port, '127.0.0.1', () => ok(s));
  s.unref();
});

// 100 ports of our own from PORT on. Test files run at the same time: whoever holds the last port of a block owns it.
async function claimBlock() {
  for (let p = 21000; p < 32700; p += 100) {
    try { await occupy(p + 99); return p; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  throw new Error('no free block of ports');
}
export const PORT = await claimBlock();
process.env.COCOS_BRIDGE_PORT = String(PORT);

// A fresh main.js in a fresh project. `replies`: message → function, for what the fake editor answers.
// `config`, `globalConfig`: what cocos-bridge.json in the project and in the home holds, as a value or as raw text.
// `calls` and `logs` fill up as it runs. `file`: another copy of main.js.
export function boot(t, { replies = {}, packages = [], panel = {}, config, globalConfig, file = path.join(ROOT, 'main.js') } = {}) {
  const project = fs.mkdtempSync(path.join(TMP, 'project-'));
  const home = path.join(process.env.HOME, '.CocosCreator');
  fs.mkdirSync(home, { recursive: true });
  for (const [dir, c] of [[project, config], [home, globalConfig]]) {
    const at = path.join(dir, 'cocos-bridge.json');
    if (c === undefined) fs.rmSync(at, { force: true });
    else fs.writeFileSync(at, typeof c === 'string' ? c : JSON.stringify(c));
  }
  const calls = [];
  globalThis.Editor = {
    App: { version: '3.8.8' },
    Project: { path: project },
    Package: { getPackages: () => packages },
    Panel: { has: async () => false, open: () => { throw new Error('no panels here'); }, ...panel },
    Message: { request: async (to, message, ...args) => { calls.push([to, message, ...args]); return replies[message]?.(...args); } },
  };
  const logs = [];
  for (const k of ['log', 'warn', 'error']) t.mock.method(console, k, (...a) => { logs.push(a.join(' ')); });
  delete require.cache[require.resolve(file)];
  const main = require(file);
  t.after(() => main.methods.stop());
  return { main, calls, logs, project };
}

// → { status, headers, body }. `raw` is sent as it is, in place of `body`.
export function post(port, route, body = {}, { headers = {}, raw } = {}) {
  return new Promise((ok, no) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers, agent: false }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: JSON.parse(s) }));
    });
    req.on('error', no);
    req.end(raw ?? JSON.stringify(body));
  });
}

// load() as the editor calls it → what the start() in it answers, or { running: false } when it did not start anything.
export async function autoStart(main) {
  let starting = { running: false };
  const { start } = main.methods;
  main.methods.start = () => (starting = start());
  main.load();
  main.methods.start = start;
  return starting;
}

// Started, with the token on every call: ask('/refresh', { url }) → { status, body }
export async function started(t, options) {
  const b = boot(t, options);
  const { port } = await b.main.methods.start();
  const { token } = (await post(port, '/ready')).body;
  return { ...b, port, token, ask: (route, body, more) => post(port, route, body, { ...more, headers: { 'x-bridge-token': token } }) };
}
