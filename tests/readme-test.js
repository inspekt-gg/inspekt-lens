#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { check, ok, report } = require('./lib/check');

const ROOT = path.join(__dirname, '..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const readme = read('README.md');
const { version } = JSON.parse(read('extension/manifest.json'));

console.log('\n1. the links to code');
const links = [...readme.matchAll(/\[`([^`]+)`\]\((?!https?:)([^)#]+)(?:#L(\d+))?\)/g)];
ok('the README links to lines of the code', links.filter(([, , , line]) => line).length > 10);
for (const [, code, file, line] of links) {
  if (line) ok(`${file}#L${line} holds ${code}`, (read(file).split('\n')[Number(line) - 1] ?? '').includes(code));
  else ok(`${file} exists`, existsSync(path.join(ROOT, file)));
}

console.log('\n2. the version');
check('package.json has the manifest\'s version', JSON.parse(read('package.json')).version, version);
check('the changelog starts with it', /^## (\S+) - \d{4}-\d{2}-\d{2}$/m.exec(read('CHANGELOG.md'))?.[1], version);
check('every version number in the README is it', [...new Set([...readme.matchAll(/(?<=(?:version |\/|chrome-|firefox-))(\d+\.\d+\.\d+)(?![\d.])/gi)].map((m) => m[1]))], [version]);

console.log('\n3. the sums');
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'extension-build.js')], { stdio: 'ignore' });
for (const browser of ['chrome', 'firefox']) {
  const name = `inspekt-lens-${browser}-${version}.zip`;
  const sum = createHash('sha256').update(readFileSync(path.join(ROOT, 'dist', name))).digest('hex');
  ok(`${name} is ${sum}`, readme.includes(`${sum}  ${name}`));
}

process.exitCode = report() ? 1 : 0;
