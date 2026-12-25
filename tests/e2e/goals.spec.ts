import type { Page } from '@playwright/test';
import { addDays } from '../../src/core/dates';
import { type Change, put } from '../../src/data/model';
import type { en } from '../../src/i18n/en';
import { expect, hands, openSample, test } from './app';
import { at, goal, sample, TODAY } from './sample';

const card = (page: Page, text: string) => page.locator('.nudge').filter({ hasText: text });
const row = (page: Page, name: string) => page.locator('.goal').filter({ hasText: name });

async function toGoals(page: Page, t: typeof en) {
  await hands(page, t).tab('budgets');
  await page.getByRole('radio', { name: t.goals.goals, exact: true }).click();
}

/** Closes the sheet on top. The one under it stays. */
async function back(page: Page, t: typeof en) {
  const open = await page.locator('dialog[open]').count();
  await hands(page, t).button(t.go.close).click();
  await expect(page.locator('dialog[open]')).toHaveCount(open - 1);
}

const withPay = (more: object = {}) =>
  sample().map((change): Change =>
    change.kind === 'settings' && change.value
      ? put('settings', { ...change.value, mode: 'pay', modeSince: '2030-11-01', pay: { cents: 64000, cadence: 'weekly', anchor: '2030-11-22' }, ...more })
      : change,
  );

test('a new goal: try an amount, see what it does, then save it', async ({ page }) => {
  const t = await openSample(page);
  const { tab, sheet, button, closed, said, undo, weekly } = hands(page, t);
  await expect(weekly).toHaveText('$72');
  await toGoals(page, t);
  await expect(page.locator('main')).toContainText(t.goals.empty);
  await page.locator('main').getByRole('button', { name: t.goals.add, exact: true }).last().click();
  await expect(button(t.go.save)).toBeDisabled();
  await page.getByLabel(t.goals.name).fill('New PC');
  await page.getByLabel(t.goals.price).fill('900');
  await page.getByRole('radio', { name: t.goals.icons.pc }).click();
  await page.getByLabel(t.goals.each).fill('25');
  await expect(sheet()).toContainText('Ready in July 2031');
  await expect(sheet()).toContainText('36 weeks at $25.');
  await expect(sheet()).toContainText('$72 → $47');
  await expect(sheet()).toContainText('The same $25 a week on your Scotia credit card');
  // Up to the whole week, never more.
  await page.getByRole('slider').press('End');
  await expect(page.getByLabel(t.goals.each)).toHaveValue('237.00');
  await page.getByLabel(t.goals.each).fill('25');
  await button(t.go.save).click();
  await closed();
  await said(t.goals.done);
  await expect(row(page, 'New PC')).toContainText('$0 of $900');
  await expect(row(page, 'New PC')).toContainText('$25 a week · Ready in Jul 2031');
  await tab('home');
  await expect(weekly).toHaveText('$47');
  await expect(page.locator('.budgets').first()).toContainText('New PC');
  await undo();
  await expect(weekly).toHaveText('$72');
});

test('a date instead of an amount', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal()] });
  const { sheet, button, closed } = hands(page, t);
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await expect(sheet()).toContainText('43 weeks at $20.');
  await button(t.goals.pickDate).click();
  await page.getByLabel(t.goals.by).fill('2031-04-17');
  // 860 left, over the 22 weeks that end by then.
  await expect(sheet()).toContainText('22 weeks at $40.');
  await expect(sheet()).toContainText('Ready in April 2031');
  await button(t.go.save).click();
  await closed();
  await expect(row(page, 'New PC')).toContainText('$40 a week');
  await row(page, 'New PC').click();
  await button(t.goals.pickAmount).click();
  // The amount from before is forgotten: it's one or the other.
  await expect(page.getByLabel(t.goals.each)).toHaveValue('');
});

