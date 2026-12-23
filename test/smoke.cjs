'use strict';
// main.js once through, on the Node that runs this: for 14.16, the one in Cocos 3.5.2, which has no node:test.
const assert = require('assert'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
process.on('unhandledRejection', (e) => { console.error(e); process.exit(1); }); // Node 14 only warns

const tmp = process.env.HOME = process.env.USERPROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-bridge-smoke-'));
process.on('exit', () => fs.rmdirSync(tmp, { recursive: true }));
process.env.COCOS_BRIDGE_PORT = String(20000 + (process.pid % 900)); // below the blocks of helper.mjs, and never a real editor's
const replies = { 'query-ready': true, 'query-uuid': 'u', 'add-task': 36 };
global.Editor = {
  App: { version: '3.5.2' }, Project: { path: tmp }, Package: { getPackages: () => [{ name: 'other', path: tmp }] }, Panel: { has: async () => false },
  Message: { request: async (to, message) => replies[message] },
};
const { methods } = require('../main.js');
const post = (port, route, body, token = '') => new Promise((ok, no) => {
  http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: { 'x-bridge-token': token } }, (res) => {
    res.on('data', (d) => ok(JSON.parse(d)));
  }).on('error', no).end(JSON.stringify(body));
});
(async () => {
  for (let turn = 0; turn < 2; turn++) { // start, stop, start again
    const { port } = await methods.start(), { token } = await post(port, '/ready', {});
    for (const [route, body] of [['/refresh', { url: 'db://a' }], ['/build', { platform: 'p', wait: true }], ['/reload-extension', { name: 'other' }]]) {
      assert.strictEqual((await post(port, route, body, token)).ok, true, route);
    }
    assert.ok((await post(port, '/uuid', { url: 'db://a' })).error, 'no token');
    methods.stop();
    await assert.rejects(post(port, '/ready', {}), /ECONNREFUSED/);
  }
  console.log(`smoke: ok on Node ${process.version}`);
})();
