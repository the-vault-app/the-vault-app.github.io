import { background, choosePin, expect, hands, openSample, PIN, pick, start, test, typePin, words } from './app';
import { backupFile, PASSWORD } from './sample';

const note = '.pin-text';

test('wrong PINs: it counts, then makes you wait, even after a restart', async ({ page }) => {
  const t = await openSample(page);
  await hands(page, t).settings(t.settings.lockNow);
  for (const left of [4, 3, 2, 1]) {
    await typePin(page, '274916');
    await expect(page.locator(note)).toHaveText(t.pin.wrong(left));
  }
  await typePin(page, '274916');
  await expect(page.locator(note)).toContainText('Too many tries. Try again in 0:');
  await page.reload();
  await expect(page.locator(note)).toContainText('Too many tries. Try again in 0:');
  await expect(page.locator('.pad').getByRole('button', { name: '5', exact: true })).toBeDisabled();
  await page.clock.fastForward('00:31');
  await expect(page.locator('.pad').getByRole('button', { name: '5', exact: true })).toBeEnabled();
  await typePin(page);
  await expect(page.locator('.tabs')).toBeVisible();
});

test('it locks when you leave for longer than you chose', async ({ page }) => {
  const t = await openSample(page);
  const leave = async (time: string) => {
    await background(page, true);
    await page.clock.fastForward(time);
    await background(page, false);
  };
  const pad = page.getByRole('heading', { name: t.pin.enter });
  await leave('00:40');
  await expect(page.locator('.tabs')).toBeVisible();
  await leave('01:01');
  await expect(pad).toBeVisible();
  // Nothing of yours is left on the page.
  await expect(page.locator('.hero')).toHaveCount(0);
  await typePin(page);
  await hands(page, t).settings();
  await page.getByRole('radio', { name: t.settings.lock0 }).click();
  await background(page, true);
  await expect(pad).toBeVisible();
});

test('changing the PIN', async ({ page }) => {
  const t = await openSample(page);
  const { settings, said, closed } = hands(page, t);
  await settings(t.settings.changePin);
  await typePin(page, '111222');
  await expect(page.locator(note)).toHaveText(t.pin.wrong(4));
  await typePin(page);
  await expect(page.getByRole('heading', { name: t.pin.choose })).toBeVisible();
  await choosePin(page, '903851');
  await said(t.pin.changed);
  await closed();
  await settings(t.settings.lockNow);
  await typePin(page, PIN);
  await expect(page.locator(note)).toHaveText(t.pin.wrong(4));
  await typePin(page, '903851');
  await expect(page.locator('.tabs')).toBeVisible();
});

test('a forgotten PIN: the backup brings everything back, under a new one', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, sheet, weekly, tab } = hands(page, t);
  await settings(t.settings.lockNow);
  await page.getByRole('button', { name: t.pin.forgot }).click();
  await button(t.pin.forgotRestore).click();
  await expect(sheet()).toContainText(t.restore.title);

  const choose = (file: Parameters<typeof pick>[2], first = false) => pick(page, () => button(first ? t.restore.choose : t.restore.other).click(), file);
  const good = await backupFile();
  const open = async (password: string) => {
    await page.getByLabel(t.restore.password, { exact: true }).fill(password);
    await button(t.restore.open).click();
  };
  await choose({ name: 'photo.txt', mimeType: 'text/plain', buffer: Buffer.from('holiday pictures') }, true);
  await open(PASSWORD);
  await expect(page.getByRole('alert')).toHaveText(t.restore.problems['not-a-backup']);
  await choose({ ...good, buffer: good.buffer.subarray(0, good.buffer.length / 2) });
  await open(PASSWORD);
  await expect(page.getByRole('alert')).toHaveText(t.restore.problems.damaged);
  await choose(good);
  await open('some-other-password');
  await expect(page.getByRole('alert')).toHaveText(t.restore.problems.password);

  // Nothing was touched so far: your PIN still opens the app.
  await page.reload();
  await typePin(page);
  await tab('home');
  await expect(weekly).toHaveText('$72');
  await settings(t.settings.lockNow);
  await page.getByRole('button', { name: t.pin.forgot }).click();
  await button(t.pin.forgotRestore).click();
  await choose(good, true);
  await open(PASSWORD);
  await expect(sheet()).toContainText(t.restore.replaces);
  await button(t.restore.confirm).click();
  await choosePin(page, '903851');
  await tab('home');
  await expect(weekly).toHaveText('$72');
  await page.reload();
  await typePin(page, '903851');
  await expect(weekly).toHaveText('$72');
});

