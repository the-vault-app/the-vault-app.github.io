import type { Page } from '@playwright/test';
import { type Change, put, type Settings, type Wish } from '../../src/data/model';
import type { en } from '../../src/i18n/en';
import { expect, hands, openSample, test } from './app';
import { at, sample, TODAY } from './sample';

const card = (page: Page, text: string | RegExp) => page.locator('.nudge').filter({ hasText: text });
const wish = (more: Partial<Wish> = {}): Change => put('wish', { id: 'w', name: 'Headphones', cents: 4000, decideAt: at(TODAY, 8), createdAt: at('2030-11-17', 8), ...more });
const withSettings = (more: Partial<Settings>, ...changes: Change[]) => [
  ...sample().map((change): Change => (change.kind === 'settings' && change.value ? put('settings', { ...change.value, ...more }) : change)),
  ...changes,
];
const line = (id: string, date: string, cents: number, name: string, more: object = {}): Change =>
  put('transaction', { id, accountId: 'chq', date, cents, kind: 'expense', name, merchant: name.toLowerCase(), categoryId: 'eating', categoryBy: 'auto', source: 'statement', importId: 'b2', bankKey: id, createdAt: at(TODAY, 7), ...more });

async function toWishes(page: Page, t: typeof en) {
  await hands(page, t).tab('budgets');
  await page.getByRole('radio', { name: t.wishes.wishes, exact: true }).click();
}

test('not now: from the quick add to a wish, then two days later Home asks', async ({ page }) => {
  const t = await openSample(page);
  const mine = hands(page, t);
  const { plus, sheet, button, said, closed, tab, weekly } = mine;
  await expect(weekly).toHaveText('$72');
  await plus();
  await expect(button(t.wishes.notNow)).toHaveCount(0);
  await page.keyboard.type('40');
  // $40.00 of a week that started at $237.
  await expect(sheet()).toContainText('17% of this week');
  await button(t.wishes.notNow).click();
  await expect(sheet().getByLabel(t.wishes.price)).toHaveValue('40.00');
  await expect(button(t.wishes.wait)).toBeDisabled();
  await sheet().getByLabel(t.wishes.name).fill('Headphones');
  await expect(sheet()).toContainText('$72 → $32');
  await button(t.wishes.wait).click();
  await closed();
  await said(t.wishes.saved);
  // It never counts.
  await expect(weekly).toHaveText('$72');
  await expect(card(page, 'Headphones')).toHaveCount(0);
  await toWishes(page, t);
  await expect(page.locator('main .row').filter({ hasText: 'Headphones' })).toContainText('48 hours to go');
  await tab('home');
  await page.clock.fastForward('48:00:00');
  await mine.lockAndOpen();
  await tab('home');
  await expect(card(page, t.nudge.wish('Headphones'))).toBeVisible();
});

test('buying it opens the quick add, filled in', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({}, wish()) });
  const { sheet, button, said, closed, weekly, undo } = hands(page, t);
  const ask = card(page, t.nudge.wish('Headphones'));
  await expect(ask).toContainText('$40, or 17% of this week. Your week would go from $72 to $32.');
  await ask.getByRole('button', { name: t.wishes.buy }).click();
  await expect(sheet().getByRole('status')).toHaveText('$40');
  await expect(sheet().getByLabel(t.quick.note)).toHaveValue('Headphones');
  await expect(sheet()).toContainText(t.wishes.tap);
  await button(t.categories.shopping).click();
  await closed();
  await said('Headphones');
  await expect(weekly).toHaveText('$32');
  await expect(ask).toHaveCount(0);
  await undo();
  await expect(weekly).toHaveText('$72');
  await expect(ask).toBeVisible();
});

test('the bank already has it: pick the line, nothing is added', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({ alertsOff: ['fast'] }, wish(), line('bought', '2030-11-18', -4599, 'Audio Zed', { categoryId: 'shopping' })) });
  const { sheet, closed, said, weekly } = hands(page, t);
  const before = await weekly.textContent();
  await card(page, 'Headphones').getByRole('button', { name: t.wishes.buy }).click();
  await expect(sheet()).toContainText(t.goals.pick);
  await sheet().locator('.row').filter({ hasText: 'Audio Zed' }).click();
  await closed();
  await said(t.wishes.bought('Headphones'));
  await expect(weekly).toHaveText(before!);
  await expect(card(page, 'Headphones')).toHaveCount(0);
});

test('the right purchase may be further down the list', async ({ page }) => {
  const near = [-3930, -4030, -4140, -4599].map((cents, i) => line(`n${i}`, '2030-11-18', cents, `Shop ${'ABCD'[i]}`, { categoryId: 'groceries' }));
  const t = await openSample(page, { records: withSettings({ alertsOff: ['fast'] }, wish(), ...near) });
  const { sheet, button, closed, said } = hands(page, t);
  await toWishes(page, t);
  await page.locator('main .row').filter({ hasText: 'Headphones' }).click();
  await button(t.wishes.buy).click();
  await expect(sheet().locator('.row')).toHaveCount(3);
  await button(t.go.more).click();
  await sheet().locator('.row').filter({ hasText: 'Shop D' }).click();
  await closed();
  await said(t.wishes.bought('Headphones'));
});

