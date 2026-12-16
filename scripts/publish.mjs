// Puts the built app online: the files in dist/, and nothing else, become the gh-pages branch of `origin`.
// Run it with `npm run publish:app`, which builds first. The branch you are working on isn't touched.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const git = (args, env = {}) => execFileSync('git', args, { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const root = git(['rev-parse', '--show-toplevel']);
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('STOP: there is no build yet.');
  process.exit(1);
}
execFileSync(process.execPath, [join(root, 'scripts', 'check-private.mjs')], { cwd: root, stdio: 'inherit' });

// A list of files of its own, so the real one stays as it is.
const index = join(root, '.git', 'publish-index');
const own = { GIT_INDEX_FILE: index };
rmSync(index, { force: true });
git(['--work-tree', dist, 'add', '--all', '--force', '.'], own);
const tree = git(['write-tree'], own);
rmSync(index, { force: true });

git(['fetch', '--quiet', 'origin']);
const online = git(['for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/gh-pages']);
if (online && git(['rev-parse', `${online}^{tree}`]) === tree) {
  console.log('Already online, nothing changed.');
  process.exit(0);
}
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const commit = git(['commit-tree', tree, ...(online ? ['-p', online] : []), '-m', `Version ${version}`]);
git(['push', '--quiet', 'origin', `${commit}:refs/heads/gh-pages`]);
console.log(`Online in a minute: version ${version}, ${git(['ls-tree', '-r', '--name-only', commit]).split('\n').length} files.`);
