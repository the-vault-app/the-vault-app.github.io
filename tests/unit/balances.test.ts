import { describe, expect, test } from 'vitest';
import { balanceOf, cardState, loanNow } from '../../src/core/balances';
import type { Account, Transaction } from '../../src/data/model';

const account = (more: Partial<Account> = {}): Account => ({
  id: 'chq', name: 'Chequing', bank: 'scotia', type: 'chequing', spendable: true,
  balance: 50000, balanceDate: '2030-11-10', balanceAt: 1000, balanceFrom: 'you', order: 0, createdAt: 1, ...more,
});
let n = 0;
const tx = (date: string, cents: number, more: Partial<Transaction> = {}): Transaction => ({
  id: `t${++n}`, accountId: 'chq', date, cents, kind: 'expense', name: 'x', merchant: 'x', categoryId: 'other', categoryBy: 'auto', source: 'quick', createdAt: 2000, ...more,
});

describe('balance now', () => {
  test('adds only what happened after the known balance', () => {
    expect(balanceOf(account(), [tx('2030-11-09', -999), tx('2030-11-11', -2000), tx('2030-11-12', 500)])).toBe(48500);
  });

  test('on the same day, a quick add counts only if it came after the balance was typed', () => {
    expect(balanceOf(account(), [tx('2030-11-10', -700, { createdAt: 500 })])).toBe(50000);
    expect(balanceOf(account(), [tx('2030-11-10', -700, { createdAt: 1500 })])).toBe(49300);
  });

  test('a statement balance already contains its last day', () => {
    expect(balanceOf(account({ balanceFrom: 'statement' }), [tx('2030-11-10', -700, { createdAt: 1500, source: 'statement' })])).toBe(50000);
  });

  test('a purchase you added just before a statement ended, but not on it yet, still counts', () => {
    const bank = account({ balanceFrom: 'statement' });
    expect(balanceOf(bank, [tx('2030-11-08', -700)])).toBe(49300);
    expect(balanceOf(bank, [tx('2030-11-08', -700, { source: 'statement' })])).toBe(50000);
    // After five days it would have shown up.
    expect(balanceOf(bank, [tx('2030-11-05', -700)])).toBe(50000);
  });

  test('other accounts are ignored', () => {
    expect(balanceOf(account(), [tx('2030-11-11', -2000, { accountId: 'else' })])).toBe(50000);
  });
});

describe('credit card', () => {
  const card = account({ id: 'card', type: 'card', spendable: false, balance: -150000, carried: 150000 });
  const on = (date: string, cents: number, more: Partial<Transaction> = {}) => tx(date, cents, { accountId: 'card', ...more });

  test('old debt and new purchases are kept apart', () => {
    expect(cardState(card, [on('2030-11-12', -4000)])).toEqual({ owed: 154000, carried: 150000, fresh: 4000 });
  });

  test('the monthly payment brings down the old debt, not the new purchases', () => {
    const paid = on('2030-11-15', 8000, { kind: 'transfer' });
    expect(cardState(card, [on('2030-11-12', -4000), paid], { plannedPayments: new Map([[paid.id, 8000]]) })).toEqual({ owed: 146000, carried: 142000, fresh: 4000 });
  });

  test('anything paid on top covers new purchases first', () => {
    const extra = on('2030-11-15', 10000, { kind: 'transfer' });
    expect(cardState(card, [on('2030-11-12', -4000), extra])).toEqual({ owed: 144000, carried: 144000, fresh: 0 });
  });

  test('interest joins the old debt, a refund lowers new purchases', () => {
    expect(cardState(card, [on('2030-11-12', -4000), on('2030-11-13', 1500), on('2030-11-30', -2700, { merchant: 'interest' })])).toEqual({ owed: 155200, carried: 152700, fresh: 2500 });
  });

  test('a card paid off in full has nothing left, and can go above zero', () => {
    expect(cardState(card, [on('2030-11-15', 151000, { kind: 'transfer' })])).toEqual({ owed: -1000, carried: 0, fresh: -1000 });
  });
});

test('a loan goes down with each payment and up with interest', () => {
  const loan = account({ id: 'loan', type: 'loan', balance: -500000, apr: 6, spendable: false });
  // 500000 + 20 days of interest (1644) - 10000, then 491644 + 31 days (2505) - 10000
  expect(loanNow(loan, [{ date: '2030-11-30', cents: 10000 }])).toBe(-491644);
  expect(loanNow(loan, [{ date: '2030-11-30', cents: 10000 }, { date: '2030-12-31', cents: 10000 }])).toBe(-484149);
  expect(loanNow(account({ type: 'loan', balance: -5000, apr: 6 }), [{ date: '2030-11-30', cents: 10000 }])).toBe(0);
});

test('a loan paid every 2 weeks gets 2 weeks of interest each time, not a month', () => {
  const loan = account({ id: 'loan', type: 'loan', balance: -500000, apr: 12, spendable: false });
  // 500000 + 2301 - 10000, then 492301 + 2266 - 10000
  expect(loanNow(loan, [{ date: '2030-11-24', cents: 10000 }, { date: '2030-12-08', cents: 10000 }])).toBe(-484567);
});
