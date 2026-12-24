import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { editRepeat, payBill, quickAdd, setBalances, stopRepeat } from '../../src/data/actions';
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
const loan = (owed: number, more: object = {}) => mine({ id: 'loan', type: 'loan', spendable: false, bank: 'other', balance: -owed, apr: 0, order: 2, ...more });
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

  test('takes its payment along, also after you confirmed the balance', () => {
    const { review, data } = read(start(chequing(100000), card(100000)), paper({ to: day(1), opening: -100000, closing: -100000, minPayment: 5000, dueDate: day(10) }), 2);
    const sure = and(data, ...setBalances(data, [{ accountId: 'card', cents: -95000 }], { today: day(12), now: at(12) }));
    expect([...sure.recurring.values()][0]!.settled).toEqual([{ due: day(10), cents: 5000 }]);
    expect(and(sure, ...undoImport(sure.import.get(review.batch.id)!, sure)).recurring.size).toBe(0);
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

/** A second look: what you change now never rewrites what already happened. */
describe('what was paid stays paid', () => {
  const money = (data: VaultData, d: string) => {
    const { accounts, money: { available } } = summarize(data, d);
    return { ...Object.fromEntries(accounts.map(({ account: { id }, balance }) => [id, balance])), available };
  };
  const dues = (data: VaultData, d: string, from = '2031-01-01', to = '2031-03-31') => summarize(data, d).billsBetween(from, to).map(({ due, cents, status }) => `${due.slice(5)} ${cents} ${status}`);
  const moment = (d: number) => ({ today: day(d), now: at(d) });

  test('from the account it came from, when another one pays from now on', () => {
    const data = start(chequing(100000), mine({ id: 'b', bank: 'bmo', balance: 100000, order: 1 }), card(50000), cardBill({ cents: 10000, anchor: day(5), accountId: 'chq' }));
    expect(money(data, day(6))).toMatchObject({ chq: 90000, b: 100000, card: -40000 });
    const other = and(data, ...planDebt(data, 'card', { cents: 10000, payFrom: 'b' }, moment(6)));
    expect(money(other, day(6))).toMatchObject({ chq: 90000, b: 100000, card: -40000 });
    expect(money(other, '2031-02-06')).toMatchObject({ chq: 90000, b: 90000, card: -30000 });
  });

  test('also after you stop the plan, or start another one', () => {
    const data = start(chequing(100000), card(50000), cardBill({ cents: 10000, anchor: day(15) }));
    const bought = and(data, ...quickAdd(data, { cents: 10000, accountId: 'card', date: day(3), categoryId: 'fun' }, at(3)));
    const early = paid(bought, { due: day(15), cents: 10000, planned: 10000 });
    for (const [state, d] of [[early, 10], [bought, 16]] as const) {
      const before = money(state, day(d));
      expect(before).toMatchObject({ chq: 90000, card: -50000, available: 80000 });
      const stopped = and(state, ...stopRepeat(state, 'pay', moment(d)));
      expect(money(stopped, day(d))).toEqual(before);
      expect(money(stopped, '2031-03-01')).toEqual(before);
      expect(summarize(stopped, day(d)).debts[0]!.plan).toBeNull();
      expect(summarize(stopped, day(d)).repeats).toEqual([]);
      const again = and(stopped, ...planDebt(stopped, 'card', { cents: 5000, next: day(28) }, moment(d)));
      expect(money(again, day(d))).toEqual(before);
      expect(dues(again, day(d), day(20))).toEqual(['01-28 5000 due', '02-28 5000 due', '03-28 5000 due']);
    }
  });

  test('also when you pay the next one early, with another amount', () => {
    for (const more of [{ debtId: 'loan' }, {}]) {
      const data = start(chequing(100000), loan(90000), bill({ ...more, cents: 10000, anchor: day(5), cadence: 'weekly' }));
      expect(money(data, day(6))).toMatchObject({ chq: 90000 });
      const early = paid(data, { due: day(12), cents: 10200, planned: 10000, date: day(6) });
      expect(money(early, day(6))).toMatchObject({ chq: 79800 });
      // From then on it's the new amount.
      expect(dues(early, day(6), day(19), day(19))).toEqual(['01-19 10200 due']);
    }
  });

  test('for any bill, when you change or stop it', () => {
    const data = start(chequing(100000), mine({ id: 'b', bank: 'bmo', balance: 100000, order: 1 }), bill({ cents: 10000, anchor: day(5) }));
    const before = money(data, day(6));
    expect(before).toMatchObject({ chq: 90000, b: 100000 });
    for (const patch of [{ cents: 15000 }, { accountId: 'b' }, { anchor: day(20) }, { cadence: 'weekly' as const }]) {
      expect(money(and(data, ...editRepeat(data, 'pay', patch, moment(6))), day(6))).toEqual(before);
    }
    const more = and(data, ...editRepeat(data, 'pay', { cents: 15000 }, moment(6)));
    expect(dues(more, day(6))).toEqual(['01-05 10000 assumed', '02-05 15000 due', '03-05 15000 due']);
    const stopped = and(data, ...stopRepeat(data, 'pay', moment(6)));
    expect(money(stopped, '2031-03-01')).toMatchObject({ chq: 90000 });
    expect(summarize(stopped, day(6)).repeats).toEqual([]);
    // One that never had a date leaves nothing behind.
    expect(and(data, ...stopRepeat(data, 'pay', moment(3))).recurring.size).toBe(0);
  });

  test('when you confirm what the debt stands at', () => {
    const last = start(chequing(100000), loan(5000), bill({ debtId: 'loan', cents: 10000, anchor: day(10) }));
    expect(money(last, day(11))).toMatchObject({ chq: 95000, loan: 0 });
    const zero = and(last, ...setBalances(last, [{ accountId: 'loan', cents: 0 }], moment(11)));
    expect(money(zero, day(11))).toMatchObject({ chq: 95000, loan: 0 });
    // The same when the bank asked for more than the plan.
    const { data } = read(start(chequing(100000), card(400000), cardBill({ cents: 5000, anchor: day(22) })), paper({ to: day(1), opening: -400000, closing: -400000, minPayment: 20000, dueDate: day(22) }), 2);
    const sure = and(data, ...setBalances(data, [{ accountId: 'card', cents: -380000 }], moment(23)));
    expect(money(sure, day(23))).toMatchObject({ chq: 80000, card: -380000 });
  });
});

describe('the last payment of a loan', () => {
  const data = start(chequing(100000), loan(25000), bill({ debtId: 'loan', cents: 10000, anchor: day(10) }));
  const month = '2031-03-10';

  test('is known when you type it, smaller than the others', () => {
    const typed = and(data, ...quickAdd(data, { cents: 5000, accountId: 'chq', date: month, categoryId: 'other' }, Date.parse(`${month}T15:00:00Z`)));
    const { accounts, week: { spent } } = summarize(typed, '2031-03-11');
    expect(accounts.map(({ balance }) => balance)).toEqual([75000, 0]);
    expect(spent).toBe(0);
  });

  test('is known on the bank\'s statement too', () => {
    const lines = [line(10, -10000, 'PRET ZED'), { ...line(10, -10000, 'PRET ZED'), date: '2031-02-10' }, { ...line(10, -5000, 'PRET ZED'), date: month }];
    const all = read(data, paper({ type: 'chequing', last4: '2233', from: day(1), to: '2031-03-31', opening: 100000, closing: 75000, lines }), 29).data;
    expect(summarize(all, '2031-04-01').accounts.map(({ balance }) => balance)).toEqual([75000, 0]);
  });
});

describe('what a card statement asks', () => {
  const statement = (minPayment: number, dueDate: string, to = day(1), owed = 200000) => paper({ to, opening: -owed, closing: -owed, minPayment, dueDate });
  const due = (data: VaultData, d: number, from = day(1), to = '2031-03-31') => summarize(data, day(d)).billsBetween(from, to).map(({ due: on, cents, status }) => `${on.slice(5)} ${cents} ${status}`);

  test('is still asked after you paid a part of it', () => {
    const { data } = read(start(chequing(100000), card(200000)), statement(10000, day(22)), 2);
    const [id] = [...data.recurring.keys()];
    const part = and(data, ...payBill(data, { repeatId: id!, due: day(22), cents: 2000, planned: 10000, date: day(15), inBalance: false }, at(15)));
    expect(due(part, 15, day(1), day(31))).toEqual(['01-22 8000 due', '01-22 2000 paid']);
    expect(summarize(part, day(15)).debts[0]!.next).toMatchObject({ date: day(22), cents: 8000 });
    expect(now(part, 23)).toMatchObject({ chq: 90000, card: -190000 });
    // The rest, paid in turn, is for the same date.
    const rest = and(part, ...payBill(part, { repeatId: id!, due: day(22), cents: 8000, planned: 8000, date: day(18), inBalance: false }, at(18)));
    expect(due(rest, 18, day(1), day(31))).toEqual(['01-22 8000 paid', '01-22 2000 paid']);
    expect(due(rest, 18, '2031-02-01', '2031-02-28')).toEqual(['02-22 9500 due']);
    expect(now(rest, 23)).toMatchObject({ chq: 90000, card: -190000 });
  });

  describe('and wasn\'t paid yet', () => {
    const moment = (d: number) => ({ today: day(d), now: at(d) });
    const partOf = (owed: number, cents: number) => {
      const { data } = read(start(chequing(100000), card(owed)), statement(10000, day(22), day(1), owed), 2);
      const [id] = [...data.recurring.keys()] as [string];
      return { id, data: and(data, ...payBill(data, { repeatId: id, due: day(22), cents, planned: 10000, date: day(15), inBalance: false }, at(15))) };
    };

    test('takes the last few dollars along', () => {
      const { data } = partOf(10200, 6000);
      expect(due(data, 21, day(20), day(31))).toContain('01-22 4200 due');
      expect(now(data, 23)).toMatchObject({ chq: 89800, card: 0 });
    });

    test('stays out when you pay the next one early', () => {
      const { id, data } = partOf(200000, 2000);
      expect(now(data, 23)).toMatchObject({ chq: 90000, card: -190000 });
      const next = and(data, ...payBill(data, { repeatId: id, due: '2031-02-22', cents: 20000, planned: 9500, date: day(23), inBalance: false }, at(23)));
      expect(now(next, 23)).toMatchObject({ chq: 70000, card: -170000 });
    });

    test('is found when you pay it a few days late', () => {
      const { id, data } = partOf(200000, 2000);
      const late = and(data, ...payBill(data, { repeatId: id, due: day(22), cents: 8000, planned: 8000, date: day(25), inBalance: false }, at(25)));
      expect(now(late, 26)).toMatchObject({ chq: 90000, card: -190000 });
    });

    test('doesn\'t go out once you stop the plan', () => {
      const { id, data } = partOf(200000, 2000);
      const before = and(data, ...stopRepeat(data, id, moment(16)));
      expect(now(before, 23)).toMatchObject({ chq: 98000, card: -198000 });
      expect(now(and(before, ...planDebt(before, 'card', { cents: 5000, next: '2031-02-10' }, moment(24))), 24)).toMatchObject({ chq: 98000, card: -198000 });
      // Stopped after it went out, it stays out.
      expect(now(and(data, ...stopRepeat(data, id, moment(23))), 23)).toMatchObject({ chq: 90000, card: -190000 });
    });

    test('stays out when you confirm what the card stands at', () => {
      const { data } = partOf(200000, 2000);
      const sure = and(data, ...setBalances(data, [{ accountId: 'card', cents: -190000 }], moment(23)));
      expect(now(sure, 23)).toMatchObject({ chq: 90000, card: -190000 });
      const twice = and(sure, ...setBalances(sure, [{ accountId: 'card', cents: -190000 }], moment(24)));
      expect(now(twice, 24)).toMatchObject({ chq: 90000, card: -190000 });
    });
  });

  test('was asked of the payment before you moved the next one', () => {
    const { data } = read(start(chequing(100000), card(200000), cardBill({ cents: 2000, anchor: day(10) })), statement(10000, day(31)), 2);
    const early = read(start(chequing(100000), card(200000), cardBill({ cents: 2000, anchor: day(17) })), statement(10000, day(31)), 2).data;
    expect(now(data, 11)).toMatchObject({ chq: 98000 });
    expect(now(early, 18)).toMatchObject({ chq: 90000 });
    const moved = and(early, ...planDebt(early, 'card', { cents: 3000, next: day(29) }, { today: day(18), now: at(18) }));
    expect(now(moved, 18)).toMatchObject({ chq: 90000, card: -190000 });
    expect(due(moved, 18, day(18), day(31))).toEqual(['01-29 3000 due']);
  });

  test('is asked once, by the last payment before its day', () => {
    const { data } = read(start(chequing(100000), card(200000), cardBill({ cents: 2000, anchor: day(31), day: 31 })), statement(10000, '2031-02-14', day(24)), 25);
    expect(due(data, 25)).toEqual(['01-31 10000 due', '02-28 2000 due', '03-31 2000 due']);
  });
});

describe('a payment moved to today', () => {
  test('is still to be paid, for any bill or loan too', () => {
    for (const more of [{}, { debtId: 'loan' }]) {
      const data = start(chequing(100000, { balanceDate: day(5), balanceAt: at(5) }), loan(50000), bill({ ...more, cents: 10000, anchor: day(20) }));
      const today = and(data, ...editRepeat(data, 'pay', { anchor: day(5) }, { today: day(5), now: at(5) }));
      expect(now(today, 5)).toMatchObject({ chq: 100000 });
      expect(now(today, 5).bills.slice(0, 2)).toEqual(['01-05 10000 late', '02-05 10000 due']);
      // Changing the price of one that went out today doesn't ask for it again.
      const out = start(chequing(100000, { balanceDate: day(5), balanceAt: at(5) }), loan(50000), bill({ ...more, cents: 10000, anchor: day(5) }));
      expect(now(and(out, ...editRepeat(out, 'pay', { cents: 12000 }, { today: day(5), now: at(5) })), 5).bills[0]).toBe('01-05 10000 assumed');
    }
  });


  test('is still to be paid', () => {
    const data = start(chequing(100000, { balanceDate: day(5), balanceAt: at(5) }), card(50000, { balanceDate: day(5), balanceAt: at(5) }), cardBill({ cents: 10000, anchor: day(20) }));
    const today = and(data, ...planDebt(data, 'card', { cents: 10000, next: day(5) }, { today: day(5), now: at(5) }));
    expect(now(today, 5)).toMatchObject({ chq: 100000, card: -50000 });
    expect(now(today, 5).bills.slice(0, 2)).toEqual(['01-05 10000 late', '02-05 10000 due']);
  });
});

describe('a payment that is not out yet', () => {
  const moment = (d: number) => ({ today: day(d), now: at(d) });
  const kinds = [{}, { debtId: 'loan' }, { debtId: 'card', merchant: 'card-payment' }];
  const sure = { balanceDate: day(5), balanceAt: at(5) };
  const today = (more: object) => start(chequing(100000, { ...sure, pending: [`pay|${day(5)}`] }), loan(50000, sure), card(50000, sure), bill({ ...more, cents: 10000, anchor: day(5) }));

  test('doesn\'t go out any more once you stop it', () => {
    for (const more of kinds) {
      expect(now(today(more), 5).bills[0]).toBe('01-05 10000 late');
      const data = and(today(more), ...stopRepeat(today(more), 'pay', moment(5)));
      expect(now(data, 5).bills).toEqual([]);
      expect(now(data, 12)).toMatchObject({ chq: 100000, card: -50000, loan: -50000, bills: [] });
    }
  });

  test('moves when you give it another date', () => {
    for (const more of kinds) {
      const data = today(more);
      const moved = and(data, ...(more === kinds[2] ? planDebt(data, 'card', { cents: 10000, next: day(29) }, moment(5)) : editRepeat(data, 'pay', { anchor: day(29) }, moment(5))));
      expect(now(moved, 5).bills[0]).toBe('01-29 10000 due');
      expect(now(moved, 28)).toMatchObject({ chq: 100000 });
    }
  });

  test('has reached the debt when you confirm the account that paid it', () => {
    for (const more of kinds.slice(1)) {
      const data = today(more);
      const before = now(data, 10);
      expect(before).toMatchObject({ chq: 90000, [more === kinds[2] ? 'card' : 'loan']: -40000 });
      const confirmed = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 90000 }], moment(10)));
      expect(now(confirmed, 10)).toEqual(before);
      // Also when you say so before the app would have thought it.
      const soon = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 90000, pending: [] }], moment(6)));
      expect(now(soon, 6)).toMatchObject({ chq: 90000, [more === kinds[2] ? 'card' : 'loan']: -40000 });
    }
  });

  test('stays away between the day you stop and one you paid early', () => {
    const data = start(chequing(100000), bill({ cents: 1000, cadence: 'weekly', anchor: day(5) }));
    const early = paid(data, { due: day(19), cents: 1000, date: day(6) });
    expect(now(early, 13)).toMatchObject({ chq: 97000 });
    expect(now(and(early, ...stopRepeat(early, 'pay', moment(7))), 13)).toMatchObject({ chq: 98000 });
  });
});

