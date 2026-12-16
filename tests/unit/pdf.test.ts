import { describe, expect, test } from 'vitest';
import type { ParsedStatement } from '../../src/sources/types';
import { PdfProblem, readPdf } from '../../src/sources/pdf';
import { bmoCard, bmoChequing, type Card, type Ledger, letter, type Row, scan, scotiaChequing, scotiaVisa } from '../fixtures/statements';

const ledgerRows: Row[] = [
  { date: [2, 12], type: 'Achat point de vente', text: 'Xpos Winners 204 Magog QCCA', cents: -8425 },
  { date: [2, 12], type: 'Paiement div.', text: 'ebay Commerce CA', cents: 3150 },
  { date: [5, 12], type: 'Pment Crt Cr./LDC', cents: -5500 },
  { date: [9, 12], type: 'Retrait', text: '12345678 Virement Interac Grat.', cents: -120000 },
  { date: [30, 12], type: 'Depot', text: '87654321 Virement Interac Grat.', cents: 175000 },
  { date: [2, 1], type: 'Achat point de vente', text: 'Opos Spotify P0AA00000 Stockholm SE', cents: -1264 },
];
const ledger: Ledger = { lang: 'fr', year: 2030, from: [1, 12, 2030], to: [3, 1, 2031], number: '10001 00022 33', opening: 354321, rows: ledgerRows };

const cardRows: Row[] = [
  { date: [13, 11], posted: [14, 11], text: 'BIDULE.COM 1234567890', more: 'WA', cents: 3325 },
  { date: [22, 11], posted: [23, 11], text: 'CAFE TEST MAGOG MAGOG', more: 'QC', cents: 450 },
  { date: [3, 12], posted: [3, 12], text: 'SCOTIABANK TRANSIT 10001 MAGOG', more: 'PQ', cents: -6000 },
  { date: [11, 12], posted: [11, 12], text: 'INTERETS SUR ACHATS', cents: 1875 },
  { date: [11, 12], posted: [12, 12], text: 'GARAGE TEST MAGOG', more: 'QC', cents: 123456 },
];
const card: Card = { lang: 'fr', from: [11, 11, 2030], to: [14, 12, 2030], last4: '1234', opening: 84000, rows: cardRows, due: [8, 1, 2031], minimum: 4175, limit: 500000, rate: '19,99' };

const one = async (bytes: Promise<Uint8Array>): Promise<ParsedStatement> => {
  const found = await readPdf(await bytes);
  expect(found).toHaveLength(1);
  return found[0]!;
};
const cents = (statement: ParsedStatement) => statement.lines.map((line) => line.cents);

describe('Scotia chequing', () => {
  test('reads every French row with its date, words and sign', async () => {
    const s = await one(scotiaChequing(ledger));
    expect(s).toMatchObject({ bank: 'scotia', type: 'chequing', last4: '2233', from: '2030-12-01', to: '2031-01-03', opening: 354321, offBy: 0 });
    expect(cents(s)).toEqual(ledgerRows.map((r) => r.cents));
    expect(s.closing).toBe(354321 + cents(s).reduce((a, b) => a + b, 0));
    expect(s.lines[0]).toEqual({ date: '2030-12-02', type: 'Achat point de vente', text: 'Xpos Winners 204 Magog QCCA', cents: -8425 });
    expect(s.lines[2]).toMatchObject({ type: 'Pment Crt Cr./LDC', text: '' });
  });

  test('a statement across New Year gives each line the right year', async () => {
    const s = await one(scotiaChequing(ledger));
    expect(s.lines.map((line) => line.date)).toEqual(['2030-12-02', '2030-12-02', '2030-12-05', '2030-12-09', '2030-12-30', '2031-01-02']);
  });

  test('reads the English layout too', async () => {
    const s = await one(scotiaChequing({ ...ledger, lang: 'en' }));
    expect(s).toMatchObject({ bank: 'scotia', type: 'chequing', from: '2030-12-01', to: '2031-01-03', opening: 354321, offBy: 0 });
    expect(cents(s)).toEqual(ledgerRows.map((r) => r.cents));
  });

  test('rows keep their words when the table runs over several pages', async () => {
    const rows = Array.from({ length: 70 }, (_, i): Row => ({
      date: [1 + Math.floor(i / 3), 11],
      type: 'Achat point de vente',
      text: `Opos Boutique ${i} Magog QCCA`,
      cents: i % 5 ? -(100 + i) : 100 + i,
    }));
    const s = await one(scotiaChequing({ ...ledger, from: [1, 11, 2030], to: [30, 11, 2030], rows }));
    expect(s.offBy).toBe(0);
    expect(s.lines.map((line) => line.text)).toEqual(rows.map((row) => row.text));
  });

  test('says by how much a statement does not add up', async () => {
    const s = await one(scotiaChequing({ ...ledger, printedClosing: 354321 + cents(await one(scotiaChequing(ledger))).reduce((a, b) => a + b, 0) + 500 }));
    expect(s.offBy).toBe(500);
  });

  test('a month with no activity is still a valid statement', async () => {
    const s = await one(scotiaChequing({ ...ledger, rows: [] }));
    expect(s).toMatchObject({ lines: [], offBy: 0, closing: 354321 });
  });
});

