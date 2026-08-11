'use strict';
// cocos-bridge — main (editor) process.
//
// A tiny localhost HTTP server that lets an EXTERNAL tool drive the Cocos Creator
// editor that is already open: rescan/reimport assets, and queue a build and poll
// it. Pure Editor API — the bridge understands nothing about your project, it
// only forwards.
//
// Why it exists: two things the editor owns that no headless process can reach.
// Its asset database's file watcher holds its queue until the editor window takes
// FOCUS, so an externally added or deleted file is invisible until someone clicks
// — `refresh-asset` drains it on demand. And its builder is WARM: booting a second
// `CocosCreator --build` takes minutes and races the open editor over library/,
// where asking THIS editor takes ~15s.
//
// Deliberately editor-main-process only: no scene script, no `cc.*`, nothing that
// touches the running engine. That is what keeps one extension working across
// 3.5–3.8 — the engine-facing surface is where the version differences live.
//
// 127.0.0.1 only, `unref`'d, token-authenticated. Zero dependencies.
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto'); // per-session auth token

// ── config ───────────────────────────────────────────────────────────────────
// Optional, and the one switch that makes the bridge automatic: the file's mere
// PRESENCE starts it when the editor opens (`{"autoStart":false}` opts back out
// without deleting it). No file → the bridge stays opt-in (the Bridge menu).
// Malformed JSON is a WARN and NO auto-start — fail-safe: never open a port off a
// file we couldn't read.
//
// TWO locations, most specific LAST:
//   ~/.CocosCreator/cocos-bridge.json   global — every project this editor opens
//                                       (what install-global.sh writes)
//   <project>/cocos-bridge.json         that project only (what install.sh writes;
//                                       outside assets/, so the asset-db never sees it)
// A project file with {"autoStart":false} exempts one project from the global
// switch; the same in the global file disables it everywhere.
const CONFIG_FILE = 'cocos-bridge.json';
const GLOBAL_DIR = path.join(require('os').homedir(), '.CocosCreator');

function readConfigAt(dir) {
  const p = path.join(dir, CONFIG_FILE);
  let raw;
  try { raw = fs.readFileSync(p, 'utf8'); } catch (e) { return null; } // absent
  try { return JSON.parse(raw) || {}; }
  catch (e) { console.warn(`[bridge] ${p} is not valid JSON (${e.message}) — ignored`); return null; }
}

// → every config found, global first. Empty array = no file anywhere.
function readConfigs() {
  return [readConfigAt(GLOBAL_DIR), readConfigAt(Editor.Project.path)].filter(Boolean);
}
// One merged view for simple keys (most specific wins).
function config() {
  return Object.assign({}, ...readConfigs());
}

// ── the server ───────────────────────────────────────────────────────────────
let server = null;
let boundPort = null; // the actually-bound port (auto-incremented from PORT if taken)
let token = null;     // per-session secret; required on every route except /ready (which hands it out)
const PORT = Number(process.env.COCOS_BRIDGE_PORT) || 3789;
const PORT_MAX = PORT + 49; // try 3789..3838 before giving up (50 editor windows)

const cocosVersion = () => { try { return Editor.App.version || '?'; } catch (e) { return '?'; } };
const sendJson = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => ok(s || '{}')); });

// Bind `server` from `port` upward, skipping ports in use (EADDRINUSE), so
// several editor windows each get their own. done(boundPort) | done(null).
//
// NOTE the success handler is an explicit `once('listening')` that the error path
// REMOVES — not the `listen(port, host, cb)` callback form. That callback is just
// a 'listening' listener and it is NOT removed when the attempt fails, so every
// retry left one behind: with 5 ports taken, the 6th bind fired all six, printing
// six "on http://…" lines and calling done() first with 4700 — a port nothing was
// listening on — while the server was really on 4705.
function listenFrom(srv, port, done) {
  const onErr = (e) => {
    srv.removeListener('listening', onOk);
    if (e && e.code === 'EADDRINUSE' && port < PORT_MAX) { listenFrom(srv, port + 1, done); return; }
    console.error('[bridge] listen failed:', e); server = null; boundPort = null; if (done) done(null);
  };
  const onOk = () => {
    srv.removeListener('error', onErr);
    srv.on('error', (e) => console.error('[bridge] server error:', e));
    boundPort = port;
    console.log(`[bridge] on http://127.0.0.1:${port}`);
    if (done) done(port);
  };
  srv.once('error', onErr);
  srv.once('listening', onOk);
  srv.listen(port, '127.0.0.1');
}

