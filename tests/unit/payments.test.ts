import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { addDays } from '../../src/core/dates';
import { type AccountView, summarize, type Summary } from '../../src/core/summary';
import { addLoan, addRepeat, deleteTransaction, editTransaction, payBill, planCardPayment, setBalances, startWith } from '../../src/data/actions';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedStatement } from '../../src/sources/types';
import { and, account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

/** Friday 2030-11-22. A payment has one state, and both accounts, the week and the calendar agree on it. */
const TODAY = '2030-11-22';
const at = (today: string, hour = 9) => ({ today, now: new Date(`${today}T${String(hour).padStart(2, '0')}:00:00`).getTime() });
const four = settings({ target: '2030-12-19' });
const viewOf = (summary: Summary, id: string): AccountView => summary.accounts.find((view) => view.account.id === id)!;
const billOf = (summary: Summary, due: string) => summary.bills.find((bill) => bill.due === due);

const loan = (more = {}) => account({ id: 'loan', type: 'loan', balance: -80000, balanceDate: FRIDAY, apr: 0, spendable: false, order: 3, ...more });
const loanBill = (more = {}) => repeat({ id: 'pay-loan', name: 'Loan', merchant: undefined, debtId: 'loan', cadence: 'monthly', anchor: TODAY, cents: 40000, from: 'you', ...more });
const card = (id: string, owed: number, more = {}) => account({ id, type: 'card', balance: -owed, carried: owed, spendable: false, order: 1, ...more });
const cardBill = (id: string, debtId: string, more = {}) => repeat({ id, name: '', merchant: 'card-payment', debtId, cadence: 'monthly', cents: 10000, from: 'you', ...more });

describe('a payment you said is not out yet', () => {
  const start = world(four, account({ balance: 30000, balanceDate: '2030-11-15' }), loan(), loanBill());
  const after = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 30000, pending: [`pay-loan|${TODAY}`] }], at(TODAY)));

  test('is still due: the bank shows what you typed and the debt has not moved', () => {
    const summary = summarize(after, TODAY);
    expect(viewOf(summary, 'chq').balance).toBe(30000);
    expect(viewOf(summary, 'loan').balance).toBe(-80000);
    expect(billOf(summary, TODAY)).toMatchObject({ status: 'late', cents: 40000 });
    expect(summary.week).toMatchObject({ safe: 0, short: { date: TODAY, cents: 10000 } });
  });

  test('counts as gone after a few days, on both sides at once', () => {
    const summary = summarize(after, '2030-11-26');
    expect(viewOf(summary, 'chq').balance).toBe(-10000);
    expect(viewOf(summary, 'loan').balance).toBe(-40000);
    expect(billOf(summary, TODAY)).toMatchObject({ status: 'assumed' });
  });

  test('leaves no "not tracked" money behind once it goes out', () => {
    const out = and(after, ...setBalances(after, [{ accountId: 'chq', cents: -10000 }], at('2030-11-23')));
    expect([...out.transaction.values()]).toEqual([]);
    const still = and(after, ...setBalances(after, [{ accountId: 'chq', cents: 30000, pending: [`pay-loan|${TODAY}`] }], at('2030-11-23')));
    expect([...still.transaction.values()]).toEqual([]);
    expect(billOf(summarize(still, '2030-11-23'), TODAY)).toMatchObject({ status: 'late' });
  });

  test('typing the card in the same go does not turn its payment into new purchases', () => {
    const data = world(four, account({ balance: 70000, balanceDate: '2030-11-15' }), card('card', 50000, { balanceDate: '2030-11-15' }), cardBill('pay', 'card', { anchor: TODAY }));
    const entries = [{ accountId: 'chq', cents: 70000, pending: [`pay|${TODAY}`] }, { accountId: 'card', cents: -50000 }];
    const typed = and(data, ...setBalances(data, entries, at(TODAY)));
    expect([...typed.transaction.values()]).toEqual([]);
    expect(viewOf(summarize(typed, TODAY), 'card').card).toEqual({ owed: 50000, carried: 50000, fresh: 0 });
  });
});

