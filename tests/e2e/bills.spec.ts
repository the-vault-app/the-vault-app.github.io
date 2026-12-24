import { expect, hands, openSample, test } from './app';

test('the calendar shows the month, a day and a bill', async ({ page }) => {
  const t = await openSample(page);
  const { tab, sheet, close, row } = hands(page, t);
  await tab('bills');
  await expect(page.getByRole('heading', { name: 'November 2030' })).toBeVisible();
  // Insurance on the 3rd and a loan on the 8th are on the statement. The loan on the 22nd and the piano on the 30th aren't due yet.
  await expect(page.locator('.cal-foot')).toContainText('This month $421');
  await expect(page.locator('.cal-foot')).toContainText('Still to come $204');
  await expect(row('Prêt Zed')).toContainText('In 3 days, Friday');
  await expect(page.getByRole('button', { name: 'Sunday, November 3, $98.40, paid' })).toBeVisible();

  const friday = page.getByRole('button', { name: 'Friday, November 22, $118.75, still to come' });
  await friday.click();
  await expect(friday).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main .rows .row')).toHaveCount(1);
  await row('Prêt Zed').click();
  await expect(sheet()).toContainText('$118.75');
  await expect(sheet()).toContainText('Friday, November 22, in 3 days');
  await expect(sheet()).toContainText('$3,087 a year');
  await expect(sheet()).toContainText('Scotia chequing');
  await close();
  await friday.click();
  await expect(page.locator('main .rows .row')).toHaveCount(4);
});

test('goes from the first month you have to a year ahead', async ({ page }) => {
  const t = await openSample(page);
  const { tab } = hands(page, t);
  await tab('bills');
  const before = page.getByRole('button', { name: t.bills.before });
  const after = page.getByRole('button', { name: t.bills.after });
  await before.click();
  await before.click();
  await expect(page.getByRole('heading', { name: 'September 2030' })).toBeVisible();
  await expect(before).toBeDisabled();
  for (let i = 0; i < 14; i++) await after.click();
  await expect(page.getByRole('heading', { name: 'November 2031' })).toBeVisible();
  await expect(after).toBeDisabled();
  // Android's back button still leaves for Home, whatever you looked at.
  await page.goBack();
  await expect(page.locator('.hero')).toBeVisible();
});

test('a bill you already paid is not set aside twice', async ({ page }) => {
  const t = await openSample(page);
  const { tab, bills, sheet, button, close, closed, said, undo, weekly, row } = hands(page, t);
  await expect(weekly).toHaveText('$72');
  await tab('bills');
  await row('Prêt Zed').click();
  await button(t.bills.already).click();
  await expect(page.getByLabel(t.bills.howMuch)).toHaveValue('118.75');
  // The balance is from Friday, so it can't have felt a payment made today.
  await expect(sheet()).not.toContainText(t.bills.inBalance);
  await button(t.go.save).click();
  await closed();
  await said(t.bills.counted);
  await expect(page.getByRole('button', { name: 'Friday, November 22, $118.75, paid' })).toBeVisible();
  await expect(page.locator('.cal-foot')).toContainText('Still to come $85');
  await bills('list');
  await expect(row('Prêt Zed')).toContainText('Next on Dec 6');
  await row('Prêt Zed').click();
  await expect(page.getByLabel(t.repeats.nextDate)).toHaveValue('2030-12-06');
  await close();
  await closed();
  // The money left the account, and the bill isn't waiting for it any more.
  await tab('home');
  await expect(weekly).toHaveText('$72');
  await expect(page.locator('.stat').nth(1)).toContainText('$85');
  await undo();
  await expect(page.locator('.stat').nth(1)).toContainText('$118.75');
});

test('only the next payment of a bill can be marked as paid', async ({ page }) => {
  const t = await openSample(page);
  const { tab, sheet, button, close, row } = hands(page, t);
  await tab('bills');
  await page.getByRole('button', { name: t.bills.after }).click();
  await row('Prêt Zed').first().click();
  await expect(sheet()).toContainText('Friday, December 6');
  await expect(button(t.bills.already)).toHaveCount(0);
  await close();
  await row('Assurance Bidule').click();
  await expect(sheet()).toContainText('Tuesday, December 3');
  await expect(button(t.bills.already)).toBeVisible();
});

test('when the balance was typed today, it asks if the money is already gone', async ({ page }) => {
  const t = await openSample(page);
  const { tab, settings, button, closed, weekly, row } = hands(page, t);
  await settings(t.settings.checkBalances);
  const typed = page.getByLabel('Scotia chequing');
  const before = Number((await typed.inputValue()).replace(/[^\d.]/g, ''));
  await typed.fill((before - 118.75).toFixed(2));
  await button(t.balances.save).click();
  await closed();
  await tab('home');
  // It looks like 118.75 was spent.
  const low = Number((await weekly.textContent())!.replace(/[^\d.-]/g, ''));
  await tab('bills');
  await row('Prêt Zed').click();
  await button(t.bills.already).click();
  await button(t.bills.inBalanceYes).click();
  await closed();
  await tab('home');
  await expect(weekly).toHaveText('$72');
  expect(low).toBe(0);
});

test('a card payment says what to pay the bank, new purchases included', async ({ page }) => {
  const t = await openSample(page);
  const { tab, sheet, row } = hands(page, t);
  await tab('bills');
  await page.getByRole('button', { name: t.bills.after }).click();
  await row('Payment for Scotia credit card').click();
  await expect(sheet()).toContainText(t.bills.planned);
  const [planned, fresh, whole] = await sheet().locator('.step b').allTextContents();
  const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, '')) * 100);
  expect(planned).toBe('$90.00');
  expect(cents(fresh!)).toBeGreaterThan(0);
  expect(cents(whole!)).toBe(cents(planned!) + cents(fresh!));
});