test('not anymore: it stays on the shelf, and can come back', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({}, wish(), wish({ id: 'chair', name: 'Desk chair', cents: 14000, decideAt: at('2030-11-20', 17) })) });
  const { said, undo, tab, sheet, button, closed } = hands(page, t);
  await card(page, 'Headphones').getByRole('button', { name: t.wishes.leave }).click();
  await said('$40 left on the shelf');
  await toWishes(page, t);
  await expect(page.locator('main .stat')).toContainText('$40');
  await expect(page.locator('main .stat')).toContainText('1 thing you didn’t need after all');
  await undo();
  await expect(page.locator('main .stat')).toHaveCount(0);
  await expect(page.locator('main .row').first()).toContainText(t.wishes.ready);
  // The other one costs more than the week has: saving for it comes first.
  await page.locator('main .row').filter({ hasText: 'Desk chair' }).click();
  await expect(sheet()).toContainText('Your week only has $72 left.');
  await button(t.wishes.goal).click();
  await expect(sheet().getByLabel(t.goals.name)).toHaveValue('Desk chair');
  await expect(sheet().getByLabel(t.goals.price)).toHaveValue('140.00');
  await sheet().getByLabel(t.goals.each).fill('10');
  await button(t.go.save).click();
  await closed();
  await expect(page.locator('main .row').filter({ hasText: 'Desk chair' })).toHaveCount(0);
  await page.getByRole('radio', { name: t.goals.goals, exact: true }).click();
  await expect(page.locator('.goal').filter({ hasText: 'Desk chair' })).toContainText('$0 of $140');
  await tab('home');
});

test('a wish can be changed, deleted, or asked about later', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({}, wish()) });
  const { said, sheet, button, closed } = hands(page, t);
  await card(page, 'Headphones').getByRole('button', { name: t.nudge.wishLater }).click();
  await expect(card(page, 'Headphones')).toHaveCount(0);
  await toWishes(page, t);
  const row = page.locator('main .row').first();
  await expect(row).toContainText('48 hours to go');
  await row.click();
  await button(t.wishes.edit).click();
  await sheet().getByLabel(t.wishes.name).fill('Earbuds');
  await sheet().getByLabel(t.wishes.price).fill('25');
  await button(t.go.save).click();
  await closed();
  await said(t.wishes.changed);
  await expect(row).toContainText('Earbuds');
  await expect(row).toContainText('$25');
  await row.click();
  await button(t.wishes.remove).click();
  await closed();
  await expect(page.locator('main')).toContainText(t.wishes.empty);
});

test('a price in hours of work, from your hours and pay', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({}, wish({ cents: 8500 })) });
  const { settings, sheet, button, closed, tab, close, row, plus } = hands(page, t);
  await settings(t.worth.title);
  await sheet().getByLabel(t.worth.hours).fill('40');
  await sheet().getByLabel(t.worth.pay).fill('800');
  await expect(sheet()).toContainText('$50 is 2 h 30 min of work');
  await button(t.go.save).click();
  await closed();
  await expect(row(t.worth.title)).toContainText('At $20.00 an hour');
  await tab('home');
  await expect(card(page, 'Headphones')).toContainText('4 h 15 min of work');
  await tab('activity');
  await row('Boutique Machin').click();
  await expect(sheet().locator('.tx-head')).toContainText('of work');
  await close();
  // Groceries aren't a choice.
  await row('Épicerie Zed').click();
  await expect(sheet().locator('.tx-head')).not.toContainText('of work');
  await close();
  await settings(t.worth.title);
  await sheet().getByRole('switch').click();
  await button(t.go.save).click();
  await closed();
  await expect(row(t.worth.title)).toContainText(t.worth.off);
  await plus();
  await page.keyboard.type('85');
  await expect(sheet().locator('.hint')).not.toContainText('of work');
});

test('charged twice: see them, and teach it that both are yours', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({}, line('one', '2030-11-17', -2410, 'Resto Pouet'), line('two', '2030-11-17', -2410, 'Resto Pouet')) });
  const { sheet, close, said, settings, row, closed, tab } = hands(page, t);
  const ask = card(page, t.nudge.twice);
  await expect(ask).toContainText('Two of $24.10 at Resto Pouet on Nov 17.');
  await ask.getByRole('button', { name: t.nudge.twiceShow }).click();
  await expect(sheet().locator('.row')).toHaveCount(2);
  await close();
  await ask.getByRole('button', { name: 'Both mine' }).click();
  await said('Resto Pouet');
  await expect(ask).toHaveCount(0);
  await settings(t.alerts.title);
  await expect(sheet().getByRole('switch', { checked: true })).toHaveCount(5);
  await sheet().getByRole('switch', { name: t.alerts.kinds.fee[0] }).click();
  await expect(sheet().getByRole('switch', { checked: true })).toHaveCount(4);
  await close();
  await closed();
  await expect(row(t.alerts.title)).toContainText('4 of 5 on');
  await tab('home');
});

