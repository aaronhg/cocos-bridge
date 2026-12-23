'use strict';
// cocos-bridge — main (editor) process.
//
// Lets a tool outside use the editor that is already open. Why, the routes, and who can
// call: docs/HTTP.md. Only the editor's main process: no scene script, no `cc.*`, which is
// where 3.5 and 3.8 differ. No dependencies.
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto'); // per-session auth token

// ── config ───────────────────────────────────────────────────────────────────
// Which files, and which one wins: docs/HTTP.md, "Starting it". One we can't read or make sense of
// counts as {"autoStart":false}, since it might say just that: never open a port off it.
const CONFIG_FILE = 'cocos-bridge.json';
const GLOBAL_DIR = path.join(require('os').homedir(), '.CocosCreator');

const CONFIG_KEYS = ['autoStart', 'port'];

// The names in `o` that nothing here reads, as a sentence with the ones that are; null = all known.
function unknownNames(o, known, what, where) {
  const odd = Object.keys(o).filter((k) => !known.includes(k));
  return odd.length ? `unknown ${what} ${odd.map((k) => JSON.stringify(k)).join(', ')} — ${where} knows: ${known.join(', ') || 'none'}` : null;
}

// Why `c` can't be used; null = it can.
function configError(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return 'not a JSON object';
  if (c.autoStart !== undefined && typeof c.autoStart !== 'boolean') return '"autoStart" must be true or false';
  if (c.port !== undefined && !(Number.isInteger(c.port) && c.port >= 1 && c.port <= 65535)) return '"port" must be a whole number from 1 to 65535';
  return unknownNames(c, CONFIG_KEYS, 'key', CONFIG_FILE);
}

