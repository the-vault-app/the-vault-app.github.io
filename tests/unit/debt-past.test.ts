import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { editRepeat, quickAdd, setBalances, stopRepeat } from '../../src/data/actions';
import type { VaultData } from '../../src/data/model';
import { paymentRange, planDebt } from '../../src/data/planner';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedStatement } from '../../src/sources/types';
import { account, and, repeat, settings, world } from '../fixtures/world';

/** A change you make today, or a statement you add or take out, next to payments that already went out. */

const day = (d: number) => `2031-01-${String(d).padStart(2, '0')}`;
const at = (d: number) => Date.parse(`${day(d)}T15:00:00Z`);
const moment = (d: number) => ({ today: day(d), now: at(d) });
const mine = (more: object) => account({ balanceDate: day(1), balanceAt: at(1), ...more });
const chequing = (balance: number, more: object = {}) => mine({ balance, ...more });
const card = (owed: number, more: object = {}) => mine({ id: 'card', type: 'card', spendable: false, balance: -owed, carried: owed, apr: 0, last4: '1234', order: 1, ...more });
const loan = (owed: number) => mine({ id: 'loan', type: 'loan', spendable: false, bank: 'other', balance: -owed, apr: 0, order: 2 });
const bill = (more: object) => repeat({ id: 'pay', name: 'Pay', merchant: undefined, cadence: 'monthly', from: 'you', setOn: day(1), ...more });
const cardBill = (more: object) => bill({ merchant: 'card-payment', debtId: 'card', ...more });
const start = (...changes: Parameters<typeof world>) => world(settings({ target: '2031-06-01', modeSince: day(1) }), ...changes);

const paper = (more: Partial<ParsedStatement>): ParsedStatement => ({ bank: 'scotia', type: 'card', last4: '1234', from: day(2), to: day(12), opening: 0, closing: 0, offBy: 0, lines: [], ...more });
const bought = (d: number, cents: number) => ({ date: day(d), type: '', text: 'BOUTIQUE NORD MAGOG', cents: -cents });
const paidIn = (d: number, cents: number) => ({ date: day(d), type: '', text: 'PAIEMENT MERCI PAYMENT THANK YOU', cents });
const paidOut = (d: number, cents: number) => ({ date: day(d), type: 'Pment Crt Cr./LDC', text: '', cents: -cents });
const read = (data: VaultData, file: ParsedStatement, d: number) => {
  const review = reviewStatement(file, data, { hash: `h${d}`, at: at(d) });
  return { batch: review.batch, data: and(data, ...saveReview(review)) };
};
const buy = (data: VaultData, d: number, cents: number, accountId = 'card') => and(data, ...quickAdd(data, { cents, accountId, date: day(d), categoryId: 'fun' }, at(d)));

const now = (data: VaultData, today: string) => {
  const { accounts, money, bills } = summarize(data, today);
  return {
    ...Object.fromEntries(accounts.map(({ account: { id }, balance }) => [id, balance])),
    fresh: accounts.find(({ card: state }) => state)?.card?.fresh,
    available: money.available,
    bills: bills.map(({ due, cents, status }) => `${due.slice(5)} ${cents} ${status}`),
  };
};
const calendar = (data: VaultData, today: string, from: string, to: string) => summarize(data, today).billsBetween(from, to).map(({ due, cents, status }) => `${due.slice(5)} ${cents} ${status}`);

describe('taking a statement back out', () => {
  test('leaves new purchases new, whichever order they were added in', () => {
    const typed = buy(start(chequing(500000), card(100000)), 15, 20000);
    const january = paper({ to: day(31), opening: -100000, closing: -120000, lines: [bought(15, 20000)] });
    const alone = read(typed, january, 31).data;
    expect(alone.account.get('card')).toMatchObject({ carried: 100000 });
    const february = read(typed, paper({ from: '2031-02-01', to: '2031-02-28', opening: -120000, closing: -120000 }), 30);
    const both = read(february.data, january, 31).data;
    const left = and(both, ...undoImport(february.batch, both));
    expect(left.account.get('card')).toEqual(alone.account.get('card'));
    expect(now(left, '2031-03-01')).toMatchObject({ card: -120000, fresh: 20000 });
  });
});

