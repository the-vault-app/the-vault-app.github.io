import { expect, hands, openSample, test, typePin, words } from './app';

test('every step of the weekly number adds up on screen', async ({ page }) => {
  const t = await openSample(page);
  await page.locator('.hero').click();
  const value = async (label: string) => {
    const text = await page.locator('.step').filter({ has: page.locator('span', { hasText: new RegExp(`^${label}(?!,)`) }) }).locator('b').first().innerText();
    return Math.round(Number(text.replace('−', '-').replace(/[^\d.-]/g, '')) * 100);
  };
  const base = await value(t.why.base);
  expect((await value(t.why.inAccounts)) + (await value(t.why.newOnCards)) + (await value(t.why.addBack))).toBe(base);
  await page.locator('button.step').click();
  const bills = await page.locator('.step ~ .nested .num').allInnerTexts();
  const total = bills.reduce((sum, text) => sum + Math.round(Number(text.replace(/[^\d.]/g, '')) * 100), 0);
  expect(total).toBe(-(await value('Bills until')));
  const each = Math.floor((base - total) / 12);
  expect(await value('Split over 12 weeks')).toBe(each);
  expect(await value(t.why.safe)).toBe(each + (await value(t.why.spent)));
});

test('checking balances: two taps when nothing changed', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, closed, said, weekly } = hands(page, t);
  await settings(t.settings.checkBalances);
  await button(t.balances.allGood).click();
  await closed();
  await said(t.balances.saved);
  await page.getByRole('navigation').getByRole('button', { name: t.tabs.home }).click();
  await expect(weekly).toHaveText('$72');
});

test('a balance that is different keeps the gap as "Not tracked"', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, closed, tab, row, weekly, said, undo } = hands(page, t);
  await settings(t.settings.checkBalances);
  const chequing = page.getByLabel('Scotia chequing');
  await expect(chequing).toHaveValue('3,613.38');
  await chequing.fill('3553.38');
  await button(t.balances.save).click();
  await closed();
  await tab('activity');
  await expect(row(t.operations.adjustment)).toContainText('$60.00');
  await tab('home');
  // 60 more was spent this week.
  await expect(weekly).toHaveText('$12');
  await settings(t.settings.checkBalances);
  await page.getByLabel('Scotia chequing').fill('3613.38');
  await button(t.balances.save).click();
  await said(t.balances.saved);
  await undo();
  await expect(row('Scotia chequing')).toContainText('$3,553.38');
});

test('an overdrawn account and a card are typed the way the bank shows them', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, closed, row } = hands(page, t);
  await settings(t.settings.checkBalances);
  await page.getByLabel('BMO chequing').fill('45.10');
  await page.locator('.field').filter({ hasText: 'BMO chequing' }).getByRole('button', { name: t.balances.overdrawn }).click();
  await page.getByLabel('Scotia credit card').fill('1350');
  await button(t.balances.save).click();
  await closed();
  await expect(row('BMO chequing')).toContainText('−$45.10');
  await expect(row('Scotia credit card')).toContainText('$1,350.00');
  await expect(row('Scotia credit card')).toContainText(t.balances.owe);
});

test('a longer plan means less each week, and pay changes how it works', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, closed, tab, weekly, row } = hands(page, t);
  const result = page.locator('.result .sr');
  await settings(t.settings.plan);
  await expect(result).toHaveText('$237 a week');
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: t.plan.more }).click();
  await expect(page.locator('.stepper b')).toHaveText('16 weeks');
  const longer = Number((await result.innerText()).replace(/\D/g, ''));
  expect(longer).toBeLessThan(237);
  await page.getByLabel(t.plan.cushion).fill('400');
  await expect.poll(async () => Number((await result.innerText()).replace(/\D/g, ''))).toBe(longer - 25);

  await page.getByRole('radio', { name: t.plan.yes }).click();
  await page.getByLabel(t.plan.pay).fill('700');
  await page.getByLabel(t.plan.savings).fill('50');
  await button(t.go.save).click();
  await closed();
  await expect(row(t.settings.plan)).toContainText('Pay of $700');
  await tab('home');
  const shown = Number((await weekly.innerText()).replace(/\D/g, ''));
  expect(shown).toBeGreaterThan(300);
  await page.locator('.hero').click();
  await expect(page.getByText(t.why.payCovers)).toBeVisible();
});

test('add an account, rename it, keep it out of the number, delete it', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, closed, close, row, tab, weekly } = hands(page, t);
  await settings(t.settings.addAccount);
  await page.getByLabel(t.account.bank).selectOption('bmo');
  await page.getByLabel(t.account.type).selectOption('savings');
  await button(t.go.save).click();
  await expect(page.getByText(t.account.needBalance)).toBeVisible();
  await page.getByLabel(t.account.balance).fill('1200');
  await button(t.go.save).click();
  await closed();
  await expect(row('BMO savings')).toContainText('$1,200.00');
  await tab('home');
  // 1200 more over 12 weeks.
  await expect(weekly).toHaveText('$172');
  await settings('BMO savings');
  const counts = page.getByRole('switch', { name: t.account.counts });
  await expect(counts).toBeChecked();
  await page.getByLabel(t.account.name).fill('Rainy day');
  await counts.click();
  await expect(counts).not.toBeChecked();
  await close();
  await expect(row('Rainy day')).toContainText('$1,200.00');
  await tab('home');
  await expect(weekly).toHaveText('$72');
  await settings('Rainy day');
  await button(t.account.remove).click();
  await expect(page.getByText(t.account.removeText)).toBeVisible();
  await button(t.account.remove).click();
  await closed();
  await expect(row('Rainy day')).toHaveCount(0);
});