test('every week it asks, and the number leaves room for it either way', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal()] });
  const { said, undo, weekly } = hands(page, t);
  const ask = card(page, 'Put $20 away for New PC?');
  await expect(ask).toContainText('Your $24 already leaves room for it.');
  await expect(weekly).toHaveText('$24');
  await ask.getByRole('button', { name: t.nudge.goalYes }).click();
  await said('$20 put away');
  await expect(ask).toHaveCount(0);
  await expect(weekly).toHaveText('$24');
  await toGoals(page, t);
  await expect(row(page, 'New PC')).toContainText('$360 of $1,200');
  await undo();
  await expect(row(page, 'New PC')).toContainText('$340 of $1,200');
  await hands(page, t).tab('home');
  await ask.getByRole('button', { name: t.nudge.goalNo }).click();
  await said(t.nudge.goalSkipped);
  await expect(ask).toHaveCount(0);
  // Its 20 goes over all the weeks until the target.
  await expect(weekly).toHaveText('$26');
});

test('kept in your TFSA: you move it, and your bank has less', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ accountId: 'tfsa' })] });
  const { tab, settings, row: line, sheet, weekly, button, closed } = hands(page, t);
  const ask = card(page, 'Put $20 away for New PC?');
  await expect(ask).toContainText('Move $20 to your Wealthsimple TFSA, then tap here.');
  const before = await weekly.innerText();
  await ask.getByRole('button', { name: t.nudge.goalMoved }).click();
  // The balance was typed this Friday: it may be without the 20 already.
  await expect(card(page, t.bills.inBalance)).toBeVisible();
  await card(page, t.bills.inBalance).getByRole('button', { name: t.bills.inBalanceNo }).click();
  await expect(ask).toHaveCount(0);
  await expect(weekly).toHaveText(before);
  await tab('activity');
  await line('$20.00').click();
  await expect(sheet()).toContainText('New PC');
  await expect(sheet()).toContainText(t.tx.putAway);
  await expect(button(t.tx.notGoal)).toHaveCount(0);
  await back(page, t);
  await closed();
  await toGoals(page, t);
  await expect(row(page, 'New PC')).toContainText('$360 of $1,200');
  await settings();
  await expect(line('Scotia chequing')).toContainText('$3,593.38');
});

test('put money in and take it out by hand, within what there is', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ weekly: undefined })] });
  const { sheet, button, said } = hands(page, t);
  await toGoals(page, t);
  await expect(row(page, 'New PC')).toContainText(t.goals.whenever);
  await row(page, 'New PC').click();
  await button(t.goals.put).click();
  const howMuch = sheet().getByLabel(t.goals.howMuch);
  await howMuch.fill('99999');
  await expect(sheet()).toContainText(/Your bills leave \$[\d,.]+/);
  await expect(button(t.goals.put)).toBeDisabled();
  await howMuch.fill('60');
  await button(t.goals.put).click();
  await said('$60.00 put away');
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await expect(sheet()).toContainText('$400.00');
  await button(t.goals.take).click();
  await howMuch.fill('401');
  await expect(sheet()).toContainText('It only has $400.00');
  await howMuch.fill('400');
  await button(t.goals.take).click();
  await said('$400.00 taken out');
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await expect(sheet()).toContainText('$0.00');
  await expect(button(t.goals.take)).toBeDisabled();
  await expect(button(t.goals.bought)).toHaveCount(0);
});

