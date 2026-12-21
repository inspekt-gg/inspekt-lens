#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');

const suites = [__dirname, path.join(__dirname, 'extension')]
  .flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('-test.js')).sort().map((f) => path.join(dir, f)));

let passed = 0;
const failed = [];
for (const file of suites) {
  const name = path.relative(__dirname, file).split(path.sep).join('/');
  const { status, stdout, stderr } = spawnSync(process.execPath, [file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const count = /(\d+) passed, (\d+) failed\s*$/.exec(stdout);
  if (count) passed += Number(count[1]);
  if (status !== 0 || !count) {
    failed.push(name);
    console.log(`${stdout}${stderr}`);
  }
  console.log(`${name}: ${count ? count[0].trim() : `exit ${status}, no result`}`);
}

console.log(`\n${passed} checks passed in ${suites.length} suites${failed.length ? `. FAILED: ${failed.join(', ')}` : ''}`);
process.exitCode = failed.length ? 1 : 0;