describe('a payment that is not on the statement', () => {
  test('lowers no debt', () => {
    const data = world(four, account({ balance: 30000, balanceDate: '2030-11-30', balanceFrom: 'statement' }), batch('2030-11-01', '2030-11-30'), loan(), loanBill());
    const summary = summarize(data, '2030-12-02');
    expect(viewOf(summary, 'loan').balance).toBe(-80000);
    expect(viewOf(summary, 'chq').balance).toBe(30000);
  });

  test('of the card is not taken from the bank account either', () => {
    const data = world(
      four, account({ balance: 30000, balanceDate: FRIDAY }), card('card', 50000, { balanceDate: '2030-12-01', balanceFrom: 'statement' }),
      batch('2030-11-02', '2030-12-01', 'card'), cardBill('pay', 'card', { anchor: TODAY }),
    );
    expect(viewOf(summarize(data, '2030-12-02'), 'chq').balance).toBe(30000);
  });

  test('in the last days of it is still coming, for the debt too', () => {
    const data = world(four, account({ balance: 50000, balanceDate: '2030-11-23', balanceFrom: 'statement' }), batch('2030-11-01', '2030-11-23'), loan(), loanBill());
    const summary = summarize(data, '2030-11-24');
    expect(viewOf(summary, 'chq').balance).toBe(10000);
    expect(viewOf(summary, 'loan').balance).toBe(-40000);
  });
});

test('a payment on the card statement is proof, also when you typed the bank balance after it', () => {
  const data = world(
    four, account({ balance: 30000, balanceDate: '2030-11-24' }), card('card', 40000, { balanceDate: '2030-11-23', balanceFrom: 'statement' }), cardBill('pay', 'card', { anchor: TODAY }),
    tx(TODAY, 10000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'statement' }),
  );
  const summary = summarize(data, '2030-11-24');
  expect(billOf(summary, TODAY)).toMatchObject({ status: 'paid', cents: 10000 });
  expect(viewOf(summary, 'chq').balance).toBe(30000);
});

describe('"next payment: today"', () => {
  const due = (data: ReturnType<typeof world>) => summarize(data, TODAY);

  test('means it is not out of the balance you just typed', () => {
    const data = world(four, account({ balance: 30000, balanceDate: TODAY }));
    const plain = and(data, ...addRepeat(data, { name: 'Piano', cents: 40000, cadence: 'monthly', anchor: TODAY, categoryId: 'debt' }, at(TODAY)));
    expect(due(plain)).toMatchObject({ week: { safe: 0, short: { cents: 10000 } } });
    const loaned = and(data, ...addLoan(data, { name: 'Loan', bank: 'bmo', owed: 80000, payment: 40000, cadence: 'monthly', next: TODAY }, at(TODAY)));
    expect(due(loaned)).toMatchObject({ week: { safe: 0, short: { cents: 10000 } }, accounts: [{ balance: 30000 }, { balance: -80000 }] });
  });

  test('counts in the first setup too', () => {
    const data = world(four);
    const rows = [
      { bank: 'scotia', type: 'chequing', cents: 30000 },
      { bank: 'scotia', type: 'card', cents: -80000, payment: 40000, next: TODAY },
    ] as const;
    expect(due(and(data, ...startWith(data, rows, at(TODAY))))).toMatchObject({ week: { safe: 0, short: { cents: 10000 } }, money: { owed: 80000 } });
  });

  test('changes nothing for a balance from before', () => {
    const data = world(four, account({ balance: 30000, balanceDate: '2030-11-20' }));
    const after = and(data, ...addRepeat(data, { name: 'Piano', cents: 10000, cadence: 'monthly', anchor: TODAY, categoryId: 'debt' }, at(TODAY)));
    expect(viewOf(due(after), 'chq').balance).toBe(20000);
  });
});

describe('two cards at the same bank', () => {
  const both = world(four, account({ balance: 50000, balanceDate: '2030-11-15' }), card('a', 0), card('b', 50000, { order: 2 }), cardBill('pay-b', 'b', { anchor: TODAY }));
  const paid = (more = {}) => tx('2030-11-19', -10000, { kind: 'transfer', merchant: 'card-payment', source: 'statement', ...more });

  test('a payment goes to the card whose bill it is', () => {
    for (const more of [{ recurringId: 'pay-b' }, {}]) {
      const summary = summarize(and(both, paid(more)), '2030-11-19');
      expect(viewOf(summary, 'a').card!.owed).toBe(0);
      expect(viewOf(summary, 'b').card).toEqual({ owed: 40000, carried: 40000, fresh: 0 });
      expect(summary.money.available).toBe(40000);
    }
  });

  test('each bill takes its own payment', () => {
    const data = and(both, cardBill('pay-a', 'a', { anchor: '2030-11-20', cents: 6000 }), paid(), paid({ cents: -6000, date: '2030-11-21' }));
    const { links, txs, bills } = summarize(data, TODAY);
    expect(txs.map(({ id, cents }) => [links.get(id), cents])).toEqual([['pay-a', -6000], ['pay-b', -10000]]);
    expect(bills.find(({ due }) => due === TODAY)).toMatchObject({ status: 'paid', cents: 10000 });
  });
});

