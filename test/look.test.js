// One list of colours for web pages, PDF, Word and icon, and every pair of text and ground is readable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { color } from '../src/colors.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [dark, bright] = [light(color[a]), light(color[b])].sort((x, y) => x - y); return (bright + 0.05) / (dark + 0.05); };

test('colours are written only at the top of style.css', () => {
  const rest = read('public/style.css').replace(/:root \{[\s\S]*?\n\}/, '');
  assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b(?![^{}]*\{)|\brgba?\(|\bhsla?\(/gi), null);
  const code = ['src', 'public/ui'].flatMap((dir) => readdirSync(new URL(`../${dir}`, import.meta.url)).map((f) => `${dir}/${f}`));
  for (const path of code) assert.doesNotMatch(read(path), /['"`:]#?[0-9a-f]{6}['"`;]/i, path);
  assert.doesNotMatch(read('public/start.css'), /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  for (const path of ['public/index.html', 'public/donate.html', 'public/admin.html']) assert.match(read(path), new RegExp(`theme-color" content="${color.navy}"`));
  assert.deepEqual(Object.fromEntries([...read('DESIGN.md').matchAll(/^  ([\w-]+): "(#[0-9a-f]{6})"$/gm)].map((m) => m.slice(1))), color);
  assert.deepEqual([...new Set(read('public/icon.svg').match(/#[0-9a-f]{6}/g))], [color.navy, color.orange]);
});

test('text can be read on its ground', () => {
  const text = [['ink', 'white'], ['ink', 'canvas'], ['ink', 'tint'], ['mute', 'white'], ['mute', 'canvas'], ['mute', 'tint'], ['navy', 'white'], ['navy', 'tint'], ['blue', 'white'], ['blue', 'canvas'], ['blue', 'tint'], ['bad', 'white'],
    ['navy', 'orange'], ['white', 'navy'], ['white', 'navy-2'], ['on-navy', 'navy'], ['orange', 'navy'], ['white', 'bad'], ['ok', 'ok-soft'], ['warn', 'warn-soft'], ['bad', 'bad-soft']];
  for (const [a, b] of text) assert.ok(contrast(a, b) >= 4.5, `${a} on ${b}: ${contrast(a, b).toFixed(2)}`);
  for (const [a, b] of [['edge', 'white'], ['blue', 'canvas'], ['mark', 'white']]) assert.ok(contrast(a, b) >= 3, `${a} on ${b}: ${contrast(a, b).toFixed(2)}`); // borders of fields, focus ring, bars
});
