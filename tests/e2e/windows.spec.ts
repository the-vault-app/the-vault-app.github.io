import { expect, hands, openEmpty, openSample, test, typePin, words } from './app';

// The installed app, and the browser tab it came from.

test('opening it in a second window locks the first one', async ({ page, context }) => {
  const t = await openSample(page);
  const other = await context.newPage();
  await other.goto('/');
  await typePin(other);
  await expect(other.locator('.tabs')).toBeVisible();
  await expect(page.locator('.pin')).toBeVisible();

  // What you did in the second one is there when you come back to the first.
  await hands(other, t).plus();
  await other.keyboard.type('12.50');
  await hands(other, t).button(t.categories.groceries).click();
  await hands(other, t).said('$12.50');
  await typePin(page);
  await expect(page.locator('.tabs')).toBeVisible();
  await expect(other.locator('.pin')).toBeVisible();
  await hands(page, t).tab('activity');
  await expect(page.locator('main .row').filter({ hasText: '$12.50' })).toBeVisible();
});

test('a welcome screen left open notices that the setup is done', async ({ page, context }) => {
  const tab = await context.newPage();
  await tab.goto('/');
  const begin = tab.getByRole('button', { name: words.en.setup.begin });
  await begin.click();
  await expect(tab.getByText(words.en.pin.choose)).toBeVisible();
  await openEmpty(page);
  await expect(tab.getByText(words.en.pin.enter)).toBeVisible();
  await expect(begin).toHaveCount(0);
});

test('erasing it in one window starts the other one over', async ({ page, context }) => {
  const t = await openSample(page);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('.pin')).toBeVisible();
  const { settings, sheet, button } = hands(page, t);
  await settings(t.settings.erase);
  await sheet().getByRole('textbox').fill(t.erase.word);
  await button(t.erase.button).click();
  await expect(page.getByRole('button', { name: t.setup.begin })).toBeVisible();
  await expect(other.getByRole('button', { name: t.setup.begin })).toBeVisible();
});
