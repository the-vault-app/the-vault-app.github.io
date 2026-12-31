import { addDays } from '../../src/core/dates';
import { type Change, put } from '../../src/data/model';
import { expect, hands, openSample, test, typePin } from './app';
import { sample, TODAY } from './sample';

const nudge = '.nudge';

test('money that came in gets sorted from the home screen', async ({ page }) => {
  const t = await openSample(page);
  const { said, undo } = hands(page, t);
  const ask = page.locator(nudge).filter({ hasText: '$150.00 came in on Nov 16' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: t.income.side }).click();
  await said(t.income.side);
  await expect(ask).toHaveCount(0);
  await undo();
  await expect(ask).toBeVisible();
});

test('"Later" puts a question away for a few days', async ({ page }) => {
  const t = await openSample(page);
  const ask = page.locator(nudge).filter({ hasText: '$150.00 came in' });
  await ask.getByRole('button', { name: t.nudge.later }).click();
  await expect(ask).toHaveCount(0);
  await page.reload();
  await typePin(page);
  await expect(page.locator('.hero')).toBeVisible();
  await expect(ask).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2030-11-23T10:00:00'));
  await page.reload();
  await typePin(page);
  // The new week is more pressing. This one comes right after.
  await expect(page.locator(nudge).first()).toContainText(t.nudge.fetch);
  await expect(ask).toBeVisible();
});

test('a new week asks for the balances, then shows a new number', async ({ page }) => {
  const t = await openSample(page, { today: addDays(TODAY, 3) });
  const { button, closed, weekly } = hands(page, t);
  // Friday: nothing spent yet this week, and the loan payment went out today.
  await expect(page.locator('.hero')).toContainText('$0 spent');
  await expect(page.locator('.hero')).toContainText('7 days left');
  const before = await weekly.innerText();
  await page.locator(nudge).filter({ hasText: t.nudge.check }).getByRole('button', { name: t.nudge.checkButton }).click();
  await page.getByLabel('Scotia chequing').fill('3400');
  await button(t.balances.save).click();
  await closed();
  await expect(page.locator(nudge).filter({ hasText: t.nudge.check })).toHaveCount(0);
  await expect(weekly).not.toHaveText(before);
});

test('payday: did the money come in?', async ({ page }) => {
  const records = sample().map((change): Change =>
    change.kind === 'settings' && change.value
      ? put('settings', { ...change.value, mode: 'pay', modeSince: '2030-11-01', pay: { cents: 64000, cadence: 'weekly', anchor: '2030-11-22' } })
      : change,
  );
  const t = await openSample(page, { today: addDays(TODAY, 3), records });
  const { sheet, close, settings, row } = hands(page, t);
  const ask = page.locator(nudge).filter({ hasText: t.nudge.payday });
  await expect(ask).toContainText('$640.00 was due today.');
  await ask.getByRole('button', { name: t.nudge.paydayYes, exact: true }).click();
  // Then where it goes, without anything to put away: there are no goals.
  await expect(sheet()).toContainText(t.split.pay);
  await expect(sheet()).toContainText('$640.00');
  await expect(sheet().getByRole('button', { name: /Put/ })).toHaveCount(0);
  await close();
  await expect(ask).toHaveCount(0);
  await settings();
  // 3613.38 plus the pay, minus the loan payment of 118.75 that went out today.
  await expect(row('Scotia chequing')).toContainText('$4,134.63');
});

test('not enough for the next bill: it says which one, and how much is missing', async ({ page }) => {
  const records = sample().map((change): Change => (change.kind === 'account' && change.value?.spendable ? put('account', { ...change.value, balance: change.value.id === 'chq' ? 2000 : 1000 }) : change));
  const t = await openSample(page, { records });
  const warning = page.locator(nudge).first();
  await expect(warning).toContainText('Not enough for Prêt Zed on Friday');
  await expect(warning).toContainText(/You’d be \$\d+ short/);
  await expect(hands(page, t).weekly).toHaveText('$0');
  await expect(page.locator('.hero')).toHaveClass(/red/);
});

test('how long the money lasts, at your real pace', async ({ page }) => {
  const t = await openSample(page);
  await page.locator('.stat').first().click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet).toContainText('$4,218.65');
  await expect(sheet).toContainText('Feb 10, 2031');
  await expect(sheet).toContainText('Apr 2, 2031');
  await expect(sheet).toContainText(t.lasts.plusBills);
});

test('money for more than two years has no end date', async ({ page }) => {
  const records = sample().map((change): Change => (change.kind === 'account' && change.value?.id === 'chq' ? put('account', { ...change.value, balance: 9000000 }) : change));
  const t = await openSample(page, { records });
  await page.locator('.stat').first().click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet.locator('.step').filter({ hasText: t.lasts.never }).first()).toContainText(t.home.lasts);
  await expect(sheet).not.toContainText(t.lasts.end);
});

test('the end of the plan comes close, in French', async ({ page }) => {
  const records = sample().map((change): Change => (change.kind === 'settings' && change.value ? put('settings', { ...change.value, target: '2030-12-05' }) : change));
  const t = await openSample(page, { lang: 'fr', records });
  const ask = page.locator(nudge).filter({ hasText: t.nudge.stretchText });
  await expect(ask.locator('h2')).toHaveText('Ton argent est planifié jusqu’au 5\u00a0déc.');
});

test('the two small numbers stay right under the big one', async ({ page }) => {
  const t = await openSample(page);
  const above = page.locator('.pair').locator('xpath=preceding-sibling::*[1]');
  // Money to sort and repeats to look at can wait below.
  await expect(page.locator(nudge)).toHaveCount(2);
  await expect(above).toHaveClass(/fresh-line/);
  await expect(above.locator('xpath=preceding-sibling::*[1]')).toHaveClass(/hero/);
  // Something that changes the number itself can't.
  await page.clock.setFixedTime(new Date('2030-11-22T10:00:00'));
  await page.reload();
  await typePin(page);
  await expect(above).toContainText(t.nudge.check);
});
