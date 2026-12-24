import { put } from '../../src/data/model';
import { expect, hands, openSample, test } from './app';
import { sample, TODAY } from './sample';

test('the debts: what you owe, and when each one ends', async ({ page }) => {
  const t = await openSample(page);
  const { bills, row, sheet } = hands(page, t);
  await bills('debts');
  await expect(page.locator('main .stat')).toContainText('$4,155');
  await expect(page.locator('main .stat')).toContainText('Debt-free in August 2034 if nothing changes');
  // The dearest one first.
  await expect(page.locator('main .rows .row').first()).toContainText('Scotia credit card');
  await expect(row('Scotia credit card')).toContainText('19.99% · $90 a month');
  await expect(row('Scotia credit card')).toContainText('Paid off in Aug 2031');
  await expect(row('Piano loan')).toContainText('Paid off in Aug 2034');
  await row('Piano loan').click();
  await expect(sheet().locator('.payoff')).toContainText('Paid off in August 2034');
});

test('the planner shows what a payment does, and Home shows the same after saving', async ({ page }) => {
  const t = await openSample(page);
  const { bills, tab, row, sheet, button, closed, said, undo, weekly } = hands(page, t);
  const before = await weekly.textContent();
  await bills('debts');
  await row('Scotia credit card').click();
  await expect(sheet()).toContainText('$742.10');
  await expect(sheet()).toContainText('+ $13 of new purchases, already set aside');
  await expect(page.getByLabel(t.repeats.from)).toHaveValue('chq');
  const slider = sheet().getByRole('slider');
  const amount = page.getByLabel(t.planner.amount);
  await expect(amount).toHaveValue('90.00');
  await expect(sheet().locator('.payoff')).toContainText('Paid off in August 2031');
  await expect(sheet().locator('.payoff')).toContainText('Minimum only');

  await amount.fill('150');
  await expect(sheet().locator('.payoff')).toContainText('Paid off in May 2031');
  await expect(sheet().locator('.payoff')).toContainText('6 payments and $34 of interest');
  const shown = (await sheet().locator('.effect b').first().textContent())!;
  expect(shown).not.toBe(before);

  // The two ends of the slider.
  await slider.press('Home');
  await expect(amount).toHaveValue('37.11');
  await expect(slider).toHaveAttribute('aria-valuetext', '$37.11');
  await slider.press('End');
  await expect(sheet().locator('.payoff')).toContainText('Paid off in December 2030');
  await expect(sheet().locator('.payoff')).toContainText('1 payment and');
  await expect(sheet().locator('.payoff')).toContainText('All at once');

  await amount.fill('150');
  await button(t.go.save).click();
  await closed();
  await said(t.planner.saved);
  await expect(row('Scotia credit card')).toContainText('$150 a month');
  await expect(row('Scotia credit card')).toContainText('Paid off in May 2031');
  await tab('home');
  await expect(weekly).toHaveText(shown);
  await undo();
  await expect(weekly).toHaveText(before!);
});

test('all of it, today', async ({ page }) => {
  const t = await openSample(page);
  const { bills, row, sheet, button, closed } = hands(page, t);
  await bills('debts');
  await row('Scotia credit card').click();
  await page.getByLabel(t.planner.next).fill(TODAY);
  await sheet().getByRole('slider').press('End');
  await expect(sheet().locator('.payoff')).toContainText('Paid off in November 2030');
  await expect(sheet().locator('.payoff')).toContainText(t.planner.once);
  await button(t.go.save).click();
  await closed();
  await expect(page.locator('main .stat')).toContainText('$3,4');
});

test('looking around in the planner saves nothing', async ({ page }) => {
  const t = await openSample(page);
  const { bills, tab, row, sheet, close, weekly } = hands(page, t);
  const before = await weekly.textContent();
  await bills('debts');
  await row('Scotia credit card').click();
  await sheet().getByRole('slider').press('End');
  await expect(sheet().locator('.effect')).toContainText('→');
  await close();
  await expect(row('Scotia credit card')).toContainText('$90 a month');
  await tab('home');
  await expect(weekly).toHaveText(before!);
});

test('only the minimum, said as such', async ({ page }) => {
  const t = await openSample(page);
  const { bills, row, sheet, button, closed } = hands(page, t);
  await bills('debts');
  await row('Scotia credit card').click();
  await sheet().getByRole('slider').press('Home');
  await expect(sheet().locator('.payoff')).toContainText('Paid off in');
  await button(t.go.save).click();
  await closed();
  await expect(row('Scotia credit card')).toContainText('Minimum only');
  await row('Scotia credit card').click();
  await expect(sheet().getByRole('slider')).toHaveValue('0');
  // Less than that is possible, and it says what it is.
  await page.getByLabel(t.planner.amount).fill('20');
  await expect(sheet()).toContainText('Less than the minimum of $37.11');
});

test('a loan keeps its dates, and never ends when the payment is below its interest', async ({ page }) => {
  const t = await openSample(page);
  const { bills, row, sheet, button, closed } = hands(page, t);
  await bills('debts');
  await row('Piano loan').click();
  const amount = page.getByLabel(t.cadence.monthly);
  await expect(amount).toHaveValue('85.00');
  await amount.fill('12');
  await expect(sheet().locator('.payoff')).toContainText('This never pays it off');
  await amount.fill('200');
  await expect(sheet().locator('.payoff')).toContainText('As it is now, Aug 2034');
  await button(t.go.save).click();
  await closed();
  await expect(row('Piano loan')).toContainText('$200 a month');
  await bills('list');
  await expect(row('Piano loan')).toContainText('Next on Nov 30');
});

test('without a rate it asks for one, and then it knows', async ({ page }) => {
  const t = await openSample(page);
  const { bills, settings, row, sheet, button, closed, close } = hands(page, t);
  await settings('Scotia credit card');
  await page.getByLabel(t.account.apr).fill('');
  await page.getByLabel(t.account.apr).blur();
  await close();
  await bills('debts');
  await expect(row('Scotia credit card')).toContainText(t.debts.noRate);
  await expect(page.locator('main .stat')).toContainText(t.debts.needsRate);
  await row('Scotia credit card').click();
  await expect(sheet().locator('.payoff')).toContainText(t.planner.unknown);
  await page.getByLabel(t.planner.apr).fill('19.99');
  await expect(sheet().locator('.payoff')).toContainText('Paid off in August 2031');
  await button(t.go.save).click();
  await closed();
  await expect(row('Scotia credit card')).toContainText('19.99%');
});

test('it says so when a payment would leave nothing, or take the whole pay', async ({ page }) => {
  // 160 of pay a week. The bills take about 130 of it, and with the whole card in it more than there is.
  const pay = { cents: 16000, cadence: 'weekly', anchor: '2030-11-22', accountId: 'chq' } as const;
  const records = sample().map((change) => (change.kind === 'settings' && change.value ? put('settings', { ...change.value, mode: 'pay', pay }) : change));
  const t = await openSample(page, { records });
  const { bills, row, sheet } = hands(page, t);
  await bills('debts');
  await row('Scotia credit card').click();
  const amount = page.getByLabel(t.planner.amount);
  const effect = sheet().locator('.effect');
  await expect(effect).not.toContainText(t.planner.savings);
  await amount.fill('700');
  await expect(effect).toContainText(t.planner.savings);
  // The bigger number isn't shown as an improvement.
  await expect(effect.locator('p').first()).not.toContainText('→');
});
