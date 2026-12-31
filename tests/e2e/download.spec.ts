import type { Page } from '@playwright/test';
import { addDays } from '../../src/core/dates';
import { type Change, put } from '../../src/data/model';
import { expect, hands, openEmpty, openSample, pick, test } from './app';
import { sample, TODAY } from './sample';

/** What a bank's website lets you download, any day. Every name, number and amount is made up. */

const file = (name: string, text: string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
const TABLE = 'Date,Description,Withdrawals,Deposits\n2030-11-19,EPICERIE NORD,81.40,\n2030-11-19,INTERAC BIDULE,,20.00\n2030-11-18,CASSE-CROUTE ROND,7.00,\n';
const row = (type: string, day: string, amount: string, name: string) => `<STMTTRN><TRNTYPE>${type}<DTPOSTED>${day}<TRNAMT>${amount}<FITID>${day}${name}<NAME>${name}</STMTTRN>`;
const money = (last4: string, rows: string, balance: string, day: string) => `OFXHEADER:100\nDATA:OFXSGML\n\n<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Scotiabank</FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>000200001<ACCTID>${last4}<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20301119<DTEND>${day}${rows}</BANKTRANLIST><LEDGERBAL><BALAMT>${balance}<DTASOF>${day}</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

const fresh = (page: Page) => page.locator('.fresh-line');

test('a table without a name on it: you say the account once, and nothing comes twice', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button, closed, said, tab, close } = hands(page, t);
  const add = (name: string, text: string) => pick(page, () => settings(t.settings.addStatement), file(name, text));
  await add('export.csv', TABLE);
  await expect(sheet()).toContainText(t.import.which);
  await expect(sheet()).toContainText('export.csv');
  await expect(button(t.import.answer)).toBeDisabled();
  await button('Scotia chequing').click();
  await expect(sheet()).toContainText('Scotia chequing, Nov 18 to Nov 19');
  await expect(sheet()).toContainText('2 new');
  await expect(sheet()).toContainText('1 you had typed in');
  await expect(sheet().locator('.rows .row')).toHaveCount(2);
  await expect(sheet().locator('.rows .row').first()).toContainText('Groceries');
  await expect(sheet()).toContainText(t.import.later);
  await button('Add 2 transactions').click();
  await closed();
  await said('2 transactions added');
  await tab('activity');
  await page.getByRole('searchbox').fill('hot-dog');
  await expect(page.locator('main .row')).toHaveCount(1);

  // Next time it knows, and the days they share are skipped.
  await add('export (1).csv', TABLE.replace('Deposits\n', 'Deposits\n2030-11-19,BOUTIQUE SUD,33.10,\n'));
  await expect(sheet()).toContainText('1 new');
  await expect(sheet()).toContainText('3 already here');
  await expect(sheet()).not.toContainText(t.import.which);
  await close();

  await settings(t.settings.history);
  await expect(sheet().locator('.row').filter({ hasText: `${t.import.download} · 3 transactions` })).toBeVisible();
});

test('Scotia\u2019s own tables, both at once: nothing is asked', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button, closed, tab } = hands(page, t);
  const table = (head: string, ...rows: string[][]) => `\uFEFF${head}\r\n${rows.map((cells) => cells.map((cell) => `"${cell}"`).join(',')).join('\r\n')}`;
  const chq = table(
    'Filtre,Date,Description,Sous-description,Type d\u2019op\u00e9ration,Montant,Solde',
    ['P\u00e9riode de relev\u00e9 en cours', '2030-11-18', 'correction', 'Opos Librairie Sud       Magog ', 'Cr\u00e9dit', '13.70', '3540.10'],
    ['', '2030-11-18', 'achat pdv', 'Opos Librairie Sud       Magog ', 'D\u00e9bit', '-33.10', '3526.40'],
  );
  const card = table(
    'Filtre,Date,Description,Sous-description,\u00c9tat,Type d\u2019op\u00e9ration,Montant,Num\u00e9ro de carte associ\u00e9e',
    ['P\u00e9riode de relev\u00e9 en cours', '2030-11-18', 'fleurs ouest', 'Magog Qc (Samsung Pay)', 'Inscrites', 'D\u00e9bit', '21.15', '************2222'],
  );
  const name = (what: string, last4: string) => `${what}_${last4}_11${TODAY.slice(8)}30.csv`;
  await pick(page, () => settings(t.settings.addStatement), [file(name('forfait_Zed', '1111'), chq), file(name('carte_Zed', '2222'), card)]);
  await expect(sheet()).toContainText('Scotia chequing, Nov 18 to Nov 19');
  await expect(sheet()).toContainText('Balance $3,540.10 on Nov 19');
  await expect(sheet()).toContainText('Scotia credit card, Nov 18 to Nov 19');
  await expect(sheet()).not.toContainText(t.import.which);
  await expect(sheet()).not.toContainText('Achat');
  await button('Add 3 transactions').click();
  await closed();
  await tab('activity');
  await page.getByRole('searchbox').fill('librairie');
  await expect(page.locator('main .row')).toHaveCount(2);
  await expect(page.locator('main .row').first()).toContainText('Librairie Sud');
});

test('it can go to another account after all, and warns when nothing matches', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button } = hands(page, t);
  await pick(page, () => settings(t.settings.addStatement), file('x.csv', 'Date,Description,Debit,Credit\n2030-11-12,BOUTIQUE SUD,33.10,\n2030-11-08,CINEMA EST,14.05,\n2030-11-06,FLEURS OUEST,21.15,\n'));
  await button('Scotia chequing').click();
  await expect(sheet()).toContainText(t.import.stranger);
  await button(t.import.move).click();
  await button('BMO chequing').click();
  await expect(sheet()).toContainText('BMO chequing, Nov 6 to Nov 12');
  await expect(sheet()).not.toContainText(t.import.stranger);
  await button('Add 3 transactions').click();
  await hands(page, t).closed();
});

test('one column of amounts: it asks which way, once', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button, closed, tab } = hands(page, t);
  const add = (text: string) => pick(page, () => settings(t.settings.addStatement), file('one.csv', `Date,Description,Amount\n${text}`));
  await add('2030-11-19,RESTO SUD,24.10\n2030-11-19,PAIEMENT RECU,-50.00\n');
  await button('Scotia credit card').click();
  await expect(sheet()).toContainText('Resto Sud, $24.10, Nov 19. Did you pay this, or receive it?');
  await button(t.import.paid).click();
  await expect(sheet().locator('.row').filter({ hasText: 'Resto Sud' })).toContainText('$24.10');
  await expect(sheet().locator('.row').filter({ hasText: 'Resto Sud' })).not.toContainText('+');
  // A wrong tap can be turned back.
  await button(t.import.swap).click();
  await expect(sheet().locator('.row').filter({ hasText: 'Resto Sud' })).toContainText('+$24.10');
  await button(t.import.swap).click();
  await button('Add 2 transactions').click();
  await closed();
  await tab('activity');
  await page.getByRole('searchbox').fill('resto sud');
  await expect(page.locator('main .row')).toHaveCount(1);
  await expect(page.locator('main .row')).toContainText('$24.10');
  await expect(page.locator('main .row')).not.toContainText('+');

  await add('2030-11-19,RESTO SUD,24.10\n2030-11-19,PAIEMENT RECU,-50.00\n2030-11-19,CAFE NORD,3.15\n');
  await expect(sheet()).toContainText('1 new');
  await expect(sheet().locator('.rows .row')).not.toContainText('+');
});

test('on Friday the file comes first, and its balance does the weekly check', async ({ page }) => {
  // One account with one old file, and cash.
  const records = sample().filter(({ kind, id }) => !(kind === 'account' && (id === 'bmo' || id === 'card')) && !(kind === 'import' && id.startsWith('c')) && !(kind === 'transaction' && !['t'].includes(id[0]!)));
  const mine = records.filter((change) => !(change.kind === 'transaction' && change.value?.accountId !== 'chq') && !(change.kind === 'recurring' && change.id === 'pay-card'));
  const older = mine.map((change): Change => (change.kind === 'import' && change.value?.id === 'b2' ? put('import', { ...change.value, to: '2030-11-15' }) : change));
  const friday = addDays(TODAY, 3);
  const t = await openSample(page, { today: friday, records: older });
  const { sheet, button, closed } = hands(page, t);
  const card = page.locator('main .nudge').filter({ hasText: t.nudge.fetch });
  await expect(card).toContainText('The last line is 7 days old.');
  await expect(page.locator('main')).not.toContainText(t.nudge.check);
  await expect(fresh(page)).toHaveText('Bank up to Nov 15');
  await expect(fresh(page)).toHaveClass(/old/);

  await card.getByRole('button', { name: t.nudge.fetchHow, exact: true }).click();
  await expect(sheet()).toContainText(t.fetch.safe);
  await expect(sheet().locator('.row')).toContainText('up to Nov 15');
  await sheet().getByRole('button', { name: t.go.close }).click();
  await closed();

  const rows = row('DEBIT', '20301119', '-81.40', 'EPICERIE NORD') + row('DEBIT', '20301122', '-118.75', 'PRET ZED');
  await pick(page, () => card.getByRole('button', { name: t.nudge.fetchButton }).click(), file('week.qfx', money('0001111', rows, '3100.00', '20301122')));
  await expect(sheet()).toContainText('Scotia chequing, Nov 19 to Nov 22');
  await expect(sheet()).toContainText('Balance $3,100.00 on Nov 22');
  await button('Add 2 transactions').click();
  await closed();
  await expect(fresh(page)).toHaveText('Bank up to Nov 22');
  await expect(fresh(page)).not.toHaveClass(/old/);
  await expect(card).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(t.nudge.check);
});

test('put off, the balances are asked for instead', async ({ page }) => {
  const t = await openSample(page, { today: addDays(TODAY, 10) });
  const card = page.locator('main .nudge').filter({ hasText: t.nudge.fetch });
  await card.getByRole('button', { name: t.nudge.later }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('main .nudge').first()).toContainText(t.nudge.check);
});

test('files it can\u2019t use say why', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button } = hands(page, t);
  await pick(page, () => settings(t.settings.addStatement), [
    file('letter.txt', 'Hello, this is an invented letter.\nIt says nothing about money.\n'),
    file('days.csv', 'Date,Description,Debit,Credit\n03/04/2030,A,1.00,\n04/05/2030,B,1.00,\n'),
    file('empty.csv', 'Date,Description,Debit,Credit\n'),
    file('good.csv', TABLE),
  ]);
  const about = (name: string) => sheet().locator('.nudge').filter({ hasText: name });
  await expect(about('letter.txt')).toContainText(t.import.problems.file);
  await expect(about('days.csv')).toContainText(t.import.problems.days);
  await expect(about('empty.csv')).toContainText(t.import.problems.empty);
  await button('Scotia chequing').click();
  await expect(button('Add 2 transactions')).toBeEnabled();
});

test('before there is any account, it says what to do', async ({ page }) => {
  const t = await openEmpty(page);
  const { settings, sheet, button } = hands(page, t);
  await pick(page, () => settings(t.settings.addStatement), file('x.csv', TABLE));
  await expect(sheet()).toContainText(t.import.nowhere);
  await button(t.go.done).click();
  // A file that says whose it is and what's in the account can start one.
  await pick(page, () => settings(t.settings.addStatement), file('x.ofx', money('0004444', row('DEBIT', '20301119', '-81.40', 'EPICERIE NORD'), '918.60', '20301119')));
  await expect(sheet()).toContainText(t.import.newAccount);
  await button('Add 1 transaction').click();
  await settings();
  await expect(page.locator('main .row').filter({ hasText: 'Scotia chequing' })).toContainText('$918.60');
});

test('in French', async ({ page }) => {
  const t = await openSample(page, { lang: 'fr' });
  const { settings, sheet, button, closed } = hands(page, t);
  await expect(fresh(page)).toContainText('Banque jusqu’au');
  await pick(page, () => settings(t.settings.addStatement), file('releve.csv', 'Date;Description;Retraits;Dépôts\n2030-11-19;ÉPICERIE NORD;81,40;\n'));
  await expect(sheet()).toContainText(t.import.which);
  await sheet().locator('.chip').first().click();
  await expect(sheet()).toContainText('1 nouvelle');
  await expect(sheet().locator('.rows .row')).toContainText('81,40\u00a0$');
  await button(t.import.add(1)).click();
  await closed();
});
