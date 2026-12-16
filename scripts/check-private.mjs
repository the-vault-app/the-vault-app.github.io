// Refuses to let anything personal reach GitHub.
// Looks at every file git would publish and at the built app. With --push, also at every commit about to be sent.
// What is personal is listed in private/, which git ignores:
//   words.txt            names, streets, account digits...
//   from-statements.txt  amounts and shop numbers of the real statements, written by `npm test`
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const BANNED_NAMES = [
  /\.(pdf|xlsx?|xlsm|csv|tsv|ofx|qfx|qif)$/i,
  /^vault-backup/i,
  /^\.env(\.|$)/i,
];
const BANNED_FOLDERS = /(^|\/)(private|docs)\//i;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+\.(?!invalid\b|test\b|example\b)[a-z.]{2,}/i;
// 13 to 19 digits, or the usual groups of four.
const ACCOUNT_NUMBER = /(?<![\d.])(?:\d{13,19}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7})(?![\d.])/;
// The lock file only describes public packages: skip checksums and maintainers' notices.
const LOCK_NOISE = /"(integrity|deprecated)":\s*"(?:[^"\\]|\\.)*"/g;

const fold = (text) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string[]} words
 * @param {string[]} details
 */
const patternsOf = (words, details) => [
  ...words.map((word, i) => ({
    why: `private word no. ${i + 1} in private/words.txt`,
    short: word.trim().length < 5,
    test: new RegExp(`(?<![a-z0-9])${escape(fold(word.trim()))}(?![a-z0-9])`),
  })),
  // Mostly amounts, so not a piece of a longer number either.
  ...details.map((detail, i) => ({
    why: `line ${i + 1} of private/from-statements.txt`,
    short: true,
    test: new RegExp(`(?<![a-z0-9]|\\d[.,])${escape(fold(detail.trim()))}(?![a-z0-9]|[.,]\\d)`),
  })),
];

/**
 * Built files are only checked for words: they are full of numbers, and some look like an amount by chance.
 * @param {{ root: string, files: string[], words: string[], details?: string[], built?: string[] }} input
 */
export function findPrivate({ root, files, words, details = [], built = [] }) {
  const inCode = patternsOf(words, details);
  const inBuilt = patternsOf(words, []);
  const problems = [];
  const look = (file, isBuilt) => {
    const path = file.replaceAll('\\', '/');
    if (!isBuilt && (BANNED_NAMES.some((ban) => ban.test(basename(path))) || BANNED_FOLDERS.test(path))) {
      problems.push({ file, why: 'this kind of file must stay on the PC' });
      return;
    }
    const binary = /\.(png|jpe?g|webp|woff2?|ico)$/i.test(path);
    let text = readFileSync(join(root, file), binary ? 'latin1' : 'utf8');
    if (basename(path) === 'package-lock.json') text = text.replace(LOCK_NOISE, '');
    const folded = fold(text);
    const line = (at) => folded.slice(0, at).split('\n').length;
    if (!binary && !isBuilt) {
      const email = folded.match(EMAIL);
      if (email) problems.push({ file, line: line(email.index), why: 'email address' });
      const number = folded.match(ACCOUNT_NUMBER);
      if (number) problems.push({ file, line: line(number.index), why: 'looks like a card or account number' });
    }
    for (const { why, short, test } of isBuilt ? inBuilt : inCode) {
      if (binary && short) continue;
      const hit = folded.match(test) ?? fold(path).match(test);
      if (hit) problems.push({ file, line: line(hit.index), why });
    }
  };
  for (const file of files) look(file, false);
  for (const file of built) look(file, true);
  return problems;
}

/**
 * Everything a push would show: old versions of files, files that were taken out, names and messages.
 * `refs` is what git hands to the pre-push hook: local name, commit, name online, commit online.
 * @param {{ root: string, refs: string, words: string[], details?: string[] }} input
 */
export function findInPush({ root, refs, words, details = [] }) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 30 });
  const problems = [];
  for (const [, commit, branch] of refs.split('\n').map((line) => line.split(' '))) {
    if (!commit || /^0+$/.test(commit)) continue;
    const isBuilt = branch === 'refs/heads/gh-pages';
    const file = `commits for ${branch}`;
    const sent = [commit, '--not', '--remotes'];
    // The PDF reader is a public file, checked byte for byte when the app is built.
    const paths = isBuilt ? ['--', '.', ':(exclude)assets/pdf.worker*.mjs'] : [];
    // Only what is added counts: taking something private out must stay possible.
    const added = git('log', '-p', '-m', '-U0', '--no-color', '--no-ext-diff', '--format=', ...sent, ...paths)
      .split('\n')
      .filter((line) => /^(\+|rename to|Binary files)/.test(line));
    const text = fold([git('log', '--format=%an%n%cn%n%B', ...sent), ...added].join('\n').replace(LOCK_NOISE, ''));
    for (const { why, test } of patternsOf(words, isBuilt ? [] : details)) if (test.test(text)) problems.push({ file, why });
    if (!isBuilt && ACCOUNT_NUMBER.test(text)) problems.push({ file, why: 'looks like a card or account number' });
    const emails = git('log', '--format=%ae%n%ce', ...sent).split('\n').filter(Boolean);
    if (emails.some((email) => !email.endsWith('.invalid'))) problems.push({ file, why: 'a commit carries a real email address' });
  }
  return problems;
}

/**
 * Built files that are byte for byte a file from a public package, so nothing personal can be in them.
 * @param {{ root: string, built: string[], originals: string[] }} input
 */
export function publicCopies({ root, built, originals }) {
  const hash = (file) => createHash('sha256').update(readFileSync(join(root, file))).digest('hex');
  const known = new Set(originals.filter((file) => existsSync(join(root, file))).map(hash));
  return built.filter((file) => known.has(hash(file)));
}

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

function main() {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const [words, details] = ['words.txt', 'from-statements.txt'].map((name) => {
    const list = join(root, 'private', name);
    if (!existsSync(list)) {
      console.error(`STOP: private/${name} is missing, so personal details cannot be checked.`);
      process.exit(1);
    }
    return readFileSync(list, 'utf8')
      .split(/\r?\n/)
      .map((word) => word.trim())
      .filter((word) => word && !word.startsWith('#'));
  });
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((file) => file && existsSync(join(root, file)));
  const dist = join(root, 'dist');
  const everything = existsSync(dist) ? walk(dist).map((path) => relative(root, path)) : [];
  // Its font tables hold thousands of numbers, and some look like private ones by chance.
  const copies = publicCopies({ root, built: everything, originals: ['node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'] });
  const built = everything.filter((file) => !copies.includes(file));
  const problems = findPrivate({ root, files, words, details, built });
  if (process.argv.includes('--push')) problems.push(...findInPush({ root, refs: readFileSync(0, 'utf8'), words, details }));

  if (problems.length) {
    console.error(`STOP: ${problems.length} private item(s) found. Nothing should be pushed.`);
    for (const { file, line, why } of problems) console.error(`  ${file}${line ? `:${line}` : ''}  ${why}`);
    process.exit(1);
  }
  console.log(`Private data check: clean (${files.length} files, ${built.length} built files, ${words.length} private words, ${details.length} statement details; ${copies.length} untouched public file skipped).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
