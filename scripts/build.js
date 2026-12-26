#!/usr/bin/env node
'use strict';
// Builds dist/main.js: the plugin with every blank of assets/ inside, because
// an Obsidian release only ships main.js, manifest.json and styles.css.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const load = Module._load;
Module._load = function (name, ...rest) {
  return name === 'obsidian' ? { Plugin: class {} } : load.call(this, name, ...rest);
};

const root = path.join(__dirname, '..');
const assets = path.join(root, 'assets');
const PLACEHOLDER = 'const BUNDLED_ASSETS = null;';

const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
if (source.split(PLACEHOLDER).length !== 2) throw new Error('main.js must contain "' + PLACEHOLDER + '" once.');
const fre = require('../main.js');

const bundle = [];
for (const file of fs.readdirSync(assets).filter((f) => f.endsWith('.json')).sort()) {
  const dict = JSON.parse(fs.readFileSync(path.join(assets, file), 'utf8'));
  if (file !== dict.id + '.json') throw new Error(file + ': the file name must be <id>.json.');
  const svg = fs.readFileSync(path.join(assets, dict.id + '.svg'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<metadata[\s>][\s\S]*?<\/metadata>/g, '')
    .replace(/>\s+</g, '><')
    .trim();
  try {
    fre._registerAsset(dict, svg);
  } catch (e) {
    throw new Error(file + ': ' + e.message);
  }
  bundle.push([dict, svg]);
}
if (!bundle.length) throw new Error('No blanks found in assets/.');

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(
  path.join(root, 'dist', 'main.js'),
  source.replace(PLACEHOLDER, () => 'const BUNDLED_ASSETS = ' + JSON.stringify(bundle) + ';')
);
console.log('dist/main.js: ' + bundle.length + ' blanks');
