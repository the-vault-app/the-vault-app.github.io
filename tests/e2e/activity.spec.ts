import { expect, hands, openSample, test } from './app';
import { sample } from './sample';

const cafes = sample().filter(({ kind, value }) => kind === 'transaction' && value && 'merchant' in value && value.merchant === 'café truc').length;

test('finds a purchase by shop, category, note or amount', async ({ page }) => {
  const t = await openSample(page);
  await hands(page, t).tab('activity');
  const search = page.getByRole('searchbox', { name: t.activity.search });
  const rows = page.locator('main .row');
  for (const [typed, found] of [['EPICERIE', 'Épicerie Zed'], ['gas &', 'Essence Zed'], ['hot-d', 'Hot-dog'], ['118.75', 'Prêt Zed']] as const) {
    await search.fill(typed);
    await expect(rows.first()).toContainText(found);
    await expect(rows.filter({ hasNotText: found })).toHaveCount(0);
  }
  await search.fill('nothing like this');
  await expect(page.getByText(t.activity.noMatch)).toBeVisible();
});

test('shows spending, money in, or what is left to sort', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, sheet, close, button } = hands(page, t);
  await tab('activity');
  const rows = page.locator('main .row');
  await page.getByRole('button', { name: t.activity.moneyIn, exact: true }).click();
  // Four pays in September and one Interac.
  await expect(rows).toHaveCount(5);
  await page.getByRole('button', { name: `${t.activity.unsorted} 1` }).click();
  await expect(rows).toHaveCount(1);
  await row(t.operations['interac-in']).click();
  await button(t.income.other).click();
  await expect(sheet().getByRole('button', { name: t.income.other })).toHaveAttribute('aria-pressed', 'true');
  await close();
  await expect(page.getByText(t.activity.noMatch)).toBeVisible();
});

test('a new category can follow the shop, past purchases included', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, button, close, said, undo } = hands(page, t);
  const cafe = page.locator('main .row').filter({ hasText: 'Café Truc' });
  await tab('activity');
  await page.getByRole('searchbox').fill('cafe truc');
  await expect(cafe).toHaveCount(cafes);
  await row('Café Truc').click();
  const always = page.getByRole('switch', { name: 'Always for Café Truc' });
  await expect(always).toBeChecked();
  expect((await always.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await button(t.categories.gifts).click();
  await said(t.tx.saved);
  await close();
  await expect(cafe.filter({ hasText: t.categories.gifts })).toHaveCount(cafes);
  await undo();
  await expect(cafe.filter({ hasText: t.categories.eating })).toHaveCount(cafes);
});

test('or only this one purchase', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, button, close } = hands(page, t);
  const cafe = page.locator('main .row').filter({ hasText: 'Café Truc' });
  await tab('activity');
  await page.getByRole('searchbox').fill('cafe truc');
  await expect(cafe).toHaveCount(cafes);
  await row('Café Truc').click();
  await page.getByRole('switch', { name: /Always/ }).click();
  await button(t.categories.gifts).click();
  await close();
  await expect(cafe.filter({ hasText: t.categories.gifts })).toHaveCount(1);
  await expect(cafe.filter({ hasText: t.categories.eating })).toHaveCount(cafes - 1);
});

test('money moved between accounts is no spending', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, close, weekly } = hands(page, t);
  await expect(weekly).toHaveText('$72');
  await tab('activity');
  await row('Essence Zed').click();
  await page.getByRole('radio', { name: t.kinds.transfer }).click();
  await expect(page.getByText(t.tx.movedText)).toBeVisible();
  await close();
  await tab('home');
  // 42.86 less was spent. It left the account all the same, so the week gets 1/12 less to share.
  await expect(weekly).toHaveText('$112');
});

test('a quick add can be changed or deleted', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, button, close, closed, said, undo } = hands(page, t);
  await tab('activity');
  await row('Hot-dog').click();
  await page.getByLabel(t.quick.amount).fill('9.25');
  await page.getByLabel(t.tx.note).fill('Two hot-dogs');
  await page.getByLabel(t.tx.note).press('Tab');
  await close();
  await expect(row('Two hot-dogs')).toContainText('$9.25');
  await row('Two hot-dogs').click();
  await button(t.tx.remove).click();
  await said(t.tx.removed);
  await closed();
  await expect(row('Two hot-dogs')).toHaveCount(0);
  await undo();
  await expect(row('Two hot-dogs')).toContainText('$9.25');
});

test('a long history loads as you scroll', async ({ page }) => {
  const t = await openSample(page);
  await hands(page, t).tab('activity');
  const rows = page.locator('main .row');
  const total = sample().filter(({ kind }) => kind === 'transaction').length;
  expect(total).toBeGreaterThan(60);
  await expect(rows).not.toHaveCount(total);
  await expect(async () => {
    await page.evaluate(() => void scrollTo(0, document.body.scrollHeight));
    expect(await rows.count()).toBe(total);
  }).toPass();
});