function readConfigAt(dir) {
  const p = path.join(dir, CONFIG_FILE);
  // Not `null`, which would leave the decision to the other file.
  const broken = (why) => { console.warn(`[bridge] ${p}: ${why} — file ignored, read as {"autoStart":false}`); return { autoStart: false }; };
  let raw, cfg;
  try { raw = fs.readFileSync(p, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? null : broken(`can't be read (${e.message})`); }
  try { cfg = JSON.parse(raw); } catch (e) { return broken(`not valid JSON (${e.message})`); }
  const error = configError(cfg);
  return error ? broken(error) : cfg;
}

// Both files as one, the project's keys over the global ones. No file: no start by itself.
function config() {
  const found = [readConfigAt(GLOBAL_DIR), readConfigAt(Editor.Project.path)].filter(Boolean);
  return found.length ? Object.assign({}, ...found) : { autoStart: false };
}

// ── the server ───────────────────────────────────────────────────────────────
let starting = null;  // what start() answers; kept until stop, so a second start() gets the same port
let server = null;    // only once it listens
let token = null;     // per-session secret; required on every route except /ready (which hands it out)
const PORT = Number(process.env.COCOS_BRIDGE_PORT) || 3789;
const PORT_TRIES = 50; // that many editor windows: 3789..3838, which is also what clients scan

const cocosVersion = () => { try { return Editor.App.version || '?'; } catch (e) { return '?'; } };
// `close`: a kept-alive socket outlives stop(), and would go on answering with no token.
const sendJson = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', connection: 'close' }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((ok) => { let s = ''; req.setEncoding('utf8'); req.on('data', (d) => { s += d; }); req.on('end', () => ok(s || '{}')); });

// Listen on `first`, or on the next free port of the PORT_TRIES from there, so several
// editor windows each get their own. A new server per try: nothing is left over from a failed one.
async function listenFrom(first) {
  const last = Math.min(first + PORT_TRIES - 1, 65535);
  for (let port = first; ; port++) {
    const srv = http.createServer((req, res) =>
      handle(req, res).catch((e) => { try { sendJson(res, 200, { error: String((e && e.message) || e) }); } catch (_) { /* */ } }));
    srv.unref();
    try {
      await new Promise((ok, no) => { srv.once('error', no); srv.once('listening', ok); srv.listen(port, '127.0.0.1'); });
      return srv;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw new Error(`cannot listen on 127.0.0.1:${port}: ${e.message}`);
      if (port >= last) throw new Error(`no free port in ${first}..${last}`);
    }
  }
}

// This drives `add-task`, and deliberately NOT the builder's `command-build` (the
// entry the official CLI uses) — command-build stashes its options in a MODULE-LEVEL
// latch (`commandBuildOptions`) that the builder's own `asset-db:ready` /
// `programming:pack-build-end` broadcast handlers re-fire from. Harmless in the
// one-shot headless process it was written for (it exits), but in a long-running
// editor the build's own script-pack re-arms it and it rebuilds FOREVER (verified
// the hard way: one call → an endless ~15s rebuild loop). add-task just pushes it.
//
// So none of command-build's defaults apply: `platform` it requires, `outputName` is the
// platform. The rest comes from the Build panel's saved settings. Why a build failed is in
// `<project>/temp/builder/log`.
const BUILD_SUCCESS = 36;
async function buildOp(b) {
  if (!b.platform) return { error: 'platform is required (e.g. "web-mobile")' };
  const opts = Object.assign({ outputName: b.platform }, b.options, { platform: b.platform });
  if (b.debug !== undefined) opts.debug = !!b.debug;
  // add-task(options, wait): wait → resolves with the task's exit code when the
  // build finishes; else resolves false the moment the task is queued. The codes are
  // those of the command line (Cocos manual, "Publish from the Command Line", Exit Codes):
  // 32 invalid build parameters, 34 build failed, 36 success. 36 measured on 3.5.2 and 3.8.8.
  const r = await Editor.Message.request('builder', 'add-task', opts, b.wait === true);
  if (b.wait !== true) return { started: true, platform: opts.platform };
  return { ok: r === BUILD_SUCCESS, code: r === undefined ? null : r, platform: opts.platform, outputName: opts.outputName };
}

// Read-only: the builder's task queue (id → state/progress/options). Lets a
// caller report progress, and tells "one task ran" from "the queue is stuck
// re-firing".
async function buildTasksOp() {
  const info = await Editor.Message.request('builder', 'query-tasks-info');
  const queue = (info && info.queue) || {};
  const tasks = Object.keys(queue).map((id) => {
    const t = queue[id] || {};
    return { id, state: t.state, progress: t.progress, message: t.message, platform: t.options && t.options.platform, time: t.time };
  });
  return { free: !!(info && (await info.free)), tasks };
}

// A path as the disk has it. install-global.sh installs a symlink: `__dirname` is then the
// checkout, while the editor may list the link.
const realPath = (p) => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } };

// What the editor answers within `ms`; null when it refuses, throws or says nothing.
const answer = (ask, ms) => new Promise((ok) => {
  const timer = setTimeout(() => ok(null), ms);
  const end = (v) => { clearTimeout(timer); ok(v); };
  try { Promise.resolve(ask()).then(end, () => end(null)); } catch (e) { end(null); }
});