test('erasing needs the word typed, and leaves nothing behind', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button } = hands(page, t);
  await settings(t.settings.erase);
  await expect(button(t.erase.button)).toBeDisabled();
  await page.getByLabel(t.erase.type(t.erase.word)).fill('erase');
  await button(t.erase.button).click();
  await expect(page.getByRole('button', { name: t.setup.begin })).toBeVisible();
  const left = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((done, failed) => Object.assign(indexedDB.open('the-vault'), { onsuccess: (e: Event) => done((e.target as IDBOpenDBRequest).result), onerror: failed }));
    const count = (name: string) => new Promise<number>((done) => (db.transaction(name).objectStore(name).count().onsuccess = (e) => done((e.target as IDBRequest<number>).result)));
    return [await count('meta'), await count('records')];
  });
  expect(left).toEqual([0, 0]);
  await page.reload();
  await expect(page.getByRole('button', { name: t.setup.begin })).toBeVisible();
});

test('if the phone can’t erase, it says so instead of staying silent', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, said } = hands(page, t);
  await settings(t.settings.erase);
  await page.getByLabel(t.erase.type(t.erase.word)).fill('erase');
  await page.evaluate(() => {
    const store = IDBObjectStore.prototype;
    const real = store.clear;
    store.clear = () => {
      store.clear = real;
      throw new DOMException('Disk trouble', 'UnknownError');
    };
  });
  await button(t.erase.button).click();
  await said(t.go.failed);
  await button(t.erase.button).click();
  await expect(page.getByRole('button', { name: t.setup.begin })).toBeVisible();
});

test('nothing readable is stored on the phone', async ({ page }) => {
  const t = await openSample(page);
  await hands(page, t).settings(t.settings.lockNow);
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((done) => (indexedDB.open('the-vault').onsuccess = (e) => done((e.target as IDBOpenDBRequest).result)));
    const all = (name: string) => new Promise<unknown[]>((done) => (db.transaction(name).objectStore(name).getAll().onsuccess = (e) => done((e.target as IDBRequest<unknown[]>).result)));
    const text = (value: unknown): string =>
      value instanceof ArrayBuffer || ArrayBuffer.isView(value)
        ? new TextDecoder('latin1').decode(value as ArrayBuffer)
        : value && typeof value === 'object'
          ? Object.entries(value).map(([key, part]) => `${key}=${text(part)}`).join(' ')
          : String(value);
    return { rows: [...(await all('meta')), ...(await all('records'))].map(text), other: JSON.stringify({ ...localStorage, ...sessionStorage }) };
  });
  expect(stored.rows.length).toBeGreaterThan(80);
  const everything = stored.rows.join(' ') + stored.other;
  for (const secret of ['Musique Zed', 'Bidule', 'Magog', 'scotia', 'chequing', '352775', PIN, PASSWORD]) expect(everything).not.toContain(secret);
});

test('the lock screen speaks your language', async ({ page }) => {
  const t = await openSample(page, { lang: 'fr' });
  await hands(page, words.fr).settings(t.settings.lockNow);
  await expect(page.getByRole('heading', { name: words.fr.pin.enter })).toBeVisible();
  await typePin(page, '274916');
  await expect(page.locator(note)).toHaveText(words.fr.pin.wrong(4));
});

test('a fresh start never shows the lock', async ({ page }) => {
  await start(page);
  await expect(page.getByRole('button', { name: words.en.setup.begin })).toBeVisible();
  await expect(page.locator('.pin')).toHaveCount(0);
});
