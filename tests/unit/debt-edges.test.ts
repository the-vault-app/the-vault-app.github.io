import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { editRepeat, payBill, quickAdd } from '../../src/data/actions';
import type { VaultData } from '../../src/data/model';
import { planDebt } from '../../src/data/planner';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedStatement } from '../../src/sources/types';
import { account, and, repeat, settings, world } from '../fixtures/world';

/** Bills and debts where money that is spoken for could look free again. January 3, 2031 is a Friday. */

const day = (d: number) => `2031-01-${String(d).padStart(2, '0')}`;
const at = (d: number) => Date.parse(`${day(d)}T15:00:00Z`);
const mine = (more: object) => account({ balanceDate: day(1), balanceAt: at(1), ...more });
const chequing = (balance: number, more: object = {}) => mine({ balance, ...more });
const card = (owed: number, more: object = {}) => mine({ id: 'card', type: 'card', spendable: false, balance: -owed, carried: owed, apr: 0, last4: '1234', order: 1, ...more });
const loan = (owed: number) => mine({ id: 'loan', type: 'loan', spendable: false, bank: 'other', balance: -owed, apr: 0, order: 2 });
const bill = (more: object) => repeat({ id: 'pay', name: 'Pay', merchant: undefined, cadence: 'monthly', from: 'you', setOn: day(1), ...more });
const cardBill = (more: object) => bill({ merchant: 'card-payment', debtId: 'card', ...more });
const start = (...changes: Parameters<typeof world>) => world(settings({ target: '2031-06-01', modeSince: day(1) }), ...changes);

const paper = (more: Partial<ParsedStatement>): ParsedStatement => ({ bank: 'scotia', type: 'card', last4: '1234', from: '2030-12-06', to: day(5), opening: 0, closing: 0, offBy: 0, lines: [], ...more });
const line = (d: number, cents: number, text: string) => ({ date: day(d), type: '', text, cents });
const read = (data: VaultData, file: ParsedStatement, d: number) => {
  const review = reviewStatement(file, data, { hash: `h${d}`, at: at(d) });
  return { review, data: and(data, ...saveReview(review)) };
};
const paid = (data: VaultData, more: object) => and(data, ...payBill(data, { repeatId: 'pay', due: day(15), cents: 30000, date: day(10), inBalance: false, ...more }, at(10)));

const now = (data: VaultData, d: number) => {
  const { accounts, money, bills } = summarize(data, day(d));
  return { ...Object.fromEntries(accounts.map(({ account: { id }, balance }) => [id, balance])), available: money.available, bills: bills.map(({ due, cents, status }) => `${due.slice(5)} ${cents} ${status}`) };
};

describe('a payment you typed', () => {
  test('isn\'t replaced by a purchase of the same price on another account', () => {
    const data = paid(start(chequing(200000), card(0), loan(200000), bill({ debtId: 'loan', cents: 50000, anchor: day(15) })), { cents: 50000 });
    const after = read(data, paper({ to: day(12), closing: -50000, lines: [line(10, -50000, 'EPICERIE NORD MAGOG')] }), 13);
    expect(after.review).toMatchObject({ added: 1, matched: 0 });
    expect(now(after.data, 13)).toMatchObject({ chq: 150000, card: -50000, loan: -150000, available: 100000 });
  });

  test('for one card isn\'t the same payment on another card', () => {
    const data = paid(start(chequing(200000), card(100000), card(100000, { id: 'other', last4: '5678', order: 3 }), cardBill({ cents: 30000, anchor: day(15) })), {});
    const after = read(data, paper({ last4: '5678', to: day(12), opening: -100000, closing: -70000, lines: [line(10, 30000, 'PAIEMENT MERCI PAYMENT THANK YOU')] }), 13);
    expect(now(after.data, 13)).toMatchObject({ chq: 140000, card: -70000, other: -70000 });
  });

  test('together with your new purchases pays for both', () => {
    const data = and(start(chequing(100000), card(100000), cardBill({ cents: 5000, anchor: day(22), from: 'statement' })));
    const bought = and(data, ...quickAdd(data, { cents: 1000, accountId: 'card', date: day(3), categoryId: 'fun' }, at(3)));
    expect(now(bought, 10)).toMatchObject({ available: 99000 });
    const after = paid(bought, { due: day(22), cents: 6000, planned: 5000 });
    expect(summarize(after, day(10)).accounts.find(({ card: state }) => state)!.card).toEqual({ owed: 95000, carried: 95000, fresh: 0 });
    expect(now(after, 10)).toMatchObject({ chq: 94000, available: 94000 });
    // The bank's own line says how much, not what it was for.
    const known = read(after, paper({ type: 'chequing', last4: '2233', from: day(1), to: day(12), opening: 100000, closing: 94000, lines: [{ ...line(10, -6000, ''), type: 'Pment Crt Cr./LDC' }] }), 13);
    expect(known.review).toMatchObject({ matched: 1 });
    expect(now(known.data, 13)).toMatchObject({ card: -95000, available: 94000 });
  });
});

describe('a bill you said is not out yet', () => {
  const waiting = start(chequing(100000, { balanceDate: day(9), balanceAt: at(9), pending: [`pay|${day(3)}`] }), bill({ cents: 60000, anchor: day(3) }));

  test('stays reserved into the next week, then counts as paid', () => {
    expect(now(waiting, 9).bills[0]).toBe('01-03 60000 late');
    expect(now(waiting, 10)).toMatchObject({ chq: 100000 });
    expect(now(waiting, 10).bills[0]).toBe('01-03 60000 late');
    expect(now(waiting, 13)).toMatchObject({ chq: 40000 });
  });

  test('is settled by the next statement, whatever it says', () => {
    const { data } = read(waiting, paper({ type: 'chequing', last4: '2233', from: day(1), to: day(28), opening: 100000, closing: 100000 }), 29);
    expect(summarize(data, day(29)).accounts[0]!.balance).toBe(100000);
    expect(summarize(data, day(29)).billsBetween(day(1), day(29)).map(({ status }) => status)).toEqual(['missing']);
  });
});