test('a loan: only its payment counts, the debt goes down on its own', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, closed, row, tab, bills, weekly } = hands(page, t);
  await settings(t.settings.addLoan);
  await page.getByLabel(t.account.loanName).fill('Sofa loan');
  await page.getByLabel(t.account.owed).fill('5000');
  await page.getByLabel(t.account.apr).fill('6,9');
  await page.getByLabel(t.account.loanPayment).fill('120');
  await page.getByLabel(t.account.loanNext).fill('2030-11-30');
  await button(t.go.save).click();
  await closed();
  await expect(row('Sofa loan')).toContainText('$5,000.00');
  await bills('list');
  await expect(row('Sofa loan')).toContainText('$120.00');
  await expect(row('Sofa loan')).toContainText('Next on Nov 30');
  await tab('home');
  // Three payments of 120 over 12 weeks is 30 a week.
  await expect(weekly).toHaveText('$42');

  // A month later the payment went out, the debt is smaller, and the bill is at the end of December.
  await page.clock.setFixedTime(new Date('2030-12-03T10:00:00'));
  await page.reload();
  await typePin(page);
  await settings('Sofa loan');
  // 11 days at 6.9% is 10.40, then 120 is paid.
  await expect(page.locator('dialog .row').first()).toContainText('$4,890.40');
  await expect(page.locator('dialog')).toContainText('Next on Dec 31');
});

test('what you typed is kept, whether you tap Done or go back', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, closed, row } = hands(page, t);
  await settings(t.settings.addLoan);
  await page.getByLabel(t.account.loanName).fill('Sofa loan');
  await page.getByLabel(t.account.owed).fill('5000');
  await page.getByLabel(t.account.apr).fill('6.9');
  // Done on the phone's keyboard, without leaving the field.
  await page.getByLabel(t.account.apr).press('Enter');
  await closed();
  await row('Sofa loan').click();
  await expect(page.getByLabel(t.account.apr)).toHaveValue('6.9');

  // The back gesture, with the name still being typed.
  await page.getByLabel(t.account.name).fill('My sofa');
  await page.keyboard.press('Escape');
  await closed();
  await expect(row('My sofa')).toBeVisible();
  await row('My sofa').click();
  await page.getByLabel(t.account.apr).fill('5.5');
  await page.keyboard.press('Escape');
  await closed();
  await row('My sofa').click();
  await expect(page.getByLabel(t.account.apr)).toHaveValue('5.5');
  await expect(sheet()).toBeVisible();
});

test('the card: what you pay each month', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, sheet, weekly, tab } = hands(page, t);
  await settings('Scotia credit card');
  await sheet().locator('.row').filter({ hasText: t.account.payment }).click();
  await page.getByLabel(t.planner.amount).fill('150');
  await page.getByLabel(t.planner.next).fill('2030-12-05');
  await button(t.go.save).click();
  await expect(sheet()).toContainText('$150.00');
  await sheet().getByRole('button', { name: t.go.close }).click();
  await tab('home');
  // 60 more, three times, over 12 weeks: 15 a week.
  await expect(weekly).toHaveText('$57');
});

test('your own categories', async ({ page }) => {
  const t = await openSample(page);
  const { settings, button, close, plus, closed, tab, row } = hands(page, t);
  await settings(t.settings.categories);
  await button(t.category.add).click();
  await page.getByLabel(t.category.name).fill('Pets');
  await page.getByRole('radio', { name: t.category.icons.paw }).click();
  await button(t.go.save).click();
  await expect(page.locator('dialog .row')).toContainText('Pets');
  await close();
  await plus();
  await page.keyboard.type('31');
  await page.locator('.cats').getByRole('button', { name: 'Pets' }).click();
  await closed();
  await tab('activity');
  await expect(row('Pets')).toContainText('$31.00');
  await settings(t.settings.categories);
  await page.locator('dialog .row').filter({ hasText: 'Pets' }).click();
  await button(t.category.remove).click();
  await close();
  await tab('activity');
  await expect(row('$31.00')).toContainText(t.categories.other);
});

test('switching language and theme keeps everything', async ({ page }) => {
  const t = await openSample(page);
  const { settings } = hands(page, t);
  await settings();
  await page.getByRole('radio', { name: 'Français' }).click();
  await expect(page.getByRole('heading', { name: words.fr.settings.title })).toBeVisible();
  await page.getByRole('radio', { name: words.fr.settings.light }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await hands(page, words.fr).tab('home');
  await expect(page.locator('.hero-number .sr')).toHaveText(/^72\s\$$/);
});
