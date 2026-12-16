import fc from 'fast-check';
import { expect, test } from 'vitest';
import { addDays, type ISODate, toISO } from '../../src/core/dates';
import { sum } from '../../src/core/money';
import { readPdf } from '../../src/sources/pdf';
import { bmoCard, bmoChequing, type Row, scotiaChequing, scotiaVisa } from '../fixtures/statements';

// Any month, any amount, any words: what comes out has to be what was printed.
const WORDS = ['Boutique 12 Magog QCCA', 'CAFE 4 SAISONS', '1234 5678', 'SOLDES DU MOIS', 'MAI THAI 24', 'NOV 12 EVENT', 'DEPOT 30 JOURS', "L'EPICERIE D'OR", 'MARS 2000', 'SHOP #12.50', 'CR MAGASIN', 'X'];

const size = fc.oneof(fc.integer({ min: 1, max: 9999 }), fc.integer({ min: 10000, max: 99999 }), fc.integer({ min: 100000, max: 99999999 }));
const money = fc.tuple(size, fc.constantFrom(1, -1)).map(([cents, sign]) => cents * sign);
const statement = fc.record({
  lang: fc.constantFrom('fr' as const, 'en' as const),
  from: fc.tuple(fc.integer({ min: 2027, max: 2034 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 })).map((date) => toISO(...date)),
  days: fc.integer({ min: 26, max: 33 }),
  opening: fc.oneof(fc.constant(0), money),
  bought: fc.array(fc.record({ day: fc.nat(26), cents: money, text: fc.constantFrom(...WORDS) }), { maxLength: 30 }).map((rows) => rows.sort((a, b) => a.day - b.day)),
});

const day = (iso: ISODate): [number, number, number] => [Number(iso.slice(8)), Number(iso.slice(5, 7)), Number(iso.slice(0, 4))];
const row = (iso: ISODate, text: string, cents: number): Row => ({ date: [day(iso)[0], day(iso)[1]], type: 'Achat', text, cents });

test('bank accounts', async () => {
  await fc.assert(
    fc.asyncProperty(statement, fc.boolean(), async ({ lang, from, days, opening, bought }, noMinus) => {
      const to = addDays(from, days);
      const moved = sum(bought.map((b) => b.cents));
      const closing = opening + moved;
      // Nothing went in or out: no way to tell what a missing minus hides.
      const ledger = { lang, year: day(from)[2], from: day(from), to: day(to), opening, unsigned: noMinus && moved !== 0 };
      const lines = bought.map((b) => ({ date: addDays(from, b.day), type: 'Achat', text: b.text, cents: b.cents }));

      const scotia = await scotiaChequing({ ...ledger, number: '10001 00022 33', rows: bought.map((b) => row(addDays(from, b.day), b.text, b.cents)) });
      expect(await readPdf(scotia)).toEqual([{ bank: 'scotia', type: 'chequing', last4: '2233', from, to, opening, closing, lines, offBy: 0 }]);
      const bmo = await bmoChequing({ ...ledger, number: '1234 5678-901', rows: bought.map((b) => row(addDays(from, b.day), `Achat, ${b.text}`, b.cents)) });
      expect(await readPdf(bmo)).toEqual([expect.objectContaining({ bank: 'bmo', type: 'chequing', last4: '8901', to, opening, closing, lines, offBy: 0 })]);
    }),
    { numRuns: 150 },
  );
});

test('credit cards', async () => {
  await fc.assert(
    fc.asyncProperty(statement, size, async ({ lang, from, days, opening, bought }, minimum) => {
      const to = addDays(from, days);
      const due = addDays(to, 21);
      const card = {
        lang, from: day(from), to: day(to), due: day(due), last4: '1234', opening, minimum, limit: 1250000, rate: lang === 'fr' ? '19,99' : '19.99',
        rows: bought.map((b) => row(addDays(from, b.day), b.text, b.cents)),
      };
      // A purchase is printed above zero and adds debt.
      const read = {
        type: 'card', last4: '1234', from, to, opening: 0 - opening, closing: 0 - opening - sum(bought.map((b) => b.cents)), offBy: 0, minPayment: minimum, dueDate: due, apr: 19.99, creditLimit: 1250000,
        lines: bought.map((b) => ({ date: addDays(from, b.day), posted: addDays(from, b.day), type: '', text: b.text, cents: 0 - b.cents })),
      };
      expect(await readPdf(await scotiaVisa(card))).toEqual([{ bank: 'scotia', ...read }]);
      expect(await readPdf(await bmoCard(card))).toEqual([{ bank: 'bmo', ...read }]);
    }),
    { numRuns: 150 },
  );
});
