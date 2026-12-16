import { expect, hands, openSample, test } from './app';

test('finds what repeats, and you have the last word', async ({ page }) => {
  const t = await openSample(page);
  const { tab, said, undo, weekly } = hands(page, t);
  const found = page.locator('.found');
  const gym = found.filter({ hasText: 'Gym Zed' });
  const music = found.filter({ hasText: 'Musique Zed' });
  await expect(weekly).toHaveText('$72');
  await tab('repeats');
  await expect(gym).toContainText('$45.99');
  await expect(gym).toContainText(t.cadence.monthly);
  // Groceries come back every week too, but they're no bill.
  await expect(found.filter({ hasText: 'Épicerie' })).toHaveCount(0);

  await gym.getByRole('button', { name: t.repeats.yes }).click();
  await said(t.repeats.added);
  await expect(gym).toHaveCount(0);
  const bill = page.locator('main .rows .row').filter({ hasText: 'Gym Zed' });
  await expect(bill).toContainText('$551 a year');
  await expect(bill).toContainText('Next on Dec 6');

  await music.getByRole('button', { name: t.repeats.no }).click();
  await expect(music).toHaveCount(0);
  await undo();
  await expect(music).toHaveCount(1);
  await music.getByRole('button', { name: t.repeats.no }).click();

  // The gym is now set aside: 3 payments of 45.99 over 12 weeks is 11.50 a week.
  await tab('home');
  await expect(weekly).toHaveText('$61');
});

test('add a bill by hand, change it, stop it', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, button, closed } = hands(page, t);
  await tab('repeats');
  await page.getByRole('button', { name: t.repeats.add }).click();
  await button(t.go.save).click();
  await expect(page.getByText(t.repeats.needName)).toBeVisible();
  await expect(page.getByText(t.repeats.needAmount)).toBeVisible();
  await page.getByLabel(t.repeats.name).fill('Car insurance');
  await page.getByLabel(t.repeats.amount).fill('142.10');
  await page.getByLabel(t.repeats.often).selectOption('monthly');
  await page.getByLabel(t.repeats.nextDate).fill('2030-11-30');
  await page.getByLabel(t.repeats.category).selectOption('car');
  await button(t.go.save).click();
  await closed();
  await expect(row('Car insurance')).toContainText('$142.10');
  await expect(row('Car insurance')).toContainText('Next on Nov 30');
  await expect(row('Car insurance')).toContainText('$1,705 a year');

  await row('Car insurance').click();
  await page.getByLabel(t.repeats.amount).fill('150');
  await button(t.go.save).click();
  await closed();
  await expect(row('Car insurance')).toContainText('$1,800 a year');

  await row('Car insurance').click();
  await button(t.repeats.stop).click();
  await closed();
  await expect(row('Car insurance')).toHaveCount(0);
});

test('a suggestion can be corrected before it counts', async ({ page }) => {
  const t = await openSample(page);
  const { tab, button, closed } = hands(page, t);
  await tab('repeats');
  await page.locator('.found .row').filter({ hasText: 'Gym Zed' }).click();
  await page.getByLabel(t.repeats.amount).fill('52');
  await page.getByLabel(t.repeats.often).selectOption('biweekly');
  await button(t.go.save).click();
  await closed();
  const bill = page.locator('main .rows .row').filter({ hasText: 'Gym Zed' });
  await expect(bill).toContainText('$52.00');
  await expect(bill).toContainText(t.cadence.biweekly);
});

test('a purchase can become a bill', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, button, sheet } = hands(page, t);
  await tab('activity');
  await page.getByRole('searchbox').fill('musique');
  await row('Musique Zed').click();
  await button(t.tx.repeats).click();
  await expect(page.getByLabel(t.repeats.name)).toHaveValue('Musique Zed');
  await expect(page.getByLabel(t.repeats.amount)).toHaveValue('12.64');
  await button(t.go.save).click();
  // Back on the purchase, which now says what it counts as.
  await expect(sheet()).toContainText(t.tx.bill);
});

test('the next bill is on the home screen', async ({ page }) => {
  const t = await openSample(page);
  const tile = page.locator('.stat').nth(1);
  await expect(tile).toContainText('$118.75');
  await expect(tile).toContainText('Prêt Zed, Friday');
  await tile.click();
  await expect(page.getByRole('heading', { name: t.repeats.title })).toBeVisible();
});
