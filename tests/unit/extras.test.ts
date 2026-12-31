import { describe, expect, test } from 'vitest';
import { nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { addAccount, addCategory, addRepeat, deleteCategory, editCategory, planCardPayment, quickCash, setBudget, startWith } from '../../src/data/actions';
import { applyChanges, chain, type Change, emptyData, inverse, put, type VaultData } from '../../src/data/model';
import { isEasyPin } from '../../src/core/pin';
import { type BankFile, reviewFiles } from '../../src/sources/ingest';
import type { ParsedStatement } from '../../src/sources/types';
import { account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

const MONDAY = '2030-11-04';
const at = { today: MONDAY, now: 5000 };
const run = (data: VaultData, changes: readonly Change[]) => applyChanges(data, changes);

describe('undo', () => {
  test('puts back what was changed, added or removed', () => {
    const before = world(settings(), account(), tx(MONDAY, -100, { id: 'a' }), tx(MONDAY, -200, { id: 'b' }));
    const changes: Change[] = [tx(MONDAY, -999, { id: 'a' }), { kind: 'transaction', id: 'b', value: null }, tx(MONDAY, -300, { id: 'c' })];
    const after = run(before, changes);
    expect(after.transaction.size).toBe(2);
    expect(run(after, inverse(before, changes))).toEqual(before);
  });

  test('the same record changed twice goes back to how it was first', () => {
    const before = world(tx(MONDAY, -100, { id: 'a' }));
    const changes = [tx(MONDAY, -200, { id: 'a' }), tx(MONDAY, -300, { id: 'a' })];
    expect(run(run(before, changes), inverse(before, changes))).toEqual(before);
  });
});

describe('a card that nobody plans to pay', () => {
  const card = account({ id: 'card', type: 'card', balance: -180000, carried: 180000, order: 1 });
  const ids = (data: VaultData) => nudges(data, summarize(data, MONDAY), 5000).map((nudge) => nudge.id);
  const calm = settings({ checkedWeek: FRIDAY, lastBackupAt: 5000 });

  test('is brought up, until a payment is planned', () => {
    const data = world(calm, account(), card, batch('2030-10-01', '2030-10-31'));
    expect(ids(data)).toEqual(['card-bill']);
    const planned = run(data, planCardPayment(data, 'card', { cents: 9000, next: '2030-11-27' }, at));
    expect(ids(planned)).toEqual([]);
    expect(summarize(planned, MONDAY).repeats).toMatchObject([{ cents: 9000, next: '2030-11-27', repeat: { merchant: 'card-payment', debtId: 'card', accountId: 'chq', cadence: 'monthly', categoryId: 'debt' } }]);
    // The payment brings the card down and is not spending.
    expect(summarize(planned, '2030-11-28').accounts[1]!.balance).toBe(-171000);
  });

  test('a paid off card is left alone', () => {
    expect(ids(world(calm, account(), account({ id: 'card', type: 'card', balance: 0, carried: 0, order: 1 }), batch('2030-10-01', '2030-10-31')))).toEqual([]);
  });

  test('planning it again changes the same bill', () => {
    const data = world(calm, account(), card);
    const once = run(data, planCardPayment(data, 'card', { cents: 9000, next: '2030-11-27' }, at));
    const twice = run(once, planCardPayment(once, 'card', { cents: 12000, next: '2030-11-30' }, at));
    expect([...twice.recurring.values()]).toMatchObject([{ cents: 12000, anchor: '2030-11-30', day: 31 }]);
  });
});

describe('cash without a wallet', () => {
  test('the first cash purchase makes the wallet', () => {
    const data = world(settings(), account());
    const after = run(data, quickCash(data, { cents: 700, categoryId: 'eating', date: MONDAY }, at));
    const wallet = [...after.account.values()].find(({ type }) => type === 'cash')!;
    expect(wallet).toMatchObject({ balance: 0, spendable: true });
    expect([...after.transaction.values()]).toMatchObject([{ cents: -700, accountId: wallet.id }]);
    // Cash nobody knew about: it counts as spent, but the money in the bank is still there.
    expect(summarize(after, MONDAY)).toMatchObject({ money: { available: 120000 }, week: { spent: 700 } });
    expect(run(after, quickCash(after, { cents: 500, categoryId: 'fun', date: MONDAY }, at)).account.size).toBe(2);
  });
});

describe('your own categories', () => {
  test('add, rename, and delete without losing anything', () => {
    const data = world(settings(), account(), tx(MONDAY, -100, { id: 'a' }), repeat());
    const added = run(data, addCategory(data, { name: 'Pets', icon: 'paw' }, 'pets'));
    expect(added.category.get('pets')).toEqual({ id: 'pets', name: 'Pets', icon: 'paw', order: 100 });
    const renamed = run(added, editCategory(added, 'pets', { name: 'Animals' }));
    expect(renamed.category.get('pets')!.name).toBe('Animals');
    const used = run(run(renamed, setBudget(renamed, 'pets', 5000, 'month', 1)), [
      tx(MONDAY, -100, { id: 'a', categoryId: 'pets' }),
      repeat({ categoryId: 'pets' }),
      put('rule', { id: 'r', merchant: 'zoo', categoryId: 'pets', createdAt: 1 }),
    ]);
    const gone = run(used, deleteCategory(used, 'pets'));
    expect(gone.category.size).toBe(0);
    expect(gone.budget.size).toBe(0);
    expect(gone.rule.size).toBe(0);
    expect(gone.transaction.get('a')!.categoryId).toBe('other');
    expect(gone.recurring.get('piano')!.categoryId).toBe('other');
  });
});

describe('several statements at once', () => {
  const reviewAll = (files: { hash: string; statement: ParsedStatement }[], data: VaultData, options: { at: number }) =>
    reviewFiles(files.map((file): BankFile => ({ key: file.hash, newAccount: `new-${file.hash}`, ...file })), data, options).map(({ review }) => review!);
  const month = (from: string, to: string, opening: number, cents: number): ParsedStatement => ({
    bank: 'scotia', type: 'chequing', last4: '1111', from, to, opening, closing: opening + cents, offBy: 0,
    lines: [{ date: from, type: 'Achat', text: `Xpos Boutique Zed Magog QCCA`, cents }],
  });

  test('are reviewed oldest first, each knowing the ones before', () => {
    const files = [
      { hash: 'nov', statement: month('2030-11-01', '2030-11-30', 90000, -2000) },
      { hash: 'oct', statement: month('2030-10-01', '2030-10-31', 100000, -10000) },
      { hash: 'nov2', statement: month('2030-11-01', '2030-11-30', 90000, -2000) },
    ];
    const reviews = reviewAll(files, emptyData(), { at: 5000 });
    expect(reviews.map((r) => [r.batch.fileHash, r.accountIsNew, r.added, r.known])).toEqual([['oct', true, 1, 0], ['nov', false, 1, 0], ['nov2', false, 0, 1]]);
    const after = run(emptyData(), reviews.flatMap((r) => r.changes));
    expect(after.account.size).toBe(1);
    expect([...after.account.values()][0]!.balance).toBe(88000);
  });

  test('the same month downloaded twice is recognized, even when the file itself differs', () => {
    const first = reviewAll([{ hash: 'a', statement: month('2030-10-01', '2030-10-31', 100000, -10000) }], emptyData(), { at: 5000 });
    const data = run(emptyData(), first[0]!.changes);
    const [again] = reviewAll([{ hash: 'b', statement: month('2030-10-01', '2030-10-31', 100000, -10000) }], data, { at: 9000 });
    expect(again!.alreadyImported?.fileHash).toBe('a');
    const extra = month('2030-10-01', '2030-10-31', 100000, -10000);
    extra.lines.push({ date: '2030-10-09', type: 'Achat', text: 'Xpos Autre Magog QCCA', cents: -500 });
    expect(reviewAll([{ hash: 'c', statement: extra }], data, { at: 9000 })[0]!.alreadyImported).toBeNull();
  });
});

test('a bill made from a purchase knows the shop, so the next one is recognized even when the amount moves', () => {
  const data = world(settings(), account(), tx('2030-10-05', -5000, { id: 'a', merchant: 'gym zed' }), tx(MONDAY, -6000, { id: 'b', merchant: 'gym zed' }), tx(MONDAY, -5000, { id: 'c', merchant: 'zed' }));
  const after = run(data, addRepeat(data, { name: 'Gym Zed', cents: 5000, cadence: 'monthly', anchor: '2030-10-05', categoryId: 'health', merchant: 'gym zed' }, at));
  expect([...summarize(after, MONDAY).links.keys()].sort()).toEqual(['a', 'b']);
});

describe('PINs anyone would try first', () => {
  test('repeated and counting digits are refused', () => {
    for (const pin of ['000000', '777777', '123456', '654321', '012345', '890123', '109876', '121212', '123123']) expect(isEasyPin(pin), pin).toBe(true);
    for (const pin of ['112358', '204863', '123457', '901274']) expect(isEasyPin(pin), pin).toBe(false);
  });
});

test('chained actions each see what the one before did', () => {
  const data = world(settings());
  const changes = chain(
    data,
    (d) => addAccount(d, { bank: 'scotia', type: 'card', cents: -50000 }, at),
    (d) => planCardPayment(d, [...d.account.keys()][0]!, { cents: 5000, next: '2030-11-20' }, at),
  );
  const after = run(data, changes);
  expect([...after.recurring.values()][0]!.debtId).toBe([...after.account.keys()][0]);
});

describe('first setup', () => {
  const rows = [
    { bank: 'scotia', type: 'chequing', cents: 120000 },
    { bank: 'scotia', type: 'card', cents: -50000, payment: 6000, next: '2030-11-20' },
    { bank: 'wealthsimple', type: 'tfsa', cents: 300000 },
  ] as const;

  test('adds the accounts in order, sets the card payment aside and counts the balances as checked', () => {
    const after = run(world(settings()), startWith(world(settings()), rows, at));
    const accounts = [...after.account.values()].sort((a, b) => a.order - b.order);
    expect(accounts.map(({ type }) => type)).toEqual(['chequing', 'card', 'tfsa']);
    const [bill] = [...after.recurring.values()];
    expect([bill!.debtId, bill!.accountId, bill!.cents, bill!.anchor]).toEqual([accounts[1]!.id, accounts[0]!.id, 6000, '2030-11-20']);
    expect(after.settings.get('settings')!.checkedWeek).toBe(summarize(after, at.today).week.start);
    expect(nudges(after, summarize(after, at.today), at.now).map(({ id }) => id)).toEqual(['import']);
  });

  test('a card that is paid off needs no payment', () => {
    const after = run(world(settings()), startWith(world(settings()), [{ bank: 'bmo', type: 'card', cents: 0, payment: 6000, next: '2030-11-20' }], at));
    expect([after.account.size, after.recurring.size]).toEqual([1, 0]);
  });
});