test('a bill that went up, then a fee: one at a time', async ({ page }) => {
  const t = await openSample(page, {
    records: withSettings(
      {},
      line('fee', '2030-11-15', -1095, 'Frais', { merchant: 'fee', categoryId: 'fees' }),
      put('recurring', { id: 'gym', status: 'confirmed', name: 'Gym Zed', merchant: 'gym zed', accountId: 'chq', categoryId: 'health', cadence: 'monthly', anchor: '2030-09-06', day: 6, cents: 3899, min: 3899, max: 3899, from: 'found', createdAt: at('2030-09-02') }),
    ).map((change): Change => (change.kind === 'transaction' && change.value?.merchant === 'gym zed' && change.value.date < '2030-11-01' ? put('transaction', { ...change.value, cents: -3899 }) : change)),
  });
  const { bills } = hands(page, t);
  const up = card(page, t.nudge.raised('Gym Zed'));
  const fee = card(page, 'Your bank took a fee of $10.95');
  await expect(up).toContainText('$45.99 instead of $38.99. That’s $84 more a year.');
  await expect(fee).toHaveCount(0);
  await up.getByRole('button', { name: t.nudge.raisedOnce }).click();
  await expect(up).toHaveCount(0);
  await expect(fee).toBeVisible();
  await fee.getByRole('button', { name: t.nudge.minimumOk }).click();
  await expect(page.locator('.nudge').filter({ hasText: 'fee' })).toHaveCount(0);
  await bills('list');
  await expect(page.locator('main')).toContainText('$38.99');
});

test('days without spending: start, see the week, say it yourself', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button, closed, tab, row, said } = hands(page, t);
  await settings(t.free.title);
  await expect(sheet().locator('.chip.on')).toHaveCount(4);
  await button(t.free.start).click();
  await closed();
  await said(t.free.started);
  await expect(row(t.free.title)).toContainText(t.categories.eating);
  await tab('home');
  const tile = page.locator('.free');
  await expect(tile).toContainText(t.free.title);
  await expect(tile.locator('.day')).toHaveCount(7);
  await tile.click();
  await expect(sheet().locator('.day.ahead')).toHaveCount(2);
  await button(t.free.stop).click();
  await closed();
  await expect(tile).toHaveCount(0);
});

test('a day the bank hasn\'t told about can be answered', async ({ page }) => {
  // The bank's lines end on the 16th.
  const records = withSettings({ noSpend: { categories: ['eating', 'fun', 'shopping', 'alcohol'] } }).map((change): Change => (change.kind === 'import' && change.value?.id.endsWith('2') ? put('import', { ...change.value, to: '2030-11-16' }) : change));
  const t = await openSample(page, { records: records.filter(({ kind, value }) => !(kind === 'transaction' && (value as { date: string }).date > '2030-11-16')) });
  const { sheet, close } = hands(page, t);
  await page.locator('.free').click();
  const open = sheet().locator('.day.open');
  await expect(open).toHaveCount(3);
  await sheet().locator('.row').filter({ hasText: 'Monday' }).getByRole('button', { name: t.free.nothing }).click();
  await expect(open).toHaveCount(2);
  await close();
  await expect(page.locator('.free .day.quiet')).not.toHaveCount(0);
});

test('the last category stays: without any there is nothing to follow', async ({ page }) => {
  const t = await openSample(page, { records: withSettings({ noSpend: { categories: ['eating', 'fun'] } }) });
  const { sheet, button } = hands(page, t);
  await page.locator('.free').click();
  await button(t.categories.fun).click();
  await expect(sheet().locator('.chip.on')).toHaveCount(1);
  await button(t.categories.eating).click();
  await expect(sheet().locator('.chip.on')).toHaveCount(1);
});

test('a wish with cents, in French', async ({ page }) => {
  const t = await openSample(page, { lang: 'fr', records: withSettings({}, wish({ name: 'Casque', cents: 4050 })) });
  const { sheet, button, closed, weekly } = hands(page, t as never);
  await card(page, 'Casque').getByRole('button', { name: t.wishes.buy }).click();
  await expect(sheet().getByRole('status')).toHaveText(/^40,50\s?\$$/);
  await button(t.categories.shopping).click();
  await closed();
  await expect(weekly).toHaveText(/^32\s\$$/);
});

for (const lang of ['fr'] as const) {
  test(`all of it in French`, async ({ page }) => {
    const t = await openSample(page, { lang, records: withSettings({ noSpend: { categories: ['eating'] } }, wish({ name: 'Écouteurs' })) });
    const { settings, tab, sheet, close } = hands(page, t as never);
    await expect(page.locator('.nudge').filter({ hasText: 'Écouteurs' })).toContainText(/40\s\$, ou 17\s% de ta semaine\. Ta semaine passerait de 72\s\$ à 32\s\$\./);
    await expect(page.locator('.free')).toContainText('Jours sans dépense');
    await settings(t.alerts.title);
    await expect(sheet()).toContainText('Une à la fois');
    await close();
    await tab('budgets');
    await page.getByRole('radio', { name: 'Envies', exact: true }).click();
    await expect(page.locator('main')).toContainText('À toi de décider');
  });
}
