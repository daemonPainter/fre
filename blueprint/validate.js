#!/usr/bin/env node
'use strict';
// Usage: node blueprint/validate.js [id ...]   (no id checks every asset)
const fs = require('fs');
const path = require('path');
const Module = require('module');

// Obsidian does not exist outside the app: an empty Plugin class is enough.
const load = Module._load;
Module._load = function (name, ...rest) {
  return name === 'obsidian' ? { Plugin: class {} } : load.call(this, name, ...rest);
};
const fre = require('../main.js');

const dir = path.join(__dirname, '..', 'assets');
let ids = process.argv.slice(2);
if (!ids.length) ids = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
let failures = 0;
for (const id of ids) {
  try {
    const dict = JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8'));
    if (dict.id !== id) throw new Error('"id" differs from the file name.');
    fre._registerAsset(dict, fs.readFileSync(path.join(dir, id + '.svg'), 'utf8'));
    console.log('OK     ' + id);
  } catch (e) {
    failures++;
    console.log('ERROR  ' + id + ': ' + e.message);
  }
}
process.exit(failures ? 1 : 0);