test('bought: a purchase from the bank is paid by the goal, and can be given back', async ({ page }) => {
  const big = put('transaction', {
    id: 'pc-line', accountId: 'chq', date: '2030-11-18', cents: -30000, kind: 'expense', name: 'Ordi Zed', merchant: 'ordi zed', categoryId: 'shopping', categoryBy: 'auto', source: 'statement', createdAt: new Date(`${TODAY}T08:00:00`).getTime(),
  });
  const t = await openSample(page, { records: [...sample(), big, goal({ target: 31000, weekly: undefined, saved: 31000 })] });
  const { tab, sheet, button, said, closed, row: line, weekly } = hands(page, t);
  // 300 in one go is far too much for a week.
  await expect(page.locator('.hero')).toHaveClass(/red/);
  await expect(weekly).toHaveText('$0');
  await toGoals(page, t);
  await expect(row(page, 'New PC')).toContainText(t.goals.full);
  await row(page, 'New PC').click();
  await button(t.goals.bought).click();
  await expect(sheet()).toContainText(t.goals.pick);
  await sheet().locator('.row').filter({ hasText: 'Ordi Zed' }).click();
  await said(t.goals.didBuy);
  await expect(sheet()).toContainText('$300.00');
  await expect(sheet()).toContainText('Bought yesterday');
  await expect(sheet()).toContainText('It has $10.00');
  await back(page, t);
  await closed();
  await tab('home');
  // As if it was never bought: the 310 was already kept out of the weeks.
  await expect(weekly).toHaveText('$47');
  await tab('activity');
  await line('Ordi Zed').click();
  await expect(sheet()).toContainText('Your goal paid $300.00');
  await button(t.tx.notGoal).click();
  await said(t.tx.saved);
  await back(page, t);
  await toGoals(page, t);
  await expect(row(page, 'New PC')).toContainText('$310 of $310');
  await tab('home');
  await expect(weekly).toHaveText('$0');
});

test('bought, typed in: the goal pays what it can and the week pays the rest', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ target: 40000, weekly: undefined })] });
  const { tab, sheet, button, weekly, closed, row: line } = hands(page, t);
  await expect(weekly).toHaveText('$44');
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await button(t.goals.bought).click();
  await page.getByLabel(t.goals.cost).fill('350');
  await expect(sheet()).toContainText('Your goal pays $340.00. The other $10.00 comes out of your week.');
  await button(t.go.save).click();
  await expect(sheet()).toContainText('Bought today');
  await back(page, t);
  await closed();
  await tab('home');
  await expect(weekly).toHaveText('$34');
  await tab('activity');
  await expect(line('New PC')).toContainText('$350.00');
});

test('deleting a goal says how much goes back first', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal()] });
  const { tab, sheet, button, said, undo, closed, weekly } = hands(page, t);
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await button(t.goals.remove).click();
  await expect(sheet()).toContainText('Its $340.00 goes back to your weeks.');
  await button(t.go.cancel).click();
  await button(t.goals.remove).click();
  await button(t.goals.remove).click();
  await closed();
  await said(t.goals.removed);
  await expect(page.locator('main')).toContainText(t.goals.empty);
  await tab('home');
  await expect(weekly).toHaveText('$72');
  await undo();
  await expect(weekly).toHaveText('$24');
});

test('after "It’s in", it shows where the pay goes, to the cent', async ({ page }) => {
  const t = await openSample(page, { today: addDays(TODAY, 3), records: [...withPay({ checkedWeek: '2030-11-22' }), goal()] });
  const { sheet, button, closed, said } = hands(page, t);
  // The money for the goal is asked for once the pay is there.
  await expect(card(page, 'Put $20 away')).toHaveCount(0);
  await card(page, t.nudge.payday).getByRole('button', { name: t.nudge.paydayYes, exact: true }).click();
  await expect(sheet()).toContainText('Your pay');
  await expect(sheet()).toContainText('$640.00');
  await expect(sheet()).toContainText('Came in today');
  const amounts = (await sheet().locator('.step b.num').allInnerTexts()).map((text) => Math.round(Number(text.replace(/[$,]/g, '')) * 100));
  expect(amounts.length).toBeGreaterThanOrEqual(3);
  expect(amounts.reduce((a, b) => a + b)).toBe(64000);
  await sheet().locator('button.step').click();
  await expect(sheet().locator('.nested')).toHaveText('Nothing is due before Nov 29.');
  await button('Put $20 away').click();
  await closed();
  await said('$20 put away');
  await expect(card(page, 'Put $20 away')).toHaveCount(0);
});

