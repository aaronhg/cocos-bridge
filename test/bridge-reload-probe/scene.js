'use strict';
const fs = require('fs');
const path = require('path');
const VER = 'v0';

exports.methods = {};
exports.load = function () {
  fs.mkdirSync(path.join(__dirname, '.out'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '.out', 'scene.txt'), VER);
};
exports.unload = function () {};