describe('Scotia Visa', () => {
  test('debts are negative, payments positive, and the summary box is read', async () => {
    const s = await one(scotiaVisa(card));
    expect(s).toMatchObject({
      bank: 'scotia', type: 'card', last4: '1234', from: '2030-11-11', to: '2030-12-14',
      opening: -84000, offBy: 0, minPayment: 4175, dueDate: '2031-01-08', apr: 19.99, creditLimit: 500000,
    });
    expect(cents(s)).toEqual(cardRows.map((r) => -r.cents));
    expect(s.closing).toBe(-(84000 + cardRows.reduce((a, r) => a + r.cents, 0)));
    expect(s.lines[0]).toEqual({ date: '2030-11-13', posted: '2030-11-14', type: '', text: 'BIDULE.COM 1234567890 WA', cents: -3325 });
  });

  test('rows continue on the next page', async () => {
    const rows = Array.from({ length: 20 }, (_, i): Row => ({ date: [11 + i, 11], text: `BOUTIQUE ${i} MAGOG`, more: 'QC', cents: 1000 + i }));
    const s = await one(scotiaVisa({ ...card, rows }));
    expect(s.offBy).toBe(0);
    expect(s.lines).toHaveLength(20);
    expect(s.lines[19]!.text).toBe('BOUTIQUE 19 MAGOG QC');
  });

  test('reads the English layout, with the minus sign after the amount', async () => {
    const s = await one(scotiaVisa({ ...card, lang: 'en', rate: '20.99' }));
    expect(s).toMatchObject({ bank: 'scotia', type: 'card', last4: '1234', from: '2030-11-11', to: '2030-12-14', offBy: 0, minPayment: 4175, dueDate: '2031-01-08', apr: 20.99, creditLimit: 500000 });
    expect(cents(s)).toEqual(cardRows.map((r) => -r.cents));
  });
});

