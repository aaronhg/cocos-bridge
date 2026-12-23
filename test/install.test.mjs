// The two installers, from a copy of this checkout, into temp folders. They run `rm -rf`, so this is about what they delete.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { boot, autoStart, ROOT, TMP } from './helper.mjs';

const SHIPPED = ['i18n', 'main.js', 'package.json'];
const GLOBAL = 'home/.CocosCreator/extensions/cocos-bridge', LOCAL = 'project/extensions/cocos-bridge';

function setup(...editors) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'with space '))), at = (...p) => path.join(dir, ...p);
  const checkout = (to) => { for (const f of [...SHIPPED, 'install.sh', 'install-global.sh', 'cocos-bridge.default.json']) fs.cpSync(path.join(ROOT, f), at(to, f), { recursive: true }); };
  checkout('checkout');
  for (const d of ['project/assets', 'home', ...editors.map((v) => `editors/${v}`)]) fs.mkdirSync(at(d), { recursive: true });
  // `script` from `from`, as a relative path; CDPATH makes `cd` print
  const run = (script, from = 'checkout') => {
    const r = spawnSync('bash', [path.join(from, script), ...(script === 'install.sh' ? [at('project')] : [])], { encoding: 'utf8', cwd: dir, env: { CDPATH: '.', PATH: process.env.PATH, HOME: at('home'), COCOS_DIR: at('editors') } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { at, checkout, run };
}

test('install.sh: a copy that runs; again, and old files go but the config stays', async (t) => {
  const { at, run } = setup(), dest = at(LOCAL), config = at('project/cocos-bridge.json');
  const first = run('install.sh');
  assert.equal(first.code, 0, first.out);
  assert.deepEqual(fs.readdirSync(dest).sort(), SHIPPED);
  const { main } = boot(t, { file: path.join(dest, 'main.js'), config: fs.readFileSync(config, 'utf8') });
  assert.equal((await autoStart(main)).running, true, 'the config it wrote starts it');

  fs.writeFileSync(path.join(dest, 'old.js'), ''); fs.writeFileSync(config, 'mine');
  assert.equal(run('install.sh').code, 0);
  assert.deepEqual([fs.readdirSync(dest).sort(), fs.readFileSync(config, 'utf8')], [SHIPPED, 'mine']);
});

test('install-global.sh: links for the old global folder and each editor from 3.8 on; the config stays', () => {
  const { at, run } = setup('3.5.2', '3.7.4', '3.8.0', '3.10.1', 'other'), home = (p) => at('home/.CocosCreator', p);
  for (const from of ['checkout', GLOBAL]) { // the second time through its own link
    const r = run('install-global.sh', from);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(fs.readdirSync(home('builtin-extensions')).sort(), ['3.10.1', '3.8.0']);
    for (const d of ['extensions', 'builtin-extensions/3.8.0', 'builtin-extensions/3.10.1']) assert.equal(fs.readlinkSync(home(`${d}/cocos-bridge`)), at('checkout'));
    if (from === 'checkout') fs.writeFileSync(home('cocos-bridge.json'), 'mine');
  }
  assert.equal(fs.readFileSync(home('cocos-bridge.json'), 'utf8'), 'mine');
});

// A clone in the extensions folder may hold work that was never pushed.
test('only a link or an installed copy is replaced', () => {
  for (const [script, dest] of [['install.sh', LOCAL], ['install-global.sh', GLOBAL]]) {
    for (const [what, fill, from] of [
      ['this checkout', () => {}, dest],
      ['another checkout', (at) => fs.mkdirSync(at(dest, '.git'))],
      ['something else', (at) => fs.writeFileSync(at(dest, 'package.json'), '{ "name": "other" }')],
    ]) {
      const { at, checkout, run } = setup();
      checkout(dest); fill(at);
      const files = () => fs.readdirSync(at(), { recursive: true }).sort(), before = files();
      assert.equal(run(script, from).code, 1, `${script}, ${what}`);
      assert.deepEqual(files(), before, `${script}, ${what}`);
    }
    const { at, run } = setup();
    fs.mkdirSync(at('dev')); fs.writeFileSync(at('dev/work.js'), '');
    fs.mkdirSync(path.dirname(at(dest)), { recursive: true }); fs.symlinkSync(at('dev'), at(dest));
    assert.equal(run(script).code, 0);
    assert.deepEqual(fs.readdirSync(at('dev')), ['work.js'], `${script}: only the link goes`);
    assert.ok(fs.existsSync(at(dest, 'main.js')));
  }
});