test('a pay every two weeks covers two weeks, and names the bills before the next one', async ({ page }) => {
  const pay = { cents: 128000, cadence: 'biweekly', anchor: '2030-11-22' };
  const t = await openSample(page, { today: addDays(TODAY, 3), records: [...withPay({ checkedWeek: '2030-11-22', pay }), goal()] });
  const { sheet } = hands(page, t);
  await card(page, t.nudge.payday).getByRole('button', { name: t.nudge.paydayYes, exact: true }).click();
  await expect(sheet()).toContainText('For 2 weeks');
  await expect(sheet().locator('.step').filter({ hasText: t.goals.goals })).toContainText('$40.00');
  await sheet().locator('button.step').click();
  const bills = sheet().locator('.nested');
  await expect(bills).toContainText('3 are due before Dec 6');
  for (const name of ['Piano loan', 'Assurance Bidule', 'Scotia credit card']) await expect(bills).toContainText(name);
});

test('money the bank shows leaving for your TFSA: was it for the goal?', async ({ page }) => {
  const line = put('transaction', {
    id: 'move', accountId: 'chq', date: '2030-11-18', cents: -2000, kind: 'transfer', name: 'Transfer', merchant: 'transfer-out', categoryId: 'other', categoryBy: 'auto', source: 'statement', importId: 'b2', bankKey: 'move', createdAt: new Date(`${TODAY}T08:00:00`).getTime(),
  });
  const t = await openSample(page, { records: [...sample(), line, goal({ accountId: 'tfsa' })] });
  const { tab, sheet, button, said, closed, row: item } = hands(page, t);
  const ask = card(page, 'Was this $20 for New PC?');
  await expect(card(page, 'Put $20 away')).toHaveCount(0);
  await ask.getByRole('button', { name: t.nudge.foundYes, exact: true }).click();
  await said('$20 put away');
  await expect(ask).toHaveCount(0);
  await tab('activity');
  await item('Transfer').click();
  await expect(sheet()).toContainText(t.tx.putAway);
  await button(t.tx.notGoal).click();
  await back(page, t);
  await closed();
  await tab('home');
  // Not that line: then the question is whether you did it at all.
  await ask.getByRole('button', { name: t.nudge.foundNo, exact: true }).click();
  await expect(ask).toHaveCount(0);
  await expect(card(page, 'Put $20 away for New PC?')).toBeVisible();
});

test('bought from the bank while the money is in your TFSA: it asks to bring it back', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ accountId: 'tfsa', weekly: undefined, target: 34000 })] });
  const { tab, sheet, button, closed } = hands(page, t);
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await button(t.goals.bought).click();
  await button(t.go.save).click();
  await expect(sheet()).toContainText('Did you move $340.00 back from your Wealthsimple TFSA?');
  await back(page, t);
  await closed();
  await tab('home');
  const ask = card(page, 'Did you move $340.00 back from your Wealthsimple TFSA?');
  await ask.getByRole('button', { name: t.nudge.goalBackYes }).click();
  // The balance was typed before this purchase, so it can't have felt it: nothing more to ask.
  await expect(card(page, t.nudge.paydayIn)).toHaveCount(0);
  await expect(ask).toHaveCount(0);
  await expect(hands(page, t).weekly).toHaveText('$72');
});

test('money that came back and wasn’t needed stays the goal’s, without moving it again', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ accountId: 'tfsa', weekly: undefined, returned: 5000 })] });
  const { sheet, button, closed } = hands(page, t);
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await button(t.goals.remove).click();
  // $50 is in the bank, the rest is still over there.
  await expect(sheet()).toContainText('Its $290.00 stays in your Wealthsimple TFSA.');
  await button(t.go.cancel).last().click();
  await button(t.goals.take).click();
  await page.getByLabel(t.goals.howMuch).fill('50');
  await expect(sheet()).not.toContainText('at your bank too');
  await sheet().getByRole('button', { name: t.goals.take, exact: true }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await expect(sheet()).toContainText('$290.00');
  // The next one has to come from the TFSA.
  await button(t.goals.take).click();
  await expect(sheet()).toContainText('at your bank too');
  await back(page, t);
  await back(page, t);
  await closed();
});