describe('a payment on a statement', () => {
  test('is still the planned one after you stopped the plan', () => {
    const data = buy(start(chequing(500000), card(100000), cardBill({ cents: 10000, anchor: day(10) })), 5, 20000);
    const stopped = and(data, ...stopRepeat(data, 'pay', moment(12)));
    const file = paper({ to: day(13), opening: -100000, closing: -110000, lines: [bought(5, 20000), paidIn(10, 10000)] });
    for (const one of [data, stopped]) expect(now(read(one, file, 14).data, day(14))).toMatchObject({ card: -110000, fresh: 20000 });
  });

  test('stays on the account that paid it', () => {
    const other = mine({ id: 'other', bank: 'bmo', balance: 100000, order: 5 });
    const data = read(start(chequing(100000), other, card(100000), cardBill({ cents: 10000, anchor: day(10), accountId: 'other' })), paper({ opening: -100000, closing: -90000, lines: [paidIn(10, 10000)] }), 13).data;
    const checked = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 100000 }], moment(13)));
    expect(now(checked, day(14))).toMatchObject({ chq: 100000, other: 90000, available: 190000 });
    const stopped = and(checked, ...stopRepeat(checked, 'pay', moment(14)));
    expect(now(stopped, day(14))).toMatchObject({ chq: 100000, other: 90000, available: 190000 });
    // From the next one on it comes out of the other account.
    const moved = and(checked, ...planDebt(checked, 'card', { cents: 10000, payFrom: 'chq' }, moment(14)));
    expect(now(moved, day(14))).toMatchObject({ chq: 100000, other: 90000 });
  });

  test('stays there too when you stop, and later start again from another account', () => {
    const other = mine({ id: 'other', bank: 'bmo', balance: 100000, order: 5 });
    const planned = start(chequing(100000), other, card(100000), cardBill({ cents: 10000, anchor: day(3), accountId: 'other' }));
    const stopped = and(planned, ...stopRepeat(planned, 'pay', moment(5)));
    const data = read(stopped, paper({ from: day(2), to: day(26), opening: -100000, closing: -70000, lines: [paidIn(3, 10000), paidIn(25, 20000)] }), 27).data;
    expect(now(data, day(28))).toMatchObject({ chq: 100000, other: 70000 });
    const again = and(data, ...planDebt(data, 'card', { cents: 10000, next: '2031-02-20', payFrom: 'chq' }, moment(28)));
    expect(now(again, day(28))).toMatchObject({ chq: 100000, other: 70000 });
  });

  test('that wasn\'t on the bank\'s statement yet still reaches the card once you confirm the bank', () => {
    const data = read(start(chequing(100000), card(100000, { balanceDate: day(11) }), cardBill({ cents: 10000, anchor: day(10) })), paper({ type: 'chequing', last4: '2233', opening: 100000, closing: 100000 }), 13).data;
    expect(now(data, day(15))).toMatchObject({ chq: 90000, card: -90000 });
    const checked = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 90000 }], moment(15)));
    expect(now(checked, day(15))).toMatchObject({ chq: 90000, card: -90000 });
  });

  test('that posted late isn\'t taken for the new date you pick', () => {
    const data = read(start(chequing(500000), card(100000), cardBill({ cents: 10000, anchor: day(10) })), paper({ to: day(13), opening: -100000, closing: -90000, lines: [paidIn(13, 10000)] }), 13).data;
    const changed = and(data, ...planDebt(data, 'card', { cents: 20000, next: day(15) }, moment(14)));
    expect(calendar(changed, day(14), day(1), day(31))).toEqual(['01-10 10000 paid', '01-15 20000 due']);
    expect(now(changed, day(14))).toMatchObject({ card: -90000, chq: 490000 });
  });

  test('from before there was a plan stays what it was', () => {
    const data = read(buy(start(chequing(100000), card(100000)), 5, 20000), paper({ type: 'chequing', last4: '2233', opening: 100000, closing: 90000, lines: [paidOut(10, 10000)] }), 13).data;
    expect(now(data, day(15))).toMatchObject({ fresh: 10000, available: 80000 });
    for (const next of [day(20), '2031-02-10']) {
      const planned = and(data, ...planDebt(data, 'card', { cents: 10000, next }, moment(15)));
      expect(now(planned, day(15))).toMatchObject({ fresh: 10000, available: 80000 });
      expect(now(planned, day(15)).bills[0]).toBe(`${next.slice(5)} 10000 due`);
    }
  });
});

describe('a new date', () => {
  test('for a bill that isn\'t out yet moves that one', () => {
    const waiting = (...more: Parameters<typeof world>) => {
      const data = start(chequing(200000), ...more);
      return and(data, ...setBalances(data, [{ accountId: 'chq', cents: 200000, pending: [`pay|${day(10)}`] }], moment(10)));
    };
    const rent = waiting(bill({ cents: 60000, anchor: day(10) }));
    expect(now(rent, day(11)).bills[0]).toBe('01-10 60000 late');
    const moved = and(rent, ...editRepeat(rent, 'pay', { anchor: day(15) }, moment(11)));
    expect(calendar(moved, day(11), day(1), day(31))).toEqual(['01-15 60000 due']);
    const plan = waiting(card(300000), cardBill({ cents: 60000, anchor: day(10) }));
    const later = and(plan, ...planDebt(plan, 'card', { cents: 50000, next: day(15) }, moment(11)));
    expect(calendar(later, day(11), day(1), day(31))).toEqual(['01-15 50000 due']);
    // Far from it, or only another amount: that is about the next one.
    const far = and(rent, ...editRepeat(rent, 'pay', { anchor: day(28) }, moment(11)));
    expect(calendar(far, day(11), day(1), day(31))).toEqual(['01-10 60000 late', '01-28 60000 due']);
    const dearer = and(rent, ...editRepeat(rent, 'pay', { cents: 70000 }, moment(11)));
    expect(calendar(dearer, day(11), day(1), '2031-02-28')).toEqual(['01-10 60000 late', '02-10 70000 due']);
  });

  test('doesn\'t take a payment away from the date it was for', () => {
    const data = buy(start(chequing(100000), loan(100000), bill({ debtId: 'loan', cents: 10000, anchor: day(10) })), 14, 10000, 'chq');
    expect(now(data, day(15))).toMatchObject({ chq: 90000, loan: -90000 });
    const weekly = and(data, ...editRepeat(data, 'pay', { cadence: 'weekly', anchor: day(22) }, moment(15)));
    expect(now(weekly, day(15))).toMatchObject({ chq: 90000, loan: -90000 });
    const sooner = and(data, ...editRepeat(data, 'pay', { anchor: day(16) }, moment(15)));
    expect(now(sooner, day(15))).toMatchObject({ chq: 90000, loan: -90000 });
    expect(calendar(sooner, day(15), day(1), day(31))).toEqual(['01-10 10000 paid', '01-16 10000 due']);
  });
});

