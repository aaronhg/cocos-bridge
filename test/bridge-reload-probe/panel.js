'use strict';
const fs = require('fs');
const path = require('path');
const VER = 'v0';

// Plain object, not Editor.Panel.define: the same file has to load on 3.5 and 3.8.
module.exports = {
  template: '<div style="padding:8px">bridge-reload-probe (test fixture)</div>',
  ready() {
    fs.mkdirSync(path.join(__dirname, '.out'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, '.out', 'panel.txt'), VER);
  },
};
