import { PDFDocument, StandardFonts } from 'pdf-lib';
import { type Row, scotiaChequing, scotiaVisa } from '../fixtures/statements';
import { background, expect, hands, openEmpty, openSample, pick, test, typePin } from './app';

const file = async (name: string, bytes: Promise<Uint8Array>) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(await bytes) });

const ROWS: Row[] = [
  { date: [3, 10], type: 'Achat', text: 'Epicerie Nord Magog QCCA', cents: -8450 },
  { date: [11, 10], type: 'Achat', text: 'Resto Sud Magog QCCA', cents: -2310 },
  { date: [11, 10], type: 'Achat', text: 'Resto Sud Magog QCCA', cents: -2310 },
];
const october = (rows = ROWS) => scotiaChequing({ lang: 'fr', year: 2030, from: [1, 10, 2030], to: [31, 10, 2030], number: '000000001111', opening: 200000, rows });

test('a statement is checked first, then added, and never twice', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button, closed, said, tab } = hands(page, t);
  const add = () => settings(t.settings.addStatement);
  const statement = await file('october.pdf', october());

  await pick(page, add, statement);
  await expect(sheet()).toContainText('Scotia chequing');
  await expect(sheet()).toContainText('Oct 1 to Oct 31, 2030');
  await expect(sheet()).toContainText(t.import.matches);
  await expect(sheet()).toContainText('3 new');
  await expect(sheet()).not.toContainText(t.import.newAccount);
  await sheet().locator('.expand').click();
  await expect(sheet().locator('.lines li')).toHaveCount(3);
  await expect(sheet().locator('.lines li').first()).toContainText('Epicerie Nord');
  await expect(sheet().locator('.lines li').first()).toContainText(t.categories.groceries);
  await button('Add 3 transactions').click();
  await closed();
  await said('3 transactions added');

  // The two identical meals are two meals.
  await tab('activity');
  await page.getByRole('searchbox').fill('resto sud');
  await expect(page.locator('main .row')).toHaveCount(2);

  // The same file again.
  await pick(page, add, statement);
  await expect(sheet()).toContainText(t.import.already('today'));
  await expect(sheet()).toContainText(t.import.nothing);
  await button(t.go.done).click();
  await closed();

  // A longer one with the same lines in it.
  await pick(page, add, await file('again.pdf', october([...ROWS, { date: [25, 10], type: 'Achat', text: 'Librairie Est Magog QCCA', cents: -1999 }])));
  await expect(sheet()).toContainText('1 new · 3 already here');
  await button('Add 1 transaction').click();
  await closed();
  await tab('activity');
  await page.getByRole('searchbox').fill('resto sud');
  await expect(page.locator('main .row')).toHaveCount(2);
});

test('a statement can be taken out again', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button, closed, said, tab, undo } = hands(page, t);
  await pick(page, () => settings(t.settings.addStatement), await file('october.pdf', october()));
  await button('Add 3 transactions').click();
  await closed();
  await settings(t.settings.history);
  // Added just now, for the same month as the sample's own two.
  await sheet().locator('.row').filter({ hasText: '3 transactions' }).getByRole('button', { name: t.go.remove }).click();
  await said(t.import.undone);
  await sheet().getByRole('button', { name: t.go.close }).click();
  await closed();
  await tab('activity');
  await page.getByRole('searchbox').fill('resto sud');
  await expect(page.locator('main .row')).toHaveCount(0);
  await undo();
  await expect(page.locator('main .row')).toHaveCount(2);
});