describe('a mistake in a bill', () => {
  const moment = (d: number) => ({ today: day(d), now: at(d) });

  test('made today is gone once you correct it today', () => {
    const empty = start(chequing(100000), card(50000), loan(50000));
    const planned = and(empty, ...planDebt(empty, 'card', { cents: 10000, next: day(5) }, moment(5)));
    expect(now(planned, 5)).toMatchObject({ chq: 90000, card: -40000 });
    const [id] = [...planned.recurring.keys()] as [string];
    const moved = and(planned, ...planDebt(planned, 'card', { cents: 10000, next: day(29) }, moment(5)));
    expect(now(moved, 5)).toMatchObject({ chq: 100000, card: -50000 });
    expect(now(moved, 5).bills[0]).toBe('01-29 10000 due');
    const less = and(planned, ...planDebt(planned, 'card', { cents: 4000, next: day(5) }, moment(5)));
    expect(now(less, 5)).toMatchObject({ chq: 96000, card: -46000 });
    expect(now(and(planned, ...stopRepeat(planned, id, moment(5))), 5)).toMatchObject({ chq: 100000, card: -50000, bills: [] });
    // The day after, it went out.
    expect(now(and(planned, ...stopRepeat(planned, id, moment(6))), 6)).toMatchObject({ chq: 90000, card: -40000 });
  });

  test('doesn\'t bring back what already went out today', () => {
    const old = start(chequing(100000), card(50000), cardBill({ cents: 10000, anchor: day(5) }));
    const first = and(old, ...planDebt(old, 'card', { cents: 7000, next: '2031-02-05' }, moment(5)));
    const second = and(first, ...planDebt(first, 'card', { cents: 6000, next: '2031-02-05' }, moment(5)));
    for (const data of [old, first, second]) expect(now(data, 5)).toMatchObject({ chq: 90000, card: -40000 });
  });

  test('in its date: a bill that comes later than expected is still one bill', () => {
    const data = start(chequing(100000), bill({ cents: 10000, anchor: day(3) }));
    expect(now(data, 6)).toMatchObject({ chq: 90000 });
    for (const [d, chq] of [[4, 90000], [5, 90000], [6, 90000], [9, 100000]] as const) {
      const moved = and(data, ...editRepeat(data, 'pay', { anchor: day(d) }, moment(6)));
      expect(now(moved, 6)).toMatchObject({ chq });
      expect(now(moved, 20)).toMatchObject({ chq: 90000 });
    }
    // Unless it was really paid, or the new date is for the next one.
    const known = paid(data, { due: day(3), cents: 10000, date: day(3) });
    expect(now(and(known, ...editRepeat(known, 'pay', { anchor: day(9) }, moment(6))), 6)).toMatchObject({ chq: 90000 });
    expect(now(and(data, ...editRepeat(data, 'pay', { anchor: day(28) }, moment(6))), 6)).toMatchObject({ chq: 90000 });
  });
});

