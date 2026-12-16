import { readFile } from 'node:fs/promises';
import { choosePin, expect, hands, openSample, pick, start, test, words } from './app';

test('a backup made here opens on another phone', async ({ page, browser }) => {
  const t = await openSample(page);
  const { settings, button, sheet, plus, closed, row } = hands(page, t);
  // Something that isn't in the sample, to be sure it travels.
  await plus();
  await page.keyboard.type('12');
  await page.locator('.cats').getByRole('button', { name: t.categories.fun }).click();
  await closed();

  await settings(t.settings.makeBackup);
  const first = page.locator('dialog input').first();
  const again = page.locator('dialog input').last();
  await first.fill('short');
  await button(t.backup.make).click();
  await expect(sheet()).toContainText(t.backup.short);
  await first.fill('a better password');
  await again.fill('another password');
  await button(t.backup.make).click();
  await expect(sheet()).toContainText(t.backup.mismatch);
  await again.fill('a better password');
  await button(t.backup.make).click();
  await expect(sheet()).toContainText('vault-backup-2030-11-19.txt');
  const download = page.waitForEvent('download');
  await button(t.backup.save).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('vault-backup-2030-11-19.txt');
  const text = await readFile(await saved.path(), 'utf8');
  // Also behind the base64. The words are long: three letters can turn up in there by luck.
  const inside = Buffer.from((JSON.parse(text) as { data: string }).data, 'base64').toString('latin1');
  expect(inside.length).toBeGreaterThan(1000);
  for (const secret of ['Musique Zed', 'chequing', 'Hot-dog', '352775', 'better']) expect(text + inside).not.toContain(secret);
  await sheet().getByRole('button', { name: t.go.close }).click();
  await expect(row(t.settings.makeBackup)).toContainText('Last one today');

  const phone = await browser.newContext({ viewport: { width: 384, height: 832 }, locale: 'en-CA', timezoneId: 'America/Toronto' });
  const other = await phone.newPage();
  await start(other);
  await other.getByRole('button', { name: t.setup.haveBackup }).click();
  await pick(other, () => other.getByRole('button', { name: t.restore.choose }).click(), { name: 'from-drive', mimeType: '', buffer: Buffer.from(text) });
  await other.getByLabel(t.restore.password, { exact: true }).fill('a better password');
  await other.getByRole('button', { name: t.restore.open }).click();
  await expect(other.locator('dialog')).toContainText('104 items, saved Nov 19, 2030');
  await other.getByRole('button', { name: t.go.next }).click();
  await choosePin(other, '806214');
  await expect(hands(other, t).weekly).toHaveText('$60');
  await phone.close();
});

test('restoring from Settings replaces what’s there and keeps the PIN', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, sheet, plus, closed, weekly, tab, said } = hands(page, t);
  await settings(t.settings.makeBackup);
  await page.getByLabel(t.backup.password, { exact: true }).fill('a better password');
  await page.getByLabel(t.backup.again, { exact: true }).fill('a better password');
  await button(t.backup.make).click();
  const download = page.waitForEvent('download');
  await button(t.backup.save).click();
  const file = await readFile(await (await download).path());
  await sheet().getByRole('button', { name: t.go.close }).click();
  await closed();

  await plus();
  await page.keyboard.type('30');
  await page.locator('.cats').getByRole('button', { name: t.categories.fun }).click();
  await closed();
  await tab('home');
  await expect(weekly).toHaveText('$42');

  await settings(t.settings.restore);
  await pick(page, () => button(t.restore.choose).click(), { name: 'vault-backup.txt', mimeType: 'text/plain', buffer: file });
  await page.getByLabel(t.restore.password, { exact: true }).fill('a better password');
  await button(t.restore.open).click();
  await button(t.restore.confirm).click();
  await said(t.restore.done);
  await closed();
  await tab('home');
  await expect(weekly).toHaveText('$72');
  await hands(page, t).lockAndOpen();
});

test('the backup file can be shared, and cancelling keeps it', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    Object.assign(window, { shared: calls });
    Object.assign(navigator, {
      canShare: () => true,
      share: async ({ files }: { files: File[] }) => {
        calls.push(files[0]!.name);
        if (calls.length === 1) throw new DOMException('closed', 'AbortError');
      },
    });
  });
  const t = await openSample(page, { lang: 'fr' });
  const { settings, button, sheet, row } = hands(page, words.fr);
  await settings(t.settings.makeBackup);
  await page.getByLabel(t.backup.password, { exact: true }).fill('un bon mot de passe');
  await page.getByLabel(t.backup.again, { exact: true }).fill('un bon mot de passe');
  await button(t.backup.make).click();
  await button(t.backup.share).click();
  await expect(button(t.backup.share)).toBeEnabled();
  await button(t.backup.share).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared)).toEqual(['vault-backup-2030-11-19.txt', 'vault-backup-2030-11-19.txt']);
  await sheet().getByRole('button', { name: t.go.close }).click();
  await expect(row(t.settings.makeBackup)).toContainText('aujourd’hui');
});