test('the first statements set up the accounts and the card payment', async ({ page }) => {
  const t = await openEmpty(page);
  const { settings, sheet, button, closed, bills, row } = hands(page, t);
  const card = scotiaVisa({
    lang: 'fr', from: [5, 10, 2030], to: [4, 11, 2030], last4: '2222', opening: 94000, due: [26, 11, 2030], minimum: 5120, limit: 400000, rate: '19,99',
    rows: [
      { date: [9, 10], text: 'CAFE OUEST MAGOG QC', cents: 1240 },
      { date: [20, 10], text: 'JEUX CENTRE MAGOG QC', cents: 4599 },
    ],
  });
  await pick(page, () => settings(t.settings.addStatement), [await file('visa.pdf', card), await file('october.pdf', october())]);
  await expect(sheet().locator('.statement')).toHaveCount(2);
  await expect(sheet().locator('.statement').filter({ hasText: t.import.newAccount })).toHaveCount(2);
  await expect(page.getByRole('switch', { name: t.import.planCard })).toBeChecked();
  await expect(sheet()).toContainText('$51.20 every month, next Nov 26');
  await button('Add 5 transactions').click();
  await closed();
  await settings();
  // 2000 minus 84.50 and two meals.
  await expect(row('Scotia chequing')).toContainText('$1,869.30');
  await expect(row('Scotia credit card')).toContainText('$998.39');
  await bills('list');
  await expect(row('Payment for Scotia credit card')).toContainText('$51.20');
  await expect(row('Payment for Scotia credit card')).toContainText('Next on Nov 26');
});

test('a purchase you typed is recognized on the statement, even with a rounded price', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, closed, said, tab, row } = hands(page, t);
  const rows: Row[] = [{ date: [18, 11], type: 'Achat', text: 'Casse-croute Rond Magog QCCA', cents: -689 }];
  const november = scotiaChequing({ lang: 'fr', year: 2030, from: [1, 11, 2030], to: [18, 11, 2030], number: '000000001111', opening: 350000, rows });
  await pick(page, () => settings(t.settings.addStatement), await file('november.pdf', november));
  await expect(sheet()).toContainText('1 you had typed in');
  await sheet().getByText(t.import.lines).click();
  await expect(sheet().locator('.lines li')).toContainText('you typed $7.00');
  await sheet().locator('.stick button').click();
  await closed();
  await said(t.tx.saved);
  await tab('activity');
  await page.getByRole('searchbox').fill('hot-dog');
  await expect(page.locator('main .row')).toHaveCount(1);
  await row('$6.89').click();
  await expect(sheet()).toContainText('Casse-croute Rond');
});

test('a file it can’t read says why, the good ones still work', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet, button } = hands(page, t);
  const letter = async () => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText('An invented letter about nothing at all, long enough to hold some words.', { x: 50, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
    return new Uint8Array(await doc.save());
  };
  const picture = async () => {
    const doc = await PDFDocument.create();
    doc.addPage().drawRectangle({ x: 50, y: 50, width: 200, height: 200 });
    return new Uint8Array(await doc.save());
  };
  await pick(page, () => settings(t.settings.addStatement), [
    { name: 'photo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') },
    await file('letter.pdf', letter()),
    await file('scan.pdf', picture()),
    await file('october.pdf', october()),
  ]);
  const about = (name: string) => sheet().locator('.nudge').filter({ hasText: name });
  await expect(about('photo.pdf')).toContainText(t.import.problems['not-a-pdf']);
  await expect(about('letter.pdf')).toContainText(t.import.problems.unknown);
  await expect(about('scan.pdf')).toContainText(t.import.problems.scanned);
  await expect(button('Add 3 transactions')).toBeVisible();
});

test('looking for the file doesn’t lock the app', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet } = hands(page, t);
  await settings();
  await page.getByRole('radio', { name: t.settings.lock0 }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('main .row').filter({ hasText: t.settings.addStatement }).click();
  const files = await chooser;
  await background(page, true);
  await page.clock.fastForward('02:00');
  await background(page, false);
  await files.setFiles(await file('october.pdf', october()));
  await expect(sheet()).toContainText('3 new');
});

test('if it did lock, the file is waiting behind the PIN', async ({ page }) => {
  const t = await openSample(page);
  const { settings, sheet } = hands(page, t);
  const chooser = page.waitForEvent('filechooser');
  await settings(t.settings.addStatement);
  const files = await chooser;
  await background(page, true);
  await page.clock.fastForward('06:00');
  await background(page, false);
  await files.setFiles(await file('october.pdf', october()));
  await typePin(page);
  await expect(sheet()).toContainText('3 new');
});