describe('changing a planned payment', () => {
  const NOV_19 = '2030-11-19';
  const accountsOf = (data: ReturnType<typeof world>, today: string) => summarize(data, today).accounts.map(({ balance, card: state }) => ({ balance, state }));
  const start = (more = {}) => world(four, account({ balance: 100000 }), card('card', 60000, { carried: 50000 }), cardBill('pay', 'card', { cents: 15000, anchor: '2030-11-05', ...more }));
  const paid = [tx('2030-11-05', -15000, { kind: 'transfer', merchant: 'card-payment', source: 'statement' }), tx('2030-11-05', 15000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'statement' })];

  test('leaves the ones already made alone', () => {
    const data = and(start(), ...paid);
    const lower = and(data, ...planCardPayment(data, 'card', { cents: 10000, next: '2030-12-05' }, at(NOV_19)));
    expect(viewOf(summarize(lower, NOV_19), 'card').card).toEqual({ owed: 45000, carried: 35000, fresh: 10000 });
    expect(summarize(lower, NOV_19).money.available).toBe(75000);
    expect(billOf(summarize(lower, NOV_19), '2030-12-05')).toMatchObject({ cents: 10000 });
  });

  test('leaves the ones that should be out by now alone, also on another day', () => {
    const data = start();
    for (const next of ['2030-12-05', '2030-12-20']) {
      const after = and(data, ...planCardPayment(data, 'card', { cents: 10000, next }, at(NOV_19)));
      expect(accountsOf(after, NOV_19)).toEqual(accountsOf(data, NOV_19));
      expect(summarize(after, NOV_19).repeats[0]!.next).toBe(next);
    }
  });

  test('works the same after several changes, the last one wins', () => {
    let data = start();
    for (const cents of [10000, 40000, 20000]) data = and(data, ...planCardPayment(data, 'card', { cents, next: '2030-12-05' }, at(NOV_19)));
    expect(accountsOf(data, NOV_19)).toEqual(accountsOf(start(), NOV_19));
    data = and(data, ...planCardPayment(data, 'card', { cents: 5000, next: '2031-01-05' }, at('2030-12-10')));
    const { accounts } = summarize(data, '2031-01-06');
    expect(accounts[1]!.card).toEqual({ owed: 60000 - 15000 - 20000 - 5000, carried: 10000, fresh: 10000 });
  });

  test('is exact: what you pay on top covers new purchases', () => {
    // The minimum moves a little every month, so there a few dollars more are still the bill.
    const more = [tx('2030-11-05', -16500, { kind: 'transfer', merchant: 'card-payment', source: 'statement' })];
    expect(viewOf(summarize(and(start(), ...more), NOV_19), 'card').card).toEqual({ owed: 43500, carried: 35000, fresh: 8500 });
    expect(viewOf(summarize(and(start({ from: 'statement' }), ...more), NOV_19), 'card').card).toEqual({ owed: 43500, carried: 33500, fresh: 10000 });
  });
});

test('a balance typed long after a late payment holds it', () => {
  const data = world(four, account({ balance: 30000, balanceDate: TODAY, pending: [`pay-loan|${TODAY}`] }), loan(), loanBill());
  const later = addDays(TODAY, 10);
  const after = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 5000 }], at(later)));
  expect([...after.transaction.values()]).toMatchObject([{ cents: 5000 - (30000 - 40000) }]);
  expect(viewOf(summarize(after, later), 'loan').balance).toBe(-40000);
});

