import { addDays, type ISODate } from '../../src/core/dates';
import {
  type Account,
  applyChanges,
  type BalanceSnapshot,
  type Change,
  emptyData,
  type ImportBatch,
  put,
  type Recurring,
  type Settings,
  type Transaction,
  type VaultData,
} from '../../src/data/model';

/** Made-up money for tests. Friday 2030-11-01 starts a week. */
export const FRIDAY = '2030-11-01';

let n = 0;
const id = (prefix: string) => `${prefix}${++n}`;

export const settings = (more: Partial<Settings> = {}): Change =>
  put('settings', {
    id: 'settings', mode: 'savings', modeSince: FRIDAY, target: addDays(FRIDAY, 83), weeklySavings: 0, cushion: 0, weekStartsOn: 5, snoozed: {}, createdAt: 1, ...more,
  });

export const account = (more: Partial<Account> = {}): Change => {
  const type = more.type ?? 'chequing';
  return put('account', {
    id: 'chq', name: '', bank: 'scotia', type, spendable: type === 'chequing' || type === 'savings' || type === 'cash',
    balance: 120000, balanceDate: FRIDAY, balanceAt: 1000, balanceFrom: 'you', order: 0, createdAt: 1, ...more,
  });
};

export const makeTx = (date: ISODate, cents: number, more: Partial<Transaction> = {}): Transaction => ({
  id: id('t'), accountId: 'chq', date, cents, kind: cents < 0 ? 'expense' : 'income', name: 'Shop', merchant: 'shop', categoryId: 'shopping', categoryBy: 'auto',
  source: 'quick', createdAt: 2000 + n, ...more,
});
export const tx = (date: ISODate, cents: number, more: Partial<Transaction> = {}): Change => put('transaction', makeTx(date, cents, more));

export const makeRepeat = (more: Partial<Recurring> = {}): Recurring => {
  const cents = more.cents ?? 15000;
  return {
    id: 'piano', status: 'confirmed', name: 'Piano', merchant: 'pret zed', accountId: 'chq', categoryId: 'debt', cadence: 'biweekly', anchor: '2030-10-25',
    cents, min: cents, max: cents, from: 'found', createdAt: 1, ...more,
  };
};
export const repeat = (more: Partial<Recurring> = {}): Change => put('recurring', makeRepeat(more));

export const batch = (from: ISODate, to: ISODate, accountId = 'chq'): Change =>
  put('import', {
    id: id('b'), fileHash: id('h'), bank: 'scotia', accountId, from, to, opening: 0, closing: 0, added: 0, duplicates: 0, matched: 0, at: 1, replaced: [], accountBefore: null,
  } satisfies ImportBatch);

export const snapshot = (date: ISODate, cents: number, accountId = 'chq', from: BalanceSnapshot['from'] = 'you'): Change =>
  put('snapshot', { id: `${accountId}:${date}`, accountId, date, cents, from });

export const world = (...changes: Change[]): VaultData => applyChanges(emptyData(), changes);
export const and = (data: VaultData, ...changes: Change[]): VaultData => applyChanges(data, changes);
