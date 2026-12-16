import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

/** The built app on its own address. It can publish a new version, answer slowly, or go away like a lost connection. */
export async function site() {
  let version = 1;
  const asked: string[] = [];
  let slow = Promise.resolve();
  // What a real update does: the files get new names, and the old ones are gone.
  const assets = await readdir(join(process.cwd(), 'dist/assets'));
  const renamed = (name: string) => (version > 1 ? name.replace(/(?=\.\w+$)/, `v${version}`) : name);
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const name = path.endsWith('/') ? `${path}index.html` : path;
    asked.push(name);
    if (name.startsWith('/assets/')) await slow;
    try {
      const asset = name.startsWith('/assets/') && assets.find((one) => `/assets/${renamed(one)}` === name);
      let body: Buffer | string = await readFile(join(process.cwd(), 'dist', asset === undefined ? 'gone' : asset ? `assets/${asset}` : name));
      if (version > 1 && /\.(html|m?js|css)$/.test(name)) body = assets.reduce((text, one) => text.replaceAll(one, renamed(one)), body.toString());
      if (version > 1 && name === '/index.html') body = body.toString().replace('<title>The Vault</title>', `<title>The Vault ${version}</title>`);
      if (version > 1 && name === '/sw.js') body = body.toString().replace(/(url:"index\.html",revision:")[^"]+|(revision:")[^"]+(",url:"index\.html")/, (_, after = '', before = '', rest = '') => `${after || before}version-${version}${rest}`);
      response.writeHead(200, { 'content-type': TYPES[extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((ready) => server.listen(0, 'localhost', ready));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}/`,
    asked,
    publish: () => void (version += 1),
    /** Keeps the app's files waiting until you let them go. */
    hold() {
      let letGo = () => {};
      slow = new Promise((done) => (letGo = done));
      return letGo;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