test('a bill the bank can’t cover: a goal can, if you say so', async ({ page }) => {
  const records = sample().map((change): Change => (change.kind === 'account' && change.value?.spendable ? put('account', { ...change.value, balance: change.value.id === 'chq' ? 45000 : 1000 }) : change));
  const t = await openSample(page, { records: [...records, goal({ weekly: undefined })] });
  const { said } = hands(page, t);
  const warning = page.locator('.nudge').first();
  await expect(warning).toContainText('Not enough for');
  await expect(warning.getByRole('button', { name: t.nudge.shortButton })).toBeVisible();
  const first = await warning.locator('h2').innerText();
  await warning.getByRole('button', { name: /Take \$[\d.]+ from New PC/ }).click();
  await said(/\$[\d.]+ taken from New PC/);
  // That one is covered. The next one that isn't takes its place.
  await expect(warning.locator('h2')).not.toHaveText(first);
  await expect(warning.locator('h2')).toContainText('Not enough for Assurance Bidule on Dec 3');
});

test('a date that passed: nothing is planned until there is a new one', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ weekly: undefined, by: '2030-11-10' })] });
  const { sheet } = hands(page, t);
  const ask = card(page, 'New PC isn’t full yet, and its date has passed');
  await expect(ask).toContainText('$860.00 to go.');
  await ask.getByRole('button', { name: t.nudge.goalDateButton }).click();
  await expect(sheet()).toContainText(t.goals.passed);
  await page.getByLabel(t.goals.by).fill('2031-06-01');
  await expect(sheet()).not.toContainText(t.goals.passed);
  await expect(sheet()).toContainText('Ready in');
});

test('goals that leave nothing to spend say so, in red', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ weekly: 40000, target: undefined })] });
  await expect(page.locator('.hero')).toHaveClass(/red/);
  await expect(page.locator('.hero')).toContainText(t.home.squeezed);
  await page.locator('.hero').click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet).toContainText('In your goals');
  await expect(sheet).toContainText('−$340.00');
  await expect(sheet).toContainText(/Your goals until/);
});

test('moving a goal that holds money asks whether the money moved too', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ weekly: undefined })] });
  const { sheet, button } = hands(page, t);
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await page.getByLabel(t.goals.kept).selectOption('tfsa');
  await expect(sheet()).toContainText('Did you move the $340.00?');
  await button(t.goals.placedNo).click();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await expect(page.getByLabel(t.goals.kept)).toHaveValue('tfsa');
  await expect(sheet()).toContainText('$340.00');
});

test('removing an account that keeps a goal asks where its money goes', async ({ page }) => {
  const t = await openSample(page, { records: [...sample(), goal({ accountId: 'tfsa', weekly: undefined })] });
  const { settings, sheet, button, closed } = hands(page, t);
  await settings('Wealthsimple TFSA');
  await button(t.account.remove).click();
  await expect(sheet()).toContainText('It keeps $340.00 for New PC.');
  await button(t.goals.accountKeep).click();
  await closed();
  await toGoals(page, t);
  await expect(row(page, 'New PC')).toContainText('$340 of $1,200');
  await expect(page.locator('main')).toContainText(t.goals.asideText);
});

