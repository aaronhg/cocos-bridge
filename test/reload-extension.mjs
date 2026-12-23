#!/usr/bin/env node
// Live test for /reload-extension against a RUNNING editor.
//
//   node test/reload-extension.mjs --install <project>   copy the probe into <project>/extensions
//                                                       (then restart that editor once: a NEW
//                                                       extension is only registered at startup)
//   node test/reload-extension.mjs <project>             run the test
//   node test/reload-extension.mjs --uninstall <project> remove the probe again
//
// The bridge must be the updated one and running for <project> (found by scanning
// /ready on 3789..3838). Passes when main, scene script and panel ALL run the new
// code after one call, by name and by path, and the bad inputs are refused.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROBE = 'bridge-reload-probe';
const [flag, arg] = process.argv[2] && process.argv[2].startsWith('--') ? process.argv.slice(2) : [null, process.argv[2]];
if (!arg) {
  console.error('usage: node test/reload-extension.mjs [--install|--uninstall] <project>');
  process.exit(2);
}
const project = path.resolve(arg);
const dest = path.join(project, 'extensions', PROBE);

if (flag === '--install') {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(HERE, PROBE), dest, { recursive: true });
  console.log(`✓ copied → ${dest}\n  restart the editor for ${project} once, then run without --install`);
  process.exit(0);
}
if (flag === '--uninstall') {
  fs.rmSync(dest, { recursive: true, force: true });
  console.log(`✓ removed ${dest}`);
  process.exit(0);
}

const post = async (port, route, body, token) => {
  const r = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-bridge-token': token } : {}) },
    body: JSON.stringify(body || {}),
  });
  return r.json();
};

// The cocos-bridge for this project. Other bridges (e.g. coir's) answer /ready on
// the same ports, so also require that it knows the route under test.
async function findBridge() {
  for (let port = 3789; port <= 3838; port++) {
    const ready = await post(port, '/ready').catch(() => null);
    if (!ready || path.resolve(ready.project || '') !== project) continue;
    const probe = await post(port, '/reload-extension', {}, ready.token).catch(() => null);
    // An empty body must come back as THIS route's own refusal; any other answer
    // (404, or another bridge's 401 for a header it doesn't read) is not our bridge.
    if (probe && probe.ok === false && /required/.test(probe.error || '')) return { port, token: ready.token, version: ready.version };
  }
  return null;
}

const out = (k) => { try { return fs.readFileSync(path.join(dest, '.out', `${k}.txt`), 'utf8'); } catch (e) { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(k, want, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (out(k) === want) return true; await sleep(200); }
  return false;
}
function setVer(v) {
  for (const f of ['main.js', 'scene.js', 'panel.js']) {
    const p = path.join(dest, f);
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/const VER = '[^']*';/, `const VER = '${v}';`));
  }
}

let failed = 0;
const check = (ok, what, extra) => { console.log(`${ok ? '✓' : '✗'} ${what}${extra ? `  ${extra}` : ''}`); if (!ok) failed++; };

if (!fs.existsSync(dest)) { console.error(`✗ probe not installed: run with --install ${arg} first`); process.exit(2); }
const br = await findBridge();
if (!br) { console.error(`✗ no cocos-bridge with /reload-extension for ${project} on 3789..3838`); process.exit(2); }
console.log(`bridge :${br.port}  Cocos ${br.version}  ${project}`);
// Files put back under a probe the editor still has registered: load them once.
if (out('main') === null) { await post(br.port, '/reload-extension', { path: dest }, br.token); await sleep(2000); }
check(out('main') !== null, 'probe is loaded (wrote .out/main.txt)');

for (const by of ['name', 'path']) {
  // Setup: have the probe open its own panel on one reload, so it is open going in.
  const pre = `pre-${by}-${Date.now().toString(36)}`;
  setVer(pre);
  fs.mkdirSync(path.join(dest, '.out'), { recursive: true });
  fs.writeFileSync(path.join(dest, '.out', 'open-on-next-load'), '1');
  await post(br.port, '/reload-extension', { path: dest }, br.token);
  if (!(await waitFor('panel', pre))) { check(false, `by ${by}: setup could not open the probe panel`); continue; }
  // Let the panel stay open a while, as it would in real use. A panel window closed
  // within ~2s of opening trips an editor timer: 3.5.2 pops an "Object has been
  // destroyed" dialog, and 3.8.8 stalls the next open ~5s.
  await sleep(3000);

  const v = `${by}-${Date.now().toString(36)}`;
  setVer(v);
  const r = await post(br.port, '/reload-extension', by === 'name' ? { name: PROBE } : { path: dest }, br.token);
  check(r.ok === true, `by ${by}: reload ok`, r.ok ? '' : JSON.stringify(r));
  check((r.reopened || []).includes(PROBE), `by ${by}: open panel reported as reopened`, JSON.stringify(r.reopened));
  for (const k of ['main', 'scene', 'panel']) {
    const ok = await waitFor(k, v);
    check(ok, `by ${by}: ${k} runs the new code`, ok ? '' : `(has ${out(k)}, want ${v})`);
  }
  await sleep(3000); // same: the reopened panel must not be closed again right away
}

const bad = [
  [{}, /required/, 'no name or path'],
  [{ name: 'no-such-extension-xyz' }, /no registered extension/, 'unknown name'],
  [{ name: 'cocos-bridge' }, /itself/, 'the bridge itself'],
];
for (const [body, re, what] of bad) {
  const r = await post(br.port, '/reload-extension', body, br.token);
  check(r.ok === false && re.test(r.error || ''), `refuses ${what}`, r.error);
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