// The extension manager's `reload` wants the ABSOLUTE PATH. Given the name it answers ok and
// reloads nothing (verified on 3.8.8). So find the registered path first.
async function reloadExtensionOp(b) {
  if (!b.name && !b.path) return { ok: false, error: 'name or path is required' };
  if (b.name !== undefined && b.path !== undefined) return { ok: false, error: 'name and path were both sent — send only path (exact), or only name' };
  if (typeof (b.path || b.name) !== 'string') return { ok: false, error: 'name and path must be strings' };
  // Asked to reload one that is turned off, the manager answers ok too (3.8.6).
  const all = (Editor.Package.getPackages() || []).filter((p) => p.enable !== false);
  const want = b.path ? realPath(b.path) : null;
  const hits = all.filter((p) => (want ? realPath(p.path) === want : p.name === b.name));
  if (!hits.length) return { ok: false, error: `no registered extension ${want || b.name}, or it is turned off — a newly added one needs an editor restart first` };
  if (hits.length > 1) return { ok: false, error: `${hits.length} extensions are named ${b.name} — pass path`, paths: hits.map((p) => p.path) };
  const pkg = hits[0];
  if (realPath(pkg.path) === realPath(__dirname)) return { ok: false, error: 'refusing to reload the bridge itself (it would cut this request off)' };

  // Panels as package.json declares them: `default` opens as the bare name.
  let panels = [];
  try { panels = Object.keys(JSON.parse(fs.readFileSync(path.join(pkg.path, 'package.json'), 'utf8')).panels || {}); } catch (e) { /* no panels */ }
  const ids = panels.map((k) => (k === 'default' ? pkg.name : `${pkg.name}.${k}`));
  const has = async (id) => !!(await answer(() => Editor.Panel.has(id), 2000));
  const open = [];
  for (const id of ids) if (await has(id)) open.push(id);

  // `reload` resolves BEFORE the extension is torn down: the old panels are still
  // open then and close ~0.5s later (measured on 3.8.8). Opening one at once is a
  // no-op on the panel that is about to go, so wait for each to close first, then
  // open it and confirm it came up. Keep retrying the open: when the panel had
  // been opened only moments before the reload, the first open blocks ~5s and
  // comes back with no panel; the next one works (measured on 3.8.8).
  await Editor.Message.request('extension', 'reload', pkg.path);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (cond, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await cond()) return true; return false; };
  const reopened = [];
  const failed = [];
  for (const id of open) {
    await until(async () => !(await has(id)), 5000);
    const ok = await until(async () => { await answer(() => Editor.Panel.open(id), 6000); return has(id); }, 15000);
    (ok ? reopened : failed).push(id);
  }
  return failed.length
    ? { ok: false, name: pkg.name, path: pkg.path, reopened, error: `reloaded, but could not reopen ${failed.join(', ')}` }
    : { ok: true, name: pkg.name, path: pkg.path, reopened };
}

const assetDb = (m, ...a) => Editor.Message.request('asset-db', m, ...a);
// null = the database has no such asset. 3.5.2 says '' for one that was deleted (measured).
const uuidOf = async (url) => (await assetDb('query-uuid', url).catch(() => null)) || null;

// Why `b.url` can't be meant for the asset database; null = it can. The database answers a
// disk path as it does a deleted asset.
function badUrl(b) {
  if (typeof b.url === 'string' && b.url.startsWith('db://')) return null;
  return `"url" must be an asset url like "db://assets/a.png", got ${b.url === undefined ? 'none' : JSON.stringify(b.url)}`;
}

// Every route: what /ready lists is what gets dispatched. `takes`: the fields it reads;
// a call with any other is refused. The table in docs/HTTP.md is held to this by test/bridge.test.mjs.
const ROUTES = {
  // `bridge` and `routes` say whose bridge this is and what it can do, since another one
  // (coir's extension has its own) may answer on a neighbouring port and do more.
  // `takes: null`, anything goes: clients find us by this answer, so it is never refused over a name.
  '/ready': { takes: null, run: async () => {
    let ready = true;
    try { ready = await assetDb('query-ready'); } catch (e) { /* */ }
    return { ready, version: cocosVersion(), project: Editor.Project.path, token, bridge: 'cocos-bridge', routes: Object.keys(ROUTES) };
  } },
  '/uuid': { takes: ['url'], run: async (b) => {
    const error = badUrl(b);
    return error ? { uuid: null, error } : { uuid: await uuidOf(b.url) };
  } },
  // Rescan this path from disk — the route for a file touched BEHIND the
  // editor's back. It picks up an externally ADDED or DELETED file (which
  // /reimport can't) as well as a modified one, and takes a file OR a directory
  // URL. Needed because the editor's own watcher only drains its queue when the
  // window takes FOCUS; this drains it on demand, unfocused (measured on 3.8.8
  // and 3.5.2: new/modified/deleted all land within a second, no focus).
  // It is also the only thing that triggers a script COMPILE.
  '/refresh': { takes: ['url'], run: async (b) => {
    const error = badUrl(b);
    if (error) return { ok: false, error };
    await assetDb('refresh-asset', b.url);
    return { ok: true, uuid: await uuidOf(b.url) }; // uuid null = gone (deleted); a directory DOES have one
  } },
  // Unconditional re-import of an asset the DB ALREADY has (the validity gate:
  // a malformed file fails to import here). It cannot see a file the DB has
  // never imported, and asset-db answers a stray URL with a silent no-op — so
  // check first and say so, instead of reporting a success that never happened.
  '/reimport': { takes: ['url'], run: async (b) => {
    const error = badUrl(b);
    if (error) return { ok: false, error };
    const known = await uuidOf(b.url);
    if (!known) return { ok: false, error: `asset-db doesn't know ${b.url} — it was never imported; use /refresh (reimport-asset only re-runs an existing import)` };
    await assetDb('reimport-asset', b.url);
    return { ok: true, uuid: known };
  } },
  // What is inside `options` is the editor's business: passed on, not judged.
  '/build': { takes: ['platform', 'wait', 'debug', 'options'], run: buildOp },
  '/build-tasks': { takes: [], run: buildTasksOp },
  '/reload-extension': { takes: ['name', 'path'], run: (b) => reloadExtensionOp(b).catch((e) => ({ ok: false, error: String((e && e.message) || e) })) },
};