describe('BMO', () => {
  const rows: Row[] = [
    { date: [3, 1], text: 'Debit Card Purchase, CAFE TEST', cents: -650 },
    { date: [4, 1], text: 'INTERAC e-Transfer Received', cents: 25000 },
    { date: [29, 1], text: 'Pre-Authorized Payment, HYDRO BIDULE', cents: -8801 },
  ];
  const bmo: Ledger = { lang: 'en', year: 2031, from: [1, 1, 2031], to: [31, 1, 2031], number: '1234 5678-901', opening: 100000, rows };

  test('chequing in English', async () => {
    const s = await one(bmoChequing(bmo));
    expect(s).toMatchObject({ bank: 'bmo', type: 'chequing', last4: '8901', to: '2031-01-31', opening: 100000, closing: 115549, offBy: 0 });
    expect(s.lines).toEqual([
      { date: '2031-01-03', type: 'Debit Card Purchase', text: 'CAFE TEST', cents: -650 },
      { date: '2031-01-04', type: 'INTERAC e-Transfer Received', text: '', cents: 25000 },
      { date: '2031-01-29', type: 'Pre-Authorized Payment', text: 'HYDRO BIDULE', cents: -8801 },
    ]);
  });

  test('chequing in French', async () => {
    const s = await one(bmoChequing({ ...bmo, lang: 'fr' }));
    expect(s).toMatchObject({ bank: 'bmo', type: 'chequing', to: '2031-01-31', opening: 100000, closing: 115549, offBy: 0 });
  });

  test('Mastercard', async () => {
    const s = await one(bmoCard({ ...card, lang: 'en', rate: '20.99' }));
    expect(s).toMatchObject({ bank: 'bmo', type: 'card', last4: '1234', from: '2030-11-11', to: '2030-12-14', opening: -84000, offBy: 0, minPayment: 4175, dueDate: '2031-01-08', apr: 20.99, creditLimit: 500000 });
    expect(cents(s)).toEqual(cardRows.map((r) => -r.cents));
  });
});

test('the page layout says which bank it is, even when its name is only in the logo', async () => {
  const nameless = { unnamed: true, rows: [{ date: [17, 11], posted: [18, 11], text: 'BOUTIQUE TEST MAGOG', cents: 1000 } satisfies Row] };
  expect(await one(scotiaVisa({ ...card, ...nameless }))).toMatchObject({ bank: 'scotia' });
  expect(await one(bmoCard({ ...card, ...nameless, lang: 'en' }))).toMatchObject({ bank: 'bmo' });
  expect(await one(scotiaChequing({ ...ledger, ...nameless }))).toMatchObject({ bank: 'scotia' });
  expect(await one(bmoChequing({ ...ledger, ...nameless, lang: 'en' }))).toMatchObject({ bank: 'bmo' });
});

// In French, "au 10 nov 30" can sit right before "840,00": that is no 30 840,00.
describe.each([-2500, 0, 500, 8400, 84000, 99999, 100000, 1234567, 12345678])('a balance of %i cents', (opening) => {
  test.each(['fr', 'en'] as const)('is read right on every kind of statement (%s)', async (lang) => {
    const owed = cardRows.reduce((sum, row) => sum + row.cents, opening);
    const left = ledgerRows.reduce((sum, row) => sum + row.cents, opening);
    const bought = { ...card, lang, opening, minimum: 12345, limit: 95000 };
    const onCard = { opening: 0 - opening, closing: 0 - owed, offBy: 0, minPayment: 12345, creditLimit: 95000 };
    expect(await one(scotiaVisa(bought))).toMatchObject(onCard);
    expect(await one(bmoCard(bought))).toMatchObject(onCard);
    expect(await one(scotiaChequing({ ...ledger, lang, opening }))).toMatchObject({ opening, closing: left, offBy: 0 });
    expect(await one(bmoChequing({ ...ledger, lang, opening }))).toMatchObject({ opening, closing: left, offBy: 0 });
  });
});

// "28 mars" ends so close to the next column that it nearly touches the merchant.
describe.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('a purchase on the 28th of month %i', (month) => {
  test.each(['fr', 'en'] as const)('keeps its date and its words on every kind of statement (%s)', async (lang) => {
    const days = { from: [2, month, 2030], to: [28, month, 2030] } satisfies Partial<Card>;
    const date = `2030-${String(month).padStart(2, '0')}-28`;
    const bought: Row = { date: [28, month], text: 'CAFE TEST MAGOG', more: 'QC', cents: 1500 };
    expect((await one(scotiaVisa({ ...card, ...days, lang, rows: [bought] }))).lines).toEqual([{ date, posted: date, type: '', text: 'CAFE TEST MAGOG QC', cents: -1500 }]);
    expect((await one(bmoCard({ ...card, ...days, lang, rows: [bought] }))).lines).toEqual([{ date, posted: date, type: '', text: 'CAFE TEST MAGOG', cents: -1500 }]);
    const spent: Row = { date: [28, month], type: 'Achat', text: 'Achat, CAFE TEST', cents: -1500 };
    expect((await one(scotiaChequing({ ...ledger, ...days, lang, rows: [spent] }))).lines).toEqual([{ date, type: 'Achat', text: 'Achat, CAFE TEST', cents: -1500 }]);
    expect((await one(bmoChequing({ ...ledger, ...days, lang, rows: [spent] }))).lines).toEqual([{ date, type: 'Achat', text: 'CAFE TEST', cents: -1500 }]);
  });
});