describe('changing a debt\'s payment', () => {
  test('to an earlier first date starts there', () => {
    const data = start(chequing(200000), card(60000), cardBill({ cents: 30000, anchor: day(25) }));
    const sooner = and(data, ...planDebt(data, 'card', { cents: 30000, next: day(10) }, { today: day(1), now: at(1) }));
    expect(now(sooner, 1).bills).toEqual(['01-10 30000 due', '02-10 30000 due']);
    // And again, before anything was due.
    const again = and(sooner, ...planDebt(sooner, 'card', { cents: 20000, next: day(6) }, { today: day(2), now: at(2) }));
    expect(now(again, 2).bills).toEqual(['01-06 20000 due', '02-06 20000 due', '03-06 20000 due']);
  });

  test('leaves the one you paid before it alone, also when you typed it as a purchase', () => {
    const data = start(chequing(200000), loan(100000), bill({ debtId: 'loan', cents: 20000, anchor: day(10) }));
    const typed = and(data, ...quickAdd(data, { cents: 20000, accountId: 'chq', date: day(10), categoryId: 'other' }, at(10)));
    expect(now(typed, 11)).toMatchObject({ chq: 180000, loan: -80000 });
    const more = and(typed, ...planDebt(typed, 'loan', { cents: 30000 }, { today: day(11), now: at(11) }));
    expect(now(more, 11)).toMatchObject({ chq: 180000, loan: -80000 });
    expect(now(more, 11).bills.slice(0, 2)).toEqual(['01-10 20000 paid', '02-10 30000 due']);
    // The new amount isn't one for the old date.
    const other = and(more, ...quickAdd(more, { cents: 30000, accountId: 'chq', date: day(9), categoryId: 'other' }, at(11)));
    expect(now(other, 11)).toMatchObject({ chq: 150000, loan: -80000 });
  });
});

describe('what was expected is what happens on the day', () => {
  test('when the bank asks for more than you planned', () => {
    const { data } = read(start(chequing(100000), card(400000), cardBill({ cents: 5000, anchor: day(22) })), paper({ to: day(1), opening: -400000, closing: -400000, minPayment: 20000, dueDate: day(22) }), 2);
    expect(now(data, 21).bills.slice(0, 2)).toEqual(['01-22 20000 due', '02-22 5000 due']);
    for (const d of [22, 23, 28]) expect(now(data, d)).toMatchObject({ chq: 80000, card: -380000 });
    // It asks once.
    expect(now(data, 23).bills.find((one) => one.startsWith('02-22'))).toBe('02-22 5000 due');
  });

  test('when only a few dollars would be left', () => {
    const data = start(chequing(100000), loan(10400), bill({ debtId: 'loan', cents: 10000, anchor: day(15) }));
    expect(now(data, 14).bills).toEqual(['01-15 10400 due']);
    expect(now(data, 15)).toMatchObject({ chq: 89600, loan: 0 });
    expect(now(data, 18).bills.filter((one) => one.endsWith('due'))).toEqual([]);
  });
});

describe('taking a statement back out', () => {
  const asks = (to: number, minPayment: number, dueDate: string) => paper({ from: day(to - 1), to: day(to), opening: -100000, closing: -100000, minPayment, dueDate });
  const bills = (data: VaultData) => [...data.recurring.values()].map(({ cents, anchor }) => `${anchor} ${cents}`);
  const empty = start(chequing(100000), card(100000));

  test('takes its payment along', () => {
    const { review, data } = read(empty, asks(5, 5000, day(26)), 6);
    expect(bills(data)).toEqual([`${day(26)} 5000`]);
    expect(bills(and(data, ...undoImport(review.batch, data)))).toEqual([]);
  });

  test('brings back the one from the statement before, in any order', () => {
    const first = read(empty, asks(5, 5000, day(26)), 6);
    const second = read(first.data, asks(9, 4500, '2031-02-26'), 10);
    expect(bills(second.data)).toEqual(['2031-02-26 4500']);
    const undo = (data: VaultData, id: string) => and(data, ...undoImport(data.import.get(id)!, data));
    const [a, b] = [first.review.batch.id, second.review.batch.id];
    expect([...undo(second.data, b).recurring.values()]).toEqual([...first.data.recurring.values()]);
    expect(bills(undo(second.data, a))).toEqual(['2031-02-26 4500']);
    expect(bills(undo(undo(second.data, b), a))).toEqual([]);
    expect(bills(undo(undo(second.data, a), b))).toEqual([]);
  });

  test('keeps a payment you changed since, or never agreed to', () => {
    const { review, data } = read(empty, asks(5, 5000, day(26)), 6);
    const changed = and(data, ...editRepeat(data, [...data.recurring.keys()][0]!, { cents: 8000 }, { today: day(7), now: at(7) }));
    expect(bills(and(changed, ...undoImport(review.batch, changed)))).toEqual([`${day(26)} 8000`]);
    const without = and(empty, ...saveReview(review, { withBill: false }));
    const own = and(without, cardBill({ cents: 7000, anchor: day(20) }));
    expect(bills(and(own, ...undoImport(without.import.get(review.batch.id)!, own)))).toEqual([`${day(20)} 7000`]);
  });
});