// The names a client on this machine calls us by. See handle().
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

async function handle(req, res) {
  // /ready is the only route without a token: it hands it out. The Host check keeps a web
  // page from reading it through DNS rebinding (docs/HTTP.md, "Auth").
  if (!LOCAL_HOST.test(req.headers.host || '')) return sendJson(res, 403, { ok: false, error: 'Host must be 127.0.0.1, localhost or [::1]' });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  const sent = req.headers['x-bridge-token'] || req.headers['x-coir-token']; // x-coir-token: pre-split clients
  if (req.url !== '/ready' && (!token || sent !== token)) {
    return sendJson(res, 401, { error: 'missing or invalid X-Bridge-Token — re-read it from /ready (it rotates per start)' });
  }
  let b; try { b = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: 'bad JSON body' }); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return sendJson(res, 400, { ok: false, error: 'the body must be a JSON object, like {"url":"db://assets/a.png"}' });
  if (!Object.prototype.hasOwnProperty.call(ROUTES, req.url)) return sendJson(res, 404, { error: `unknown route ${req.url}` });
  const { takes, run } = ROUTES[req.url];
  const odd = takes && unknownNames(b, takes, 'field', req.url);
  if (odd) return sendJson(res, 400, { ok: false, error: odd });
  return sendJson(res, 200, await run(b));
}

function status() {
  const port = server && server.address().port;
  return { running: port !== null, port, version: cocosVersion(), project: Editor.Project.path };
}

async function bringUp(from, stopped) {
  try {
    const srv = await listenFrom(from);
    // stop() can't cancel a bind that is under way, so it is undone here.
    if (stopped()) { srv.close(); throw new Error('stopped while starting'); }
    srv.on('error', (e) => console.error('[bridge] server error:', e));
    server = srv;
    token = crypto.randomBytes(18).toString('hex'); // fresh per start; clients re-read it from /ready
    console.log(`[bridge] on http://127.0.0.1:${srv.address().port}`);
    return status();
  } catch (e) {
    if (!stopped()) starting = null; // so that it can be tried again
    console.warn(`[bridge] not started: ${e.message}`);
    return { running: false, port: null, version: cocosVersion(), project: Editor.Project.path, error: e.message };
  }
}

function stop() {
  if (!starting) return;
  if (server) server.close();
  starting = server = token = null;
  console.log('[bridge] stopped');
}

exports.methods = {
  // Start/stop the bridge (menu Panel ▸ Bridge ▸ start / stop, or auto on load via
  // cocos-bridge.json). Resolves to the live status so a caller gets the port;
  // when it could not start, `error` says why.
  start() {
    if (starting) return starting;
    const mine = starting = bringUp(config().port || PORT, () => starting !== mine);
    return mine;
  },
  stop() { stop(); return { running: false }; },
  status,
};

exports.load = function () {
  if (config().autoStart !== false) exports.methods.start(); // says so itself when it can't
};

exports.unload = stop;
