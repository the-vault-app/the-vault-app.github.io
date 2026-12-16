import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { findInPush, findPrivate, publicCopies } from '../../scripts/check-private.mjs';

let dir: string;
const put = (name: string, content: string) => {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), content);
  return name;
};
const check = (files: string[], words: string[] = []) => findPrivate({ root: dir, files, words });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vault-gate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('a clean file passes', () => {
  expect(check([put('src/a.ts', 'export const week = 7;')], ['Rosalie'])).toEqual([]);
});

test('bank files, spreadsheets, backups and env files are refused by name', () => {
  const names = ['a.pdf', 'b.XLSX', 'c.csv', 'vault-backup-2030-01-01.txt', '.env.local', 'private/x.json'];
  expect(check(names.map((n) => put(n, 'x'))).map((p) => p.file)).toEqual(names);
});

test('an email address is refused', () => {
  expect(check([put('src/a.ts', `// ask someone${'@'}gmail.com`)])).toHaveLength(1);
});

test('a card or account number is refused, with or without spaces', () => {
  const card = ['4111', '1111', '1111', '1111'];
  expect(check([put('a.ts', card.join(' '))])).toHaveLength(1);
  expect(check([put('b.ts', card.join(''))])).toHaveLength(1);
});

test('a private word is refused whatever its case or accents', () => {
  expect(check([put('a.ts', 'const city = "MONTRÉAL-NORD"')], ['montreal-nord'])).toHaveLength(1);
});

test('a private word is only matched as a whole word', () => {
  expect(check([put('a.ts', 'const x = 17090;')], ['7090'])).toEqual([]);
  expect(check([put('b.ts', 'const x = 7090;')], ['7090'])).toHaveLength(1);
});

test('checksums in the lock file are not mistaken for private numbers', () => {
  const lock = '{"integrity": "sha512-aa/7090+bb==", "version": "1.2.3"}';
  expect(check([put('package-lock.json', lock)], ['7090'])).toEqual([]);
});

test('the report never repeats the private word itself', () => {
  const [problem] = check([put('a.ts', 'hello Rosalie')], ['Rosalie']);
  expect(JSON.stringify(problem)).not.toMatch(/rosalie/i);
});

test('amounts and shop numbers are looked for in the code, not in built files full of numbers', () => {
  const details = ['12.34', 'librairie #77'];
  const code = [put('a.ts', "buy('Xpos Librairie #77', 900)"), put('b.ts', 'const cents = [0.1234, 112.34, 12.345];'), put('c.ts', 'pay(12.34)')];
  const built = [put('dist/a.js', 'x=[12.34,56]')];
  expect(findPrivate({ root: dir, files: code, words: [], details, built }).map((p) => p.file)).toEqual(['a.ts', 'c.ts']);
});

describe('what a push would send', () => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=none', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (content: string, { file = 'a.ts', message = 'step', email = 'build@app.invalid' } = {}) => {
    put(file, content);
    git('add', '.');
    git('-c', 'user.name=Build', '-c', `user.email=${email}`, 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const push = (commit: string, to = 'refs/heads/main') => findInPush({ root: dir, refs: `refs/heads/any ${commit} ${to} ${'0'.repeat(40)}\n`, words: ['Rosalie'], details: ['12.34'] });
  beforeEach(() => void git('init', '-q'));

  test('clean commits pass', () => {
    commit('one');
    expect(push(commit('two'))).toEqual([]);
  });

  test('an old version of a file counts, even when the latest one is clean', () => {
    commit('hello Rosalie');
    expect(push(commit('hello'))).toHaveLength(1);
    commit('pay(12.34)');
    expect(push(commit('pay(0)'))).toHaveLength(2);
  });

  test('so does a file that was taken out', () => {
    commit('hello Rosalie', { file: 'b.ts' });
    git('rm', '-q', 'b.ts');
    expect(push(commit('hello'))).toHaveLength(1);
  });

  test('so does a message', () => {
    commit('hi', { message: 'for Rosalie' });
    expect(push(commit('hello'))).toHaveLength(1);
  });

  test('a commit under a real email address is refused', () => {
    expect(push(commit('hello', { email: `someone${'@'}gmail.com` }))).toHaveLength(1);
  });

  test('what is already online is not looked at again', () => {
    git('update-ref', 'refs/remotes/origin/main', commit('hello Rosalie'));
    git('rm', '-q', 'a.ts');
    expect(push(commit('hello', { file: 'b.ts' }))).toEqual([]);
  });

  test('taking a branch offline sends nothing', () => {
    expect(push('0'.repeat(40))).toEqual([]);
  });

  test('the built app is checked for words, not for numbers', () => {
    expect(push(commit('x=[12.34]'), 'refs/heads/gh-pages')).toEqual([]);
    expect(push(commit('x="Rosalie"'), 'refs/heads/gh-pages')).toHaveLength(1);
  });
});

test('only a built file identical to a public package can be skipped', () => {
  const widths = 'const widths = [1.21, 1.7090, .94];';
  const originals = [put('node_modules/reader/worker.mjs', widths), 'node_modules/gone.mjs'];
  const same = put('dist/worker-1.mjs', widths);
  const changed = put('dist/worker-2.mjs', `${widths} // `);
  expect(publicCopies({ root: dir, built: [same, changed], originals })).toEqual([same]);
});