test('the calendar keeps showing how a debt ended after you confirmed it', () => {
  const data = buy(start(chequing(100000), loan(12500), bill({ debtId: 'loan', cents: 10000, anchor: day(10) })), 2, 100, 'chq');
  const past = ['01-10 10000 assumed', '02-10 2500 assumed'];
  expect(calendar(data, '2031-04-15', day(1), '2031-04-15')).toEqual(past);
  const april = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 87400 }, { accountId: 'loan', cents: 0 }], { today: '2031-04-15', now: at(1) + 1e10 }));
  expect(calendar(april, '2031-04-15', day(1), '2031-04-15')).toEqual(past);
  const july = and(april, ...setBalances(april, [{ accountId: 'chq', cents: 87400 }, { accountId: 'loan', cents: 0 }], { today: '2031-07-15', now: at(1) + 2e10 }));
  expect(calendar(july, '2031-07-15', day(1), '2031-07-15')).toEqual(past);
});

test('two bills of nearly the same amount each keep their own payment', () => {
  const gym = repeat({ id: 'gym', name: 'Gym', merchant: undefined, cadence: 'weekly', from: 'you', setOn: day(1), cents: 5800, anchor: day(10) });
  const line = { date: day(11), type: '', text: 'GYM NORD MAGOG', cents: -5800 };
  const known = (cents: number) => read(start(chequing(100000), loan(100000), bill({ debtId: 'loan', cents, anchor: day(14) }), gym), paper({ type: 'chequing', last4: '2233', to: day(11), opening: 100000, closing: 94200, lines: [line] }), 12).data;
  const data = known(9000);
  expect(now(data, day(12))).toMatchObject({ chq: 94200, loan: -100000 });
  // The loan comes first in the list, and a bank may be off by 3%.
  const changed = and(data, ...editRepeat(data, 'pay', { cents: 5750 }, moment(12)));
  for (const one of [changed, known(5750)]) {
    expect(now(one, day(12))).toMatchObject({ chq: 94200, loan: -100000 });
    expect(calendar(one, day(12), day(1), day(16))).toEqual(['01-10 5800 paid', '01-14 5750 due']);
  }
});

test('the last payment of a loan stays known once you confirm that nothing is left', () => {
  const data = buy(start(chequing(100000), loan(12500), bill({ debtId: 'loan', cents: 10000, anchor: day(3) })), 3, 10000, 'chq');
  const ended = and(data, ...quickAdd(data, { cents: 2500, accountId: 'chq', date: '2031-02-03', categoryId: 'fun' }, at(1) + 4e9));
  expect(now(ended, '2031-02-05')).toMatchObject({ chq: 87500, loan: 0 });
  const checked = and(ended, ...setBalances(ended, [{ accountId: 'loan', cents: 0 }], { today: '2031-02-05', now: at(1) + 5e9 }));
  expect(now(checked, '2031-02-05')).toMatchObject({ chq: 87500, loan: 0 });
  expect(calendar(checked, '2031-02-05', day(1), '2031-02-28')).toEqual(['01-03 10000 paid', '02-03 2500 paid']);
});

test('"all of it" today is all of it', () => {
  const typed = start(chequing(200000), card(100000));
  const checked = and(typed, ...setBalances(typed, [{ accountId: 'chq', cents: 200000 }], moment(5)));
  for (const data of [typed, checked]) {
    const range = paymentRange(data, 'card', { next: day(5) }, moment(5));
    expect(range).toEqual({ least: 5000, all: 100000 });
    const paid = and(data, ...planDebt(data, 'card', { cents: range!.all, next: day(5) }, moment(5)));
    expect(now(paid, day(9))).toMatchObject({ chq: 100000, card: 0, bills: ['01-05 100000 assumed'] });
  }
  // The same for a payment planned for today that you're still changing.
  const planned = and(typed, ...planDebt(typed, 'card', { cents: 10000, next: day(5) }, moment(5)));
  expect(paymentRange(planned, 'card', {}, moment(5))).toEqual({ least: 5000, all: 100000 });
});