// Without its minus, an overdrawn balance looks like money in the bank, and a purchase seems to make it grow.
describe('an account printed without minus signs', () => {
  const spent: Row[] = [
    { date: [3, 12], type: 'Achat', text: 'Bidule', cents: -10000 },
    { date: [4, 12], type: 'Depot', text: 'Truc', cents: 2000 },
    { date: [5, 12], type: 'Achat', text: 'Machin', cents: -3000 },
  ];
  const paid: Row[] = [...spent, { date: [6, 12], type: 'Depot', text: 'Paie', cents: 50000 }];

  test.each([
    ['goes below zero', 4000, spent, -7000],
    ['goes below zero and comes back', 4000, paid, 43000],
    ['starts at zero and goes below', 0, spent, -11000],
    ['starts below zero and comes back', -4000, paid, 35000],
    ['stays below zero all along', -20000, spent, -31000],
  ])('that %s: the columns say what went in or out, the rows give the balance its sign', async (_, opening, rows, closing) => {
    for (const draw of [scotiaChequing, bmoChequing]) {
      const s = await one(draw({ ...ledger, unsigned: true, opening, rows }));
      expect(cents(s)).toEqual(rows.map((row) => row.cents));
      expect(s).toMatchObject({ opening, closing, offBy: 0 });
    }
  });
});

describe('files that are not statements', () => {
  const reason = async (bytes: Uint8Array) => readPdf(bytes).then(() => 'read', (e: unknown) => (e instanceof PdfProblem ? e.reason : String(e)));

  test('each gets its own reason', async () => {
    expect(await reason(await letter('Bonjour, voici une lettre de Banque Scotia sans aucune transaction.'))).toBe('unknown');
    expect(await reason(await scan())).toBe('scanned');
    expect(await reason(new TextEncoder().encode('not a pdf at all'))).toBe('not-a-pdf');
  });
});

describe('a savings account', () => {
  const month = { year: 2030, from: [1, 10, 2030] as [number, number, number], to: [31, 10, 2030] as [number, number, number], opening: 250000, rows: [{ date: [15, 10] as [number, number], type: 'Dépôt', text: 'Virement', cents: 10000 }] };

  test('is told apart by the name the bank gives it', async () => {
    const [scotia] = await readPdf(await scotiaChequing({ ...month, lang: 'fr', number: '000000001111', plan: 'compte Épargne Étoile' }));
    expect(scotia).toMatchObject({ bank: 'scotia', type: 'savings', closing: 260000, offBy: 0 });
    const [french] = await readPdf(await bmoChequing({ ...month, lang: 'fr', number: '0000 1111-222', plan: "Compte d'épargne Étoile" }));
    expect(french).toMatchObject({ bank: 'bmo', type: 'savings', closing: 260000, offBy: 0 });
    const [english] = await readPdf(await bmoChequing({ ...month, lang: 'en', number: '0000 1111-222', plan: 'Star Savings Account' }));
    expect(english).toMatchObject({ bank: 'bmo', type: 'savings', closing: 260000, offBy: 0 });
  });

  test('an ad for one changes nothing', async () => {
    for (const lang of ['fr', 'en'] as const) {
      const [statement] = await readPdf(await scotiaChequing({ ...month, lang, number: '000000001111' }));
      expect(statement).toMatchObject({ type: 'chequing' });
    }
  });
});