// Build THIS editor's open project, so the ALREADY-OPEN editor does the work
// (~15s on a warm library) instead of `CocosCreator --build` booting a second
// headless instance for minutes and racing this one over library/.
//
// This drives `add-task`, and deliberately NOT the builder's `command-build` (the
// entry the official CLI uses) — command-build stashes its options in a MODULE-LEVEL
// latch (`commandBuildOptions`) that the builder's own `asset-db:ready` /
// `programming:pack-build-end` broadcast handlers re-fire from. Harmless in the
// one-shot headless process it was written for (it exits), but in a long-running
// editor the build's own script-pack re-arms it and it rebuilds FOREVER (verified
// the hard way: one call → an endless ~15s rebuild loop). add-task just pushes it.
//
// The cost of skipping command-build: none of its normalization runs, so supply
// the defaults it would have. `platform` it hard-requires; `outputName` it
// defaults to the platform. Anything else falls back to the Build panel's saved
// settings. On failure the caller gets the exit code — read
// `<project>/temp/builder/log` yourself for the reason (it is megabytes; parsing
// it is not the bridge's job).
async function buildOp(b) {
  if (!b || !b.platform) return { error: 'platform is required (e.g. "web-mobile")' };
  const opts = Object.assign({ outputName: b.platform }, b.options || {}, { platform: b.platform });
  if (b.debug !== undefined) opts.debug = !!b.debug;
  // add-task(options, wait): wait → resolves with the task's exit code when the
  // build finishes; else resolves false the moment the task is queued.
  const r = await Editor.Message.request('builder', 'add-task', opts, b.wait === true);
  if (b.wait !== true) return { started: true, platform: opts.platform };
  return { ok: !r, code: r == null ? 0 : r, platform: opts.platform, outputName: opts.outputName }; // success resolves falsy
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

async function handle(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  // /ready is the only unauthenticated route — it hands the per-session token to a
  // LOCAL client that can READ the response body. A cross-origin webpage can POST
  // here but the browser blocks it from reading the body, so it can't learn the
  // token; every other route requires it, so a malicious page's blind CSRF POST
  // is rejected — /build in particular, which a page could otherwise use to make
  // the editor rebuild on a loop.
  const sent = req.headers['x-bridge-token'] || req.headers['x-coir-token']; // x-coir-token: pre-split clients
  if (req.url !== '/ready' && (!token || sent !== token)) {
    return sendJson(res, 401, { error: 'missing or invalid X-Bridge-Token — re-read it from /ready (it rotates per start)' });
  }
  let b; try { b = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: 'bad JSON body' }); }
  const A = (m, ...a) => Editor.Message.request('asset-db', m, ...a);
  switch (req.url) {
    // Unconditional re-import of an asset the DB ALREADY has (the validity gate:
    // a malformed file fails to import here). It cannot see a file the DB has
    // never imported, and asset-db answers a stray URL with a silent no-op — so
    // check first and say so, instead of reporting a success that never happened.
    case '/reimport': {
      const known = await A('query-uuid', b.url).catch(() => null);
      if (!known) return sendJson(res, 200, { ok: false, error: `asset-db doesn't know ${b.url} — it was never imported; use /refresh (reimport-asset only re-runs an existing import)` });
      await A('reimport-asset', b.url);
      return sendJson(res, 200, { ok: true, uuid: known });
    }
    // Rescan this path from disk — the route for a file touched BEHIND the
    // editor's back. It picks up an externally ADDED or DELETED file (which
    // /reimport can't) as well as a modified one, and takes a file OR a directory
    // URL. Needed because the editor's own watcher only drains its queue when the
    // window takes FOCUS; this drains it on demand, unfocused (measured on 3.8.8
    // and 3.5.2: new/modified/deleted all land within a second, no focus).
    // It is also the only thing that triggers a script COMPILE.
    case '/refresh': {
      await A('refresh-asset', b.url);
      return sendJson(res, 200, { ok: true, uuid: await A('query-uuid', b.url).catch(() => null) }); // uuid null = gone (deleted); a directory DOES have one
    }
    case '/ready':       { let ready = true; try { ready = await A('query-ready'); } catch (e) { /* */ } return sendJson(res, 200, { ready, version: cocosVersion(), project: Editor.Project.path, token }); }
    case '/uuid':        return sendJson(res, 200, { uuid: await A('query-uuid', b.url).catch(() => null) });
    case '/build':       return sendJson(res, 200, await buildOp(b));
    case '/build-tasks': return sendJson(res, 200, await buildTasksOp());
    default:             return sendJson(res, 404, { error: `unknown route ${req.url}` });
  }
}

exports.methods = {
  // Start/stop the bridge (menu Bridge ▸ start / stop, or auto on load via
  // cocos-bridge.json). Resolves to the live status so a caller gets the port.
  start() {
    if (server) return { running: true, port: boundPort, version: cocosVersion(), project: Editor.Project.path };
    token = crypto.randomBytes(18).toString('hex'); // fresh per start; clients re-read it from /ready
    server = http.createServer((req, res) =>
      handle(req, res).catch((e) => { try { sendJson(res, 200, { error: String((e && e.message) || e) }); } catch (_) { /* */ } }));
    server.unref();
    const from = Number(config().port) || PORT;
    return new Promise((resolve) => listenFrom(server, from, (port) =>
      resolve({ running: port != null, port, version: cocosVersion(), project: Editor.Project.path })));
  },
  stop() {
    if (server) { try { server.close(); } catch (e) { /* */ } server = null; boundPort = null; token = null; console.log('[bridge] stopped'); }
    return { running: false };
  },
  status() { return { running: !!server, port: boundPort, version: cocosVersion(), project: Editor.Project.path }; },
};

exports.load = function () {
  // cocos-bridge.json present → bring the bridge up with the editor, so an
  // external tool finds an endpoint without anyone clicking a menu first.
  // `autoStart` is taken from the MOST SPECIFIC file that states it, so a project
  // can opt out of a global install (and vice versa).
  const cfgs = readConfigs();
  const autoStart = cfgs.map((c) => c.autoStart).filter((v) => v !== undefined).pop();
  if (cfgs.length && autoStart !== false) {
    Promise.resolve(exports.methods.start())
      .then((s) => { if (!s || !s.running) console.warn(`[bridge] auto-start: no free port in ${PORT}..${PORT_MAX}`); })
      .catch((e) => console.error('[bridge] auto-start failed:', e));
  }
};

exports.unload = function () {
  if (server) { try { server.close(); } catch (e) { /* */ } server = null; boundPort = null; token = null; }
};
