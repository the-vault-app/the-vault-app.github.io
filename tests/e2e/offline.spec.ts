import type { BrowserContext, Page } from '@playwright/test';
import { scotiaChequing } from '../fixtures/statements';
import { background, expect, hands, openSample, pick, problemsOf, test, typePin, words } from './app';
import { site } from './site';

const installed = (page: Page) => page.evaluate(async () => {
  await navigator.serviceWorker.ready;
  while (!navigator.serviceWorker.controller) await new Promise((later) => requestAnimationFrame(later));
});

test('everything works without a connection, PDFs and downloads included', async ({ page }) => {
  const server = await site();
  const t = await openSample(page, { url: server.url });
  await installed(page);
  await server.stop();

  await page.reload();
  await typePin(page);
  const { settings, sheet, button, closed, tab, row, weekly } = hands(page, t);
  await expect(weekly).toHaveText('$72');
  const bytes = await scotiaChequing({ lang: 'fr', year: 2030, from: [1, 10, 2030], to: [31, 10, 2030], number: '000000001111', opening: 200000, rows: [{ date: [3, 10], type: 'Achat', text: 'Epicerie Nord Magog QCCA', cents: -8450 }] });
  await pick(page, () => settings(t.settings.addStatement), { name: 'october.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(sheet()).toContainText('1 new');
  await button('Add 1 transaction').click();
  await closed();
  await pick(page, () => settings(t.settings.addStatement), { name: 'export.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Description,Withdrawals,Deposits\n2030-11-19,BOUTIQUE SUD,33.10,\n') });
  await button('Scotia chequing').click();
  await expect(sheet()).toContainText('1 new');
  await button('Add 1 transaction').click();
  await closed();
  await page.reload();
  await typePin(page);
  await tab('activity');
  await page.getByRole('searchbox').fill('epicerie nord');
  await expect(row('Epicerie Nord')).toBeVisible();
  await page.getByRole('searchbox').fill('boutique sud');
  await expect(row('Boutique Sud')).toBeVisible();
});

test('it only ever talks to its own address', async ({ page, context }) => {
  const server = await site();
  const others: string[] = [];
  context.on('request', (request) => !/^(data|blob):/.test(request.url()) && !request.url().startsWith(server.url) && others.push(request.url()));
  const t = await openSample(page, { url: server.url });
  await installed(page);
  const before = server.asked.length;
  const { plus, closed, tab, settings } = hands(page, t);
  await plus();
  await page.keyboard.type('5');
  await page.locator('.cats').getByRole('button', { name: t.categories.eating }).click();
  await closed();
  for (const name of ['activity', 'budgets', 'bills'] as const) await tab(name);
  await settings(t.settings.lockNow);
  // Once installed, using the app asks for nothing at all, not even from its own address.
  expect(server.asked.slice(before)).toEqual([]);
  expect(others).toEqual([]);
  await server.stop();
});

/** Publishes a new version and has the browser look for it now, instead of at the next start. */
async function publish(page: Page, server: Awaited<ReturnType<typeof site>>) {
  server.publish();
  await page.evaluate(async () => void (await (await navigator.serviceWorker.getRegistration())!.update()));
}

const updated = (page: Page, version: number) => expect(page).toHaveTitle(`The Vault ${version}`, { timeout: 20_000 });

test('a new version waits for a good moment', async ({ page, context }) => {
  const server = await site();
  const t = await openSample(page, { url: server.url });
  await installed(page);
  const { settings, weekly } = hands(page, t);
  const update = page.locator('main .row').filter({ hasText: t.go.update });

  // While you're using it: nothing moves until you say so.
  await publish(page, server);
  await settings();
  await expect(update).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle('The Vault');
  await update.click();
  await updated(page, 2);
  await typePin(page);
  await page.getByRole('navigation').getByRole('button', { name: t.tabs.home }).click();
  await expect(weekly).toHaveText('$72');

  // Once it locks, it updates by itself.
  await publish(page, server);
  await settings();
  await expect(update).toBeVisible({ timeout: 20_000 });
  await settings(t.settings.lockNow);
  await updated(page, 3);

  // It starts locked, so opening it brings the new version too.
  await page.close();
  server.publish();
  const again = await context.newPage();
  await again.goto(server.url);
  await updated(again, 4);
  await typePin(again);
  await expect(again.locator('.tabs')).toBeVisible();
  await server.stop();
});

test('an app that stays open looks for a new version when you come back', async ({ page }) => {
  const server = await site();
  const t = await openSample(page, { url: server.url });
  await installed(page);
  const { weekly } = hands(page, t);
  const leave = async (time: string) => {
    await background(page, true);
    await page.clock.fastForward(time);
    await background(page, false);
  };
  server.publish();
  const before = server.asked.length;
  await leave('00:30');
  await expect(weekly).toHaveText('$72');
  expect(server.asked.slice(before)).toEqual([]);

  await leave('05:00:00');
  await updated(page, 2);
  await typePin(page);
  await expect(weekly).toHaveText('$72');
  await server.stop();
});

/** The app open twice, like the installed one and the browser tab it came from. You're using the first, the other one is locked. */
async function twoWindows(page: Page, context: BrowserContext) {
  const server = await site();
  const t = await openSample(page, { url: server.url });
  await installed(page);
  // The second start is the usual one: the app is installed already.
  await page.reload();
  await typePin(page);
  const other = await context.newPage();
  await other.goto(server.url);
  await expect(other.locator('.pin')).toBeVisible();
  return { server, t, other, ...hands(page, t) };
}

test('with two windows open, the one in use waits for a good moment too', async ({ page, context }) => {
  const { server, t, other, settings, weekly } = await twoWindows(page, context);

  // The locked one switches right away, which puts the new version in charge of both.
  await publish(page, server);
  await updated(other, 2);
  await settings();
  const update = page.locator('main .row').filter({ hasText: t.go.update });
  await expect(update).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle('The Vault');
  await update.click();
  await updated(page, 2);
  await typePin(page);
  await page.getByRole('navigation').getByRole('button', { name: t.tabs.home }).click();
  await expect(weekly).toHaveText('$72');
  await server.stop();
});

test('a window left behind by an update starts over when it needs a file that is gone', async ({ page, context }) => {
  const { server, t, other, settings, sheet } = await twoWindows(page, context);
  await publish(page, server);
  await updated(other, 2);

  const bytes = await scotiaChequing({ lang: 'fr', year: 2030, from: [1, 10, 2030], to: [31, 10, 2030], number: '000000001111', opening: 200000, rows: [{ date: [3, 10], type: 'Achat', text: 'Epicerie Nord Magog QCCA', cents: -8450 }] });
  const statement = { name: 'october.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) };
  await pick(page, () => settings(t.settings.addStatement), statement);
  await updated(page, 2);
  expect(problemsOf.get(page)!.splice(0).filter((problem) => !problem.includes('404'))).toEqual([]);
  await typePin(page);
  await pick(page, () => settings(t.settings.addStatement), statement);
  await expect(sheet()).toContainText('1 new');
  await server.stop();
});

test('a window that was still starting during the switch catches up', async ({ page, context }) => {
  const server = await site();
  await openSample(page, { url: server.url });
  await installed(page);
  // This one only gets going once the new version is in charge, so nobody told it.
  const late = await context.newPage();
  await late.addInitScript(() => {
    if (sessionStorage.getItem('late')) return;
    sessionStorage.setItem('late', 'yes');
    const { serviceWorker } = navigator;
    const switched = new Promise<void>((done) => {
      serviceWorker.addEventListener('controllerchange', (event) => { event.stopImmediatePropagation(); done(); }, { once: true });
    });
    const register = serviceWorker.register.bind(serviceWorker);
    serviceWorker.register = async (...args) => { await switched; return register(...args); };
  });
  await late.goto(server.url);
  await expect(late.locator('.pin')).toBeVisible();
  await publish(page, server);
  await hands(page, words.en).settings(words.en.settings.lockNow);
  await updated(page, 2);
  await updated(late, 2);
  await server.stop();
});

test('a switch that takes a while never interrupts you', async ({ page }) => {
  const server = await site();
  const t = await openSample(page, { url: server.url });
  await installed(page);
  // The browser can put off the switch while the old version is busy.
  await page.addInitScript(() => {
    const ask = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function (...args: unknown[]) {
      (window as unknown as { letGo: () => void }).letGo = () => ask.apply(this, args as [unknown]);
    };
  });
  await page.reload();
  await expect(page.locator('.pin')).toBeVisible();
  await publish(page, server);
  await page.waitForFunction(() => 'letGo' in window);

  // By now you're in.
  await typePin(page);
  const { settings } = hands(page, t);
  await settings();
  await page.evaluate(() => (window as unknown as { letGo: () => void }).letGo());
  await expect(page.locator('main .row').filter({ hasText: t.go.update })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle('The Vault');
  await settings(t.settings.lockNow);
  await updated(page, 2);
  await server.stop();
});

const begin = (page: Page) => page.getByRole('button', { name: words.en.setup.begin });

test('a page whose files are gone starts over with the new version', async ({ page }) => {
  const server = await site();
  const letGo = server.hold();
  await page.goto(server.url, { waitUntil: 'commit' });
  await expect.poll(() => server.asked.filter((name) => name.startsWith('/assets/')).length).toBeGreaterThan(1);
  server.publish();
  letGo();
  await updated(page, 2);
  await expect(begin(page)).toBeVisible();
  await server.stop();
});

test('files that stay missing never make it start over forever', async ({ page }) => {
  const server = await site();
  await page.route('**/assets/**', (route) => route.fulfill({ status: 404 }));
  await page.goto(server.url);
  const starts = () => server.asked.filter((name) => name === '/index.html').length;
  await expect.poll(starts).toBe(2);
  await page.waitForTimeout(1500);
  expect(starts()).toBe(2);
  await server.stop();
});
