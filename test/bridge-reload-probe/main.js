'use strict';
// Test fixture for cocos-bridge /reload-extension. Each of main / scene / panel
// writes ITS OWN copy of VER to .out/ when it loads, so the test can tell which
// parts really picked up new code. test/reload-extension.mjs rewrites VER.
const fs = require('fs');
const path = require('path');
const VER = 'v0';
const OUT = path.join(__dirname, '.out');

exports.methods = {};
exports.load = function () {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'main.txt'), VER);
  // Open the panel only when the test asks for it (the flag is consumed): a panel
  // that is open again after the reload under test must be the bridge's doing.
  const flag = path.join(OUT, 'open-on-next-load');
  if (fs.existsSync(flag)) {
    fs.unlinkSync(flag);
    Editor.Panel.open('bridge-reload-probe');
  }
};
exports.unload = function () {};