describe('payments that are not out yet', () => {
  test('never add up to more than the debt', () => {
    const weekly = bill({ debtId: 'loan', cents: 10000, cadence: 'weekly', anchor: day(9) });
    const data = start(chequing(100000, { balanceDate: day(16), balanceAt: at(16), pending: [`pay|${day(9)}`, `pay|${day(16)}`] }), loan(15000), weekly);
    expect(now(data, 16).bills).toEqual(['01-09 10000 late', '01-16 5000 late']);
  });
});

describe('statements added out of order', () => {
  test('take what they ask with them', () => {
    const empty = start(chequing(100000), card(100000));
    const february = read(empty, paper({ from: '2031-02-01', to: '2031-02-28', opening: -100000, closing: -100000, minPayment: 7000, dueDate: '2031-03-21' }), 30);
    const both = read(february.data, paper({ from: day(2), to: day(31), opening: -100000, closing: -100000, minPayment: 5000, dueDate: '2031-02-21' }), 31);
    expect(both.data.account.get('card')).toMatchObject({ minPayment: 7000, dueDate: '2031-03-21' });
    const left = and(both.data, ...undoImport(february.review.batch, both.data));
    expect(left.account.get('card')).toMatchObject({ minPayment: 5000, dueDate: '2031-02-21', balanceDate: day(31) });
    const none = and(left, ...undoImport(left.import.get(both.review.batch.id)!, left));
    expect(none.account).toEqual(empty.account);
  });

  test('leave what the others still say, also next to a balance you typed later', () => {
    const typed = start(chequing(100000), card(100000, { last4: undefined, apr: undefined, balanceDate: '2031-02-10' }));
    const february = read(typed, paper({ from: '2031-02-01', to: '2031-02-28', opening: -100000, closing: -100000, apr: 21, minPayment: 7000, dueDate: '2031-03-21' }), 30);
    const both = read(february.data, paper({ from: day(2), to: day(31), opening: -100000, closing: -100000, apr: 20, minPayment: 5000, dueDate: '2031-02-21' }), 31);
    const left = and(both.data, ...undoImport(february.review.batch, both.data));
    expect(left.account.get('card')).toMatchObject({ last4: '1234', apr: 20, minPayment: 5000, balance: -100000, balanceDate: '2031-02-10' });
    const none = and(left, ...undoImport(left.import.get(both.review.batch.id)!, left));
    expect(none.account).toEqual(typed.account);
  });
});
