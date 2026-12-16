import { expect, hands, openSample, test, words } from './app';

test('a small purchase takes 3 taps', async ({ page }) => {
  const t = await openSample(page);
  const { plus, closed, said, weekly, undo } = hands(page, t);
  await expect(weekly).toHaveText('$72');
  await plus();
  await page.locator('.keys').getByRole('button', { name: '5', exact: true }).click();
  await page.locator('.cats').getByRole('button', { name: t.categories.eating }).click();
  await said('$5.00 · Eating out');
  await closed();
  await expect(weekly).toHaveText('$67');
  await undo();
  await said(t.go.undone);
  await expect(weekly).toHaveText('$72');
});

for (const [lang, height] of [['en', 832], ['en', 780], ['fr', 832], ['fr', 780]] as const) {
  test(`quick add fits on the screen, ${lang}, ${height} high`, async ({ page }) => {
    await page.setViewportSize({ width: 384, height });
    const t = await openSample(page, { lang });
    await hands(page, t).plus();
    const body = page.locator('.sheet-body');
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await expect(page.locator('.keys button').last()).toBeInViewport({ ratio: 1 });
  });
}

test('cents, a note, another day and another account', async ({ page }) => {
  const t = await openSample(page);
  const { plus, closed, tab, row, sheet } = hands(page, t);
  await plus();
  for (const key of ['1', '2', '.', '7', '5', '9']) await page.locator('.keys').getByRole('button', { name: key, exact: true }).click();
  // A third decimal is ignored.
  await expect(page.locator('.amount')).toHaveText('$12.75');
  await page.getByRole('button', { name: t.go.erase }).click();
  await expect(page.locator('.amount')).toHaveText('$12.7');
  await page.getByLabel(t.quick.from).selectOption('card');
  await page.getByLabel(t.quick.day).fill('2030-11-12');
  await page.getByRole('button', { name: t.quick.note }).click();
  await page.getByPlaceholder(t.quick.notePlaceholder).fill('Poutine');
  await page.keyboard.press('Enter');
  await page.locator('.cats').getByRole('button', { name: t.categories.eating }).click();
  await closed();
  await tab('activity');
  await expect(row('Poutine')).toContainText('Eating out · Scotia credit card');
  await row('Poutine').click();
  await expect(sheet()).toContainText('Tuesday, November 12');
  await expect(sheet()).toContainText('−$12.70');
});

test('no amount yet: it says what to do and saves nothing', async ({ page }) => {
  const t = await openSample(page);
  const { plus, sheet, weekly, close } = hands(page, t);
  await plus();
  await page.locator('.cats').getByRole('button', { name: t.categories.gifts }).click();
  await expect(sheet().locator('.hint')).toHaveClass(/alert/);
  await close();
  await expect(weekly).toHaveText('$72');
});

test('cash gets its own wallet the first time', async ({ page }) => {
  const t = await openSample(page);
  const { plus, closed, settings, row, weekly, button } = hands(page, t);
  await plus();
  await page.keyboard.type('20');
  await page.getByRole('radio', { name: t.quick.moneyIn }).click();
  await page.getByLabel(t.quick.from).selectOption('cash');
  await button(t.income.side).click();
  await closed();
  // 20 more to share over the 12 weeks: 1.66 a week.
  await expect(weekly).toHaveText('$74');
  await plus();
  await page.keyboard.type('6,50');
  await page.locator('.cats').getByRole('button', { name: t.categories.fun }).click();
  await closed();
  await settings();
  await expect(row(/^Cash/)).toContainText('$13.50');
});

test('French uses a comma', async ({ page }) => {
  const t = await openSample(page, { lang: 'fr' });
  const { plus, said } = hands(page, words.fr);
  await plus();
  for (const key of ['3', ',', '2', '5']) await page.locator('.keys').getByRole('button', { name: key, exact: true }).click();
  await expect(page.locator('.amount')).toHaveText('3,25$');
  await page.locator('.cats').getByRole('button', { name: t.categories.gifts }).click();
  await said(/3,25\s\$ · Cadeaux/);
});