describe('"I already paid it"', () => {
  const NOV_19 = '2030-11-19';
  const start = world(four, account({ balance: 100000, balanceDate: '2030-11-15' }), card('card', 50000, { balanceDate: '2030-11-15' }), cardBill('pay', 'card', { anchor: '2030-12-05' }), repeat({ id: 'power', name: 'Power', merchant: 'power zed', cadence: 'monthly', anchor: TODAY, cents: 10000 }));
  const early = (data: ReturnType<typeof world>, repeatId: string, due: string, more = {}) => and(data, ...payBill(data, { repeatId, due, cents: 10000, date: NOV_19, inBalance: false, ...more }, at(NOV_19, 12).now));

  test('takes that date, not the closest one', () => {
    // 16 days early: closer to November 5 than to December 5.
    const paid = early(start, 'pay', '2030-12-05');
    const summary = summarize(paid, NOV_19);
    expect(viewOf(summary, 'chq').balance).toBe(90000);
    expect(viewOf(summary, 'card').card).toEqual({ owed: 40000, carried: 40000, fresh: 0 });
    expect(summary.repeats.find(({ repeat: { id } }) => id === 'pay')!.next).toBe('2031-01-05');
    expect(summarize(paid, '2030-12-06').accounts.map(({ balance }) => balance)).toEqual([80000, -40000]);
    expect(summary.week.spent).toBe(0);
  });

  test('already gone from the balance you typed: it explains the "not tracked" money', () => {
    const typed = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 88000 }], at(NOV_19)));
    expect(summarize(typed, NOV_19).week.spent).toBe(12000);
    const paid = early(typed, 'power', TODAY, { inBalance: true });
    expect(viewOf(summarize(paid, NOV_19), 'chq').balance).toBe(88000);
    expect(summarize(paid, NOV_19).week.spent).toBe(2000);
    // For the card it was moved, not spent, and explains it just as well.
    const card = early(typed, 'pay', '2030-12-05', { inBalance: true });
    expect(summarize(card, NOV_19).week.spent).toBe(2000);
    expect(viewOf(summarize(card, NOV_19), 'chq').balance).toBe(88000);
  });

  test('not in the balance yet: it comes off it', () => {
    const typed = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 100000 }], at(NOV_19)));
    expect(viewOf(summarize(early(typed, 'power', TODAY), NOV_19), 'chq').balance).toBe(90000);
  });

  test('one you had said was not out yet stops waiting', () => {
    const data = world(four, account({ balance: 30000, balanceDate: TODAY, pending: [`pay-loan|${TODAY}`] }), loan({ balanceDate: TODAY }), loanBill());
    const paid = and(data, ...payBill(data, { repeatId: 'pay-loan', due: TODAY, cents: 40000, date: TODAY, inBalance: false }, at(TODAY, 12).now));
    const summary = summarize(paid, TODAY);
    expect(viewOf(summary, 'chq').balance).toBe(-10000);
    expect(viewOf(summary, 'loan').balance).toBe(-40000);
    expect(billOf(summary, TODAY)).toMatchObject({ status: 'paid' });
  });

  test('never makes or loses a cent, and taking it back changes nothing', () => {
    fc.assert(
      fc.property(fc.constantFrom('pay', 'power'), fc.integer({ min: 0, max: 6 }), fc.boolean(), fc.integer({ min: 0, max: 100000 }), (id, wait, inBalance, typed) => {
        const today = addDays('2030-11-15', wait);
        const data = and(start, ...setBalances(start, [{ accountId: 'chq', cents: typed }], at(today)));
        const before = summarize(data, today);
        const due = before.bills.find((bill) => bill.repeat.id === id)!;
        const paid = and(data, ...payBill(data, { repeatId: id, due: due.due, cents: due.cents, date: today, inBalance }, at(today, 12).now));
        const after = summarize(paid, today);
        const toPay = (summary: Summary) => summary.bills.filter(({ status }) => status === 'due').reduce((total, { cents }) => total + cents, 0);
        expect(toPay(before) - toPay(after)).toBe(due.cents);
        expect(before.money.available - after.money.available).toBe(inBalance ? 0 : due.cents);
        expect(viewOf(after, 'card').balance - viewOf(before, 'card').balance).toBe(id === 'pay' ? due.cents : 0);
        const tx = [...paid.transaction.values()].find((other) => other.recurringId)!;
        if (!inBalance) expect(summarize(and(paid, ...deleteTransaction(paid, tx.id)), today).week).toEqual(before.week);
      }),
      { numRuns: 80 },
    );
  });

  test('picking another bill for it by hand forgets the date', () => {
    const paid = early(start, 'power', TODAY);
    const [id] = [...paid.transaction.keys()];
    expect(and(paid, ...editTransaction(paid, id!, { recurringId: undefined })).transaction.get(id!)!.due).toBeUndefined();
  });

  describe('when the statement comes', () => {
    const line = (date: string, cents: number, text: string, type = 'Paiement div.') => ({ date, cents, text, type });
    const statement = (lines: ReturnType<typeof line>[], more = {}): ParsedStatement => ({ bank: 'scotia', type: 'chequing', from: '2030-11-01', to: '2030-11-20', opening: 100000, closing: 100000 + lines.reduce((total, { cents }) => total + cents, 0), offBy: 0, lines, ...more });
    const load = (data: ReturnType<typeof world>, parsed: ParsedStatement, hash = 'h') => {
      const review = reviewStatement(parsed, data, { hash, at: at('2030-11-21').now });
      return { review, data: and(data, ...saveReview(review)) };
    };

    test('its line takes the place of yours, also when the amount moved a little', () => {
      const typed = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 90000 }], at(NOV_19)));
      const paid = early(typed, 'power', TODAY, { inBalance: true });
      const { review, data } = load(paid, statement([line('2030-11-20', -10100, 'Power Zed')]));
      expect(review).toMatchObject({ matched: 1, added: 0, lines: [{ typed: -10000 }] });
      expect([...data.transaction.values()]).toMatchObject([{ cents: -10100, recurringId: 'power', due: TODAY, source: 'statement' }]);
      const summary = summarize(data, '2030-11-23');
      expect(viewOf(summary, 'chq').balance).toBe(89900);
      expect(billOf(summary, TODAY)).toMatchObject({ status: 'paid', cents: 10100 });
    });

    test('taking it out again brings yours back', () => {
      const paid = early(start, 'power', TODAY);
      const { review, data } = load(paid, statement([line('2030-11-20', -10100, 'Power Zed')]));
      const back = and(data, ...undoImport(review.batch, data));
      expect([...back.transaction.values()]).toEqual([...paid.transaction.values()]);
      expect(summarize(back, NOV_19).accounts).toEqual(summarize(paid, NOV_19).accounts);
    });

    test('a weekly bill keeps last week\'s payment apart from the one you made early', () => {
      const weekly = and(start, repeat({ id: 'gym', name: 'Gym', merchant: 'gym zed', cadence: 'weekly', anchor: '2030-11-15', cents: 2000 }));
      const paid = and(weekly, ...payBill(weekly, { repeatId: 'gym', due: TODAY, cents: 2000, date: NOV_19, inBalance: false }, at(NOV_19, 12).now));
      // Last week's went out a day late, and this statement ends before the early one.
      const { review } = load(paid, statement([line('2030-11-16', -2000, 'Gym Zed')], { to: '2030-11-17' }));
      expect(review).toMatchObject({ matched: 0, added: 1 });
    });

    test('another purchase of about that price is not it', () => {
      const { review } = load(early(start, 'power', TODAY), statement([line('2030-11-20', -10300, 'Xpos Boutique Zed Magog QCCA', 'Achat point de vente')]));
      expect(review).toMatchObject({ matched: 0, added: 1 });
    });

    test('a card payment counts once, whichever statement comes first', () => {
      const paid = early(start, 'pay', '2030-12-05');
      const bank = statement([line('2030-11-20', -10050, '', 'Pment Crt Cr./LDC')]);
      const onCard = statement([line('2030-11-20', 10050, 'SCOTIABANK TRANSIT 10001 MAGOG PQ', '')], { type: 'card', opening: -50000, closing: -39950 });
      for (const order of [[bank, onCard], [onCard, bank]]) {
        const data = order.reduce((state, parsed, i) => load(state, parsed, `h${i}`).data, paid);
        const { accounts, links } = summarize(data, '2030-11-21');
        expect(accounts.map(({ balance }) => balance)).toEqual([89950, -39950]);
        expect(links.size).toBe(1);
      }
      expect(summarize(load(paid, onCard).data, '2030-11-21').accounts.map(({ balance }) => balance)).toEqual([90000, -39950]);
    });
  });
});
