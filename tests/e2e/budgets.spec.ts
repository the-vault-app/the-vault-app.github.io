import { expect, hands, openSample, test } from './app';

test('each bar says how much is left, and turns amber then red', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row } = hands(page, t);
  await tab('budgets');
  const meter = (name: string) => page.getByRole('meter', { name });
  // November so far: 57.98 of 25, 111.40 of 130, 256.18 of 400.
  await expect(row(t.categories.alcohol)).toContainText(/\$\d+ over/);
  await expect(meter(t.categories.alcohol)).toHaveClass(/red/);
  await expect(row(t.categories.eating)).toContainText(/\$\d+ left/);
  await expect(meter(t.categories.eating)).toHaveClass(/amber/);
  await expect(meter(t.categories.groceries)).not.toHaveClass(/red|amber/);
  // The closest to its limit comes first.
  await expect(page.locator('main .row-title').first()).toHaveText(t.categories.alcohol);
});

test('a purchase moves the bar right away', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, plus, closed } = hands(page, t);
  await tab('budgets');
  await expect(row(t.categories.fun)).toContainText('$0 of $40');
  await plus();
  await page.keyboard.type('38');
  await page.locator('.cats').getByRole('button', { name: t.categories.fun }).click();
  await closed();
  await expect(row(t.categories.fun)).toContainText('$38 of $40');
  await expect(page.getByRole('meter', { name: t.categories.fun })).toHaveClass(/red/);
});

test('add, change and remove a budget', async ({ page }) => {
  const t = await openSample(page);
  const { tab, row, button, closed, said, undo } = hands(page, t);
  await tab('budgets');
  await page.getByRole('button', { name: t.budgets.add, exact: true }).click();
  // Only categories without a budget are offered.
  await expect(page.locator('.cats').getByRole('button', { name: t.categories.groceries })).toHaveCount(0);
  await page.locator('.cats').getByRole('button', { name: t.categories.shopping }).click();
  await page.getByLabel(t.budgets.limit).fill('75');
  await page.getByRole('radio', { name: t.budgets.week }).click();
  await button(t.go.save).click();
  await closed();
  await expect(row(t.categories.shopping)).toContainText('of $75');

  await row(t.categories.shopping).click();
  await page.getByLabel(t.budgets.limit).fill('120');
  await page.getByRole('radio', { name: t.budgets.month }).click();
  await button(t.go.save).click();
  await closed();
  await expect(row(t.categories.shopping)).toContainText('of $120');

  await row(t.categories.shopping).click();
  await button(t.budgets.remove).click();
  await closed();
  await said(t.budgets.removed);
  await expect(page.getByRole('meter', { name: t.categories.shopping })).toHaveCount(0);
  await undo();
  await expect(row(t.categories.shopping)).toContainText('of $120');
});

test('a budget from your own spending takes one tap', async ({ page }) => {
  const t = await openSample(page);
  const { tab, said } = hands(page, t);
  await tab('budgets');
  await page.getByRole('button', { name: new RegExp(`${t.budgets.add}: ${t.categories.shopping}`) }).click();
  await said(t.budgets.saved);
  await expect(page.getByRole('meter', { name: t.categories.shopping })).toBeVisible();
});