test('what you put away each week before becomes a goal', async ({ page }) => {
  const t = await openSample(page, { records: withPay({ weeklySavings: 1500 }) });
  await toGoals(page, t);
  await expect(row(page, t.goals.unnamed)).toContainText('$15 a week');
  await row(page, t.goals.unnamed).click();
  const { sheet, button, closed } = hands(page, t);
  await expect(sheet()).toContainText(t.goals.grows);
  // No name typed: it keeps the one it has, in your language.
  await page.getByLabel(t.goals.each).fill('10');
  await button(t.go.save).click();
  await closed();
  await expect(row(page, t.goals.unnamed)).toContainText('$10 a week');
});

test('in French, a week without pay', async ({ page }) => {
  const t = await openSample(page, { lang: 'fr', records: [...sample(), goal()] });
  await toGoals(page, t);
  await page.locator('.where').click();
  const { sheet } = hands(page, t);
  await expect(sheet()).toContainText('Ta semaine, avec tes économies');
  await sheet().locator('button.step').click();
  await expect(sheet()).toContainText(/Rien à payer avant le 22\snov\.(?!\.)/);
});

/** You typed your balance this morning, and this much was missing. */
const typedToday = (missing: number, cents?: number): Change[] =>
  sample().flatMap((change): Change[] => {
    if (change.kind !== 'account' || change.id !== 'chq' || !change.value) return [change];
    const balanceAt = at(TODAY, 8);
    const gap = { id: 'gap', accountId: 'chq', date: TODAY, since: change.value.balanceDate, until: TODAY, cents: -missing, kind: 'expense' as const, name: '', merchant: 'adjustment', categoryId: 'other', categoryBy: 'auto' as const, source: 'adjustment' as const, createdAt: balanceAt };
    return [put('account', { ...change.value, balance: cents ?? change.value.balance, balanceDate: TODAY, balanceAt }), put('transaction', gap)];
  });

test('bought on the day you typed your balance: it asks which came first', async ({ page }) => {
  const t = await openSample(page, { records: [...typedToday(35000), goal({ target: 40000, weekly: undefined })] });
  const { settings, sheet, button, closed, row: line, tab } = hands(page, t);
  await settings();
  const before = await line('Scotia chequing').innerText();
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await button(t.goals.bought).click();
  await page.getByLabel(t.goals.cost).fill('350');
  await button(t.go.save).click();
  await expect(sheet()).toContainText(t.bills.inBalance);
  // Another day: nothing to ask.
  await page.getByLabel(t.quick.day).fill(addDays(TODAY, -1));
  await expect(sheet()).not.toContainText(t.bills.inBalance);
  await page.getByLabel(t.quick.day).fill(TODAY);
  await button(t.bills.inBalanceYes).click();
  await expect(sheet()).toContainText('Bought today');
  await back(page, t);
  await closed();
  await tab('activity');
  await expect(line('New PC')).toContainText('$350.00');
  await expect(line(t.operations.adjustment)).toHaveCount(0);
  await settings();
  expect(await line('Scotia chequing').innerText()).toBe(before);
});

test('more than there is to put away: only if it was gone already', async ({ page }) => {
  const t = await openSample(page, { records: [...typedToday(50000, 60000), goal({ weekly: undefined, accountId: 'tfsa' })] });
  const { sheet, button, said } = hands(page, t);
  await toGoals(page, t);
  await row(page, 'New PC').click();
  await button(t.goals.put).click();
  const howMuch = sheet().getByLabel(t.goals.howMuch);
  await howMuch.fill('450');
  await button(t.goals.movedIt).click();
  await expect(sheet()).toContainText(t.bills.inBalance);
  await button(t.bills.inBalanceNo).click();
  await expect(sheet()).not.toContainText(t.bills.inBalance);
  await expect(sheet()).toContainText(/Your bills leave \$[\d,.]+/);
  await expect(button(t.goals.movedIt)).toBeDisabled();
  await howMuch.fill('');
  await howMuch.fill('450');
  await button(t.goals.movedIt).click();
  await button(t.bills.inBalanceYes).click();
  await said('$450.00 put away');
  await expect(sheet()).toContainText('$790.00');
});
