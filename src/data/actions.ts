import { fromBank, gapEnd, goalSides, isAfterBalance, paidByGoal, shrinkGap, walletState } from '../core/balances';
import { addDays, addMonths, diffDays, type ISODate, isMonthEnd, maxDate, minDate, todayISO, weekStartOf } from '../core/dates';
import { goalViews, refit } from '../core/goals';
import { isOperation } from '../core/merchants';
import { type Cents, sum } from '../core/money';
import { type Bill, openAccounts, type PaidFrom, payerIn, waitingIn } from '../core/payments';
import { changeFrom, duesOf, firstDue, hasDates, onDay, type RepeatSuggestion, termsUntil } from '../core/repeats';
import { type Cadence, cadenceDays, CADENCES, nextOccurrence, type Schedule } from '../core/schedule';
import { freshSettings } from '../core/settings';
import { type AccountView, summarize, type Unproven } from '../core/summary';
import {
  type Account,
  type AccountType,
  applyChanges,
  type BalanceSnapshot,
  type BankId,
  type Budget,
  type Category,
  chain,
  type Change,
  drop,
  type Explained,
  type Goal,
  type GoalLink,
  type Id,
  type IncomeType,
  type ImportBatch,
  newId,
  type Pay,
  put,
  type PutMove,
  type Recurring,
  type Settings,
  type Transaction,
  type VaultData,
} from './model';

/** Every button in the app ends up here: data in, list of changes out. Nothing is saved until the vault commits them. */

export interface Moment {
  today: ISODate;
  now: number;
}

const settingsOf = (data: VaultData, today: ISODate): Settings => data.settings.get('settings') ?? freshSettings(today);

// --- Accounts ----------------------------------------------------------------

export interface AccountDraft {
  bank: BankId;
  type: AccountType;
  /** Debts are negative. */
  cents: Cents;
  name?: string | undefined;
  apr?: number | undefined;
}

const spendableTypes: readonly AccountType[] = ['chequing', 'savings', 'cash'];

function newAccount(data: VaultData, { bank, type, cents, name = '', apr }: AccountDraft, { today, now }: Moment, order = data.account.size): Account {
  return {
    id: newId(),
    name,
    bank,
    type,
    spendable: spendableTypes.includes(type),
    balance: cents,
    balanceDate: today,
    balanceAt: now,
    balanceFrom: 'you',
    ...(type === 'card' && { carried: Math.max(0, -cents) }),
    ...(apr !== undefined && { apr }),
    order,
    createdAt: now,
  };
}

const snapshotOf = ({ id }: Account, date: ISODate, cents: Cents, at: number): Change => put('snapshot', { id: `${id}:${date}`, accountId: id, date, cents, from: 'you', at });

export function addAccount(data: VaultData, draft: AccountDraft, moment: Moment, order?: number): Change[] {
  const account = newAccount(data, draft, moment, order);
  return [put('account', account), snapshotOf(account, moment.today, draft.cents, moment.now)];
}

export const editAccount = (data: VaultData, id: Id, patch: Partial<Pick<Account, 'name' | 'spendable' | 'apr' | 'creditLimit' | 'bank'>>): Change[] => {
  const account = data.account.get(id);
  return account ? [put('account', { ...account, ...patch })] : [];
};

/** What a transaction does for your goals, once it has another amount or is on another account. */
export function relink(data: VaultData, tx: Transaction, next: Pick<Transaction, 'cents' | 'accountId'>): GoalLink | undefined {
  const link = refit(tx, next.cents, data.goal.values(), data.transaction.values());
  if (!link || link.with || next.accountId === tx.accountId) return link;
  const place = data.account.get(data.goal.get(link.parts[0]?.id ?? '')?.accountId ?? '');
  return { ...link, from: place && !place.spendable && place.id !== next.accountId ? place.id : undefined };
}

const isForWeek = ({ goal }: Transaction): boolean => !!goal?.with && !goal.back && !goal.placed;

/** Saved by an older version, a week doesn't say how it got there. */
export const movesOf = ({ cents, moves }: NonNullable<Goal['puts']>[number]): readonly PutMove[] => moves ?? [{ cents, most: cents }];

/** What a week got, one move after the other. What came out of it can't be more than what went in. */
export const putBy = (moves: readonly PutMove[]): Cents => moves.reduce((sofar, { cents, most }) => Math.max(0, Math.min(most, sofar + cents)), 0);

/** What a week counts for a goal, once the money you moved in it is another amount: the same moves again. */
function recount(goal: Goal, { id, since }: Transaction, more: Cents): Goal {
  return {
    ...goal,
    puts: goal.puts?.map((one) => {
      if (one.week !== since) return one;
      const moves = movesOf(one).map((move) => (move.tx === id ? { ...move, cents: move.cents + more } : move));
      return { ...one, cents: putBy(moves), moves };
    }),
  };
}

/** How much of a goal really moved, never more than it had. */
const movedOf = ({ placed: as }: GoalLink, cents: Cents): Cents => (!as ? 0 : as.cents > 0 ? Math.min(cents, as.cents) : Math.max(cents, as.cents));

/** Where that leaves the goal. When only a part came back to your bank, it's still kept there. */
const placeOf = ({ with: other, placed: as }: GoalLink, cents: Cents): Id | undefined => (as && (as.cents > 0 || as.cents < cents) ? other : undefined);

/** Where a goal is kept once `cents` of its money moved there. What didn't move stays where it was. With `way` -1 it's as if it never did. After an old move it went somewhere else again, so that only changes how much went. */
export function placed(goal: Goal, id: Id, link: GoalLink, cents: Cents, way: 1 | -1 = 1, isOld = way < 0 && goal.placedBy !== id): Goal {
  const { placed: as } = link;
  if (!as) return goal;
  const isOut = as.cents > 0;
  const moved = movedOf(link, cents);
  const rest = as.cents - moved;
  const returned = !isOut && rest ? -moved : Math.max(0, rest) - as.over;
  const next = { ...goal, saved: goal.saved - way * moved };
  if (isOld) return next;
  return { ...next, accountId: way < 0 ? as.was : placeOf(link, cents), placedBy: way < 0 ? as.by : id, returned: (goal.returned ?? 0) + way * returned || undefined };
}

/** What you bought since a goal moved, once that is another amount or didn't happen: its money was still in the other place. */
function boughtSince(data: VaultData, tx: Transaction, goal: Goal): Change[] {
  const was = data.goal.get(goal.id)?.accountId;
  if (goal.accountId === was) return [];
  const isElsewhere = (id: Id | undefined): boolean => !!id && data.account.get(id)?.spendable === false;
  return [...data.transaction.values()]
    .filter((one) => one.createdAt > tx.createdAt && one.goal && !one.goal.with && one.goal.parts.some(({ id }) => id === goal.id) && one.goal.from === (isElsewhere(was) && was !== one.accountId ? was : undefined))
    .map((one) => put('transaction', { ...one, goal: { ...one.goal!, from: isElsewhere(goal.accountId) && goal.accountId !== one.accountId ? goal.accountId : undefined } }));
}

/** What you did for your goals, and didn't after all: a week has to be answered again, and what you didn't buy isn't bought. */
export function unmoved(data: VaultData, gone: readonly Transaction[]): Change[] {
  const goals = new Map<Id, Goal>();
  const bought: Change[] = [];
  const isGone = ({ id }: { id: Id }) => gone.some((one) => one.id === id);
  // The last one first: each leaves the goal where it was before.
  for (const tx of [...gone].reverse().sort((a, b) => b.createdAt - a.createdAt)) {
    const [part] = tx.goal?.parts ?? [];
    const kept = part && (goals.get(part.id) ?? data.goal.get(part.id));
    if (kept?.bought && tx.goal!.done && ![...data.transaction.values()].some((one) => one.goal?.done && one.goal.parts[0]?.id === kept.id && !isGone(one))) goals.set(kept.id, { ...kept, bought: undefined });
    if (kept && tx.goal!.placed) {
      const back = placed(kept, tx.id, tx.goal!, part.cents, -1);
      goals.set(part.id, back);
      bought.push(...boughtSince(data, tx, back).filter((change) => !isGone(change)));
    }
    if (!isForWeek(tx)) continue;
    for (const { id, cents } of tx.goal!.parts) {
      const goal = goals.get(id) ?? data.goal.get(id);
      if (goal) goals.set(id, { ...recount(goal, tx, -cents), answered: tx.goal!.yes && goal.answered === tx.since ? undefined : goal.answered });
    }
  }
  return [...[...goals.values()].map((goal) => put('goal', goal)), ...bought];
}

/** Another amount went in or came out than you said first, so that week got another amount too. */
function recounted(data: VaultData, tx: Transaction, next: GoalLink | undefined): Change[] {
  const [part] = tx.goal!.parts;
  const kept = part && tx.goal!.placed && data.goal.get(part.id);
  if (kept) {
    const now = next!.parts[0]?.cents ?? 0;
    if (now === part.cents) return [];
    const moved = placed(placed(kept, tx.id, tx.goal!, part.cents, -1), tx.id, next!, now, 1, kept.placedBy !== tx.id);
    return [put('goal', moved), ...boughtSince(data, tx, moved)];
  }
  if (!isForWeek(tx)) return [];
  const partOf = (link: GoalLink | undefined, id: Id): Cents => link?.parts.find((part) => part.id === id)?.cents ?? 0;
  return [...new Set([...tx.goal!.parts, ...(next?.parts ?? [])].map(({ id }) => id))].flatMap((id): Change[] => {
    const goal = data.goal.get(id);
    const [before, now] = [partOf(tx.goal, id), partOf(next, id)];
    if (!goal || now === before) return [];
    // Your yes was for all of them. The ones that got nothing ask again.
    const answered = !tx.goal!.yes ? goal.answered : !now && goal.answered === tx.since ? undefined : !before && !goal.answered ? tx.since : goal.answered;
    return [put('goal', { ...recount(goal, tx, now - before), answered })];
  });
}

/** A goal never owes money: what already came out of it did go in. When that money shows up after all, it isn't there twice. */
export const evened = (data: VaultData, changes: readonly Change[]): Change[] => {
  const spare = (from: VaultData) => new Map(goalViews(from.goal.values(), [], [...from.transaction.values()], '', '').map(({ goal, saved, used }) => [goal.id, saved - used]));
  const before = spare(data);
  return chain(data, () => changes, (after) =>
    [...spare(after)].flatMap(([id, left]): Change[] => {
      const goal = after.goal.get(id)!;
      const missing = goal.missing ?? 0;
      const more = left < 0 ? -left : -Math.min(missing, left, Math.max(0, left - (before.get(id) ?? 0)));
      return more ? [put('goal', { ...goal, saved: goal.saved + more, missing: missing + more || undefined })] : [];
    }),
  );
};

/** What still has to come back for a goal, from which account, once this one and what it paid are gone. */
function owingWithout(data: VaultData, goal: Goal, id: Id): Goal['owing'] {
  if (goal.accountId === id) return undefined;
  const owing = new Map((goal.owing ?? []).map((one) => [one.id, one.cents]));
  for (const tx of data.transaction.values()) {
    if (tx.accountId !== id || !tx.goal) continue;
    const cents = sum(tx.goal.parts.filter((part) => part.id === goal.id).map((part) => part.cents));
    const [place, more] = tx.goal.back ? [tx.goal.with, -cents] : [tx.goal.from, Math.min(cents, paidByGoal(tx))];
    if (place && more) owing.set(place, (owing.get(place) ?? 0) + more);
  }
  const left = [...owing].filter(([place, cents]) => place !== id && cents).map(([place, cents]) => ({ id: place, cents }));
  return left.length ? left : undefined;
}

/** Goals keep what they got and what they paid for, when the transactions that say so go. The ones kept there come back to you, or lose their money. */
function goalsWithout(data: VaultData, id: Id, fate: 'keep' | 'empty'): Change[] {
  const accounts = [...data.account.values()].filter((account) => account.id !== id);
  const views = (txs: Iterable<Transaction>) => goalViews(data.goal.values(), accounts, [...txs], '', '');
  const before = views(data.transaction.values());
  const after = goalViews([...data.goal.values()].map((goal) => ({ ...goal, owing: owingWithout(data, goal, id) })), accounts, [...data.transaction.values()].filter((tx) => tx.accountId !== id), '', '');
  return before.flatMap(({ goal, saved, used, holds, behind, over }, i): Change[] => {
    const kept = goal.accountId === id;
    const now = after[i]!;
    const [more, paid] = [saved - now.saved, used - now.used];
    // What still has to come back, or came back for nothing, is the same as before. Nothing comes back from an account that's gone.
    const owes = now.inside && !now.toMoveFrom ? 0 : behind;
    const returned = (goal.returned ?? 0) + now.behind - now.over - (kept ? 0 : owes - over);
    const { owing } = now.goal;
    if (!kept && !more && !paid && returned === (goal.returned ?? 0) && JSON.stringify(owing) === JSON.stringify(goal.owing)) return [];
    const lost = kept && fate === 'empty' ? holds : 0;
    return [put('goal', { ...goal, saved: goal.saved + more - lost, spent: (goal.spent ?? 0) + paid, returned: returned || undefined, owing, ...(kept && { accountId: undefined, placedBy: undefined }) })];
  });
}

/** Money you moved for a goal reached the account it's kept in, also when the one it came from goes. */
function placesWithout(data: VaultData, id: Id): Change[] {
  const accounts = [...data.account.values()];
  const from = new Set([...data.transaction.values()].filter((tx) => tx.accountId === id && tx.goal?.with).map((tx) => `${tx.id}:kept`));
  const sides = goalSides(accounts, [...data.transaction.values()]).filter((side) => from.has(side.id));
  return accounts.flatMap((account): Change[] => {
    const cents = account.id === id ? 0 : sum(sides.filter((side) => side.accountId === account.id && isAfterBalance(account, side)).map((side) => side.cents));
    return cents ? [put('account', { ...account, balance: account.balance + cents })] : [];
  });
}

/** The bills an account paid. What went out by `today` did. The next ones, and those still waiting, come from another account. */
function billsWithout(data: VaultData, id: Id, today: ISODate | undefined): Change[] {
  const accounts = openAccounts(data.account.values());
  const payerOf = payerIn(accounts);
  const bills = [...data.recurring.values()].flatMap((repeat): Change[] => {
    if (repeat.debtId === id) return [drop('recurring', repeat.id)];
    const next = repeat.accountId === id ? { ...repeat, accountId: undefined } : repeat;
    if (!today || !hasDates(repeat)) return next === repeat ? [] : [put('recurring', next)];
    const isOurs = (terms: PaidFrom) => payerOf(terms)?.id === id;
    const goesOn = repeat.status === 'confirmed' && isOurs(repeat);
    const open = goesOn && standing(data, repeat, today).open;
    const was = goesOn ? termsUntil(repeat, open ? addDays(open, -1) : today) : repeat.earlier;
    const earlier = was?.map((terms) => (isOurs(terms) ? { ...terms, accountId: id, gone: true as const } : terms));
    return [put('recurring', { ...next, earlier, ...(goesOn && { plannedOn: today }) })];
  });
  const other = payerIn(accounts.filter((account) => account.id !== id))({});
  const waiting = waitingIn(data.account.get(id));
  return other && waiting.length ? [...bills, put('account', { ...other, pending: [...(other.pending ?? []), ...waiting] })] : bills;
}

export function deleteAccount(data: VaultData, id: Id, { goals = 'keep', today }: { goals?: 'keep' | 'empty'; today?: ISODate } = {}): Change[] {
  const changes: Change[] = [drop('account', id), ...goalsWithout(data, id, goals), ...placesWithout(data, id), ...billsWithout(data, id, today)];
  for (const tx of data.transaction.values()) if (tx.accountId === id) changes.push(drop('transaction', tx.id));
  for (const batch of data.import.values()) if (batch.accountId === id) changes.push(drop('import', batch.id));
  for (const snapshot of data.snapshot.values()) if (snapshot.accountId === id) changes.push(drop('snapshot', snapshot.id));
  const settings = data.settings.get('settings');
  if (settings && (settings.quickAccountId === id || settings.pay?.accountId === id)) {
    changes.push(
      put('settings', {
        ...settings,
        quickAccountId: settings.quickAccountId === id ? undefined : settings.quickAccountId,
        pay: settings.pay && { ...settings.pay, accountId: settings.pay.accountId === id ? undefined : settings.pay.accountId },
      }),
    );
  }
  return changes;
}

export interface TypedBalance {
  accountId: Id;
  cents: Cents;
  /** Bills (`repeat|date`) that should be out by now but aren't yet. */
  pending?: readonly string[];
}

/** Keeps what was assumed paid on a debt so far. Its new balance no longer tells how much that was. */
function settle(now: VaultData, data: VaultData, debt: Account, today: ISODate): Change[] {
  const book = summarize(data, today);
  const after = summarize(now, today);
  return [...now.recurring.values()].flatMap((repeat): Change[] => {
    if (repeat.debtId !== debt.id || !hasDates(repeat)) return [];
    const dates = duesOf(repeat, maxDate(firstDue(repeat), addDays(debt.balanceDate, -31)), today).map(({ due }) => due);
    const bills = dates.length ? book.billsBetween(dates[0]!, today).filter((bill) => bill.repeat.id === repeat.id) : [];
    const kept = (repeat.settled ?? []).filter(({ due }) => !dates.includes(due));
    const settled = dates.flatMap((due) => {
      const parts = bills.filter((bill) => bill.due === due);
      const cents = parts.find(({ status }) => status === 'assumed')?.cents;
      const rest = parts.some(({ status }) => status === 'paid');
      if (parts.length && cents === undefined) return [];
      const date = repeat.settled?.find((one) => one.due === due)?.date;
      return [{ due, cents: cents ?? 0, ...(rest && { rest }), ...(date && { date }) }];
    });
    // The last payment of a loan is smaller than the others. Only what was still owed told that it was one.
    const last = bills.flatMap(({ due, tx }) => {
      const known = tx && data.transaction.get(tx.id);
      const isKnown = after.billsBetween(due, due).some((bill) => bill.repeat.id === repeat.id && bill.tx);
      return known && !isKnown ? [put('transaction', { ...known, recurringId: repeat.id, due })] : [];
    });
    return [...last, ...(settled.length ? [put('recurring', { ...repeat, settled: [...kept, ...settled] })] : [])];
  });
}

/** A payment that wasn't in the old balance went out after it, so that day is when it reached the debt. The new balance no longer tells. */
function sentOut(now: VaultData, sent: readonly Unproven[]): Change[] {
  return [...now.recurring.values()].flatMap((repeat): Change[] => {
    const later = sent.filter((one) => one.repeat.id === repeat.id && repeat.debtId && one.date > one.due);
    if (!later.length) return [];
    const settled = (repeat.settled ?? []).filter(({ due }) => !later.some((one) => one.due === due));
    return [put('recurring', { ...repeat, settled: [...settled, ...later.map(({ due, date }) => ({ ...repeat.settled?.find((one) => one.due === due), due, date }))] })];
  });
}

/** Which bills are probably not out yet, judging by how much more money there is than expected. */
export function guessPending(difference: Cents, bills: readonly { key: string; cents: Cents }[]): string[] {
  let left = difference;
  const keys: string[] = [];
  for (const bill of [...bills].sort((a, b) => b.cents - a.cents)) {
    if (Math.abs(left - bill.cents) >= Math.abs(left)) continue;
    keys.push(bill.key);
    left -= bill.cents;
  }
  return keys;
}

/** What an account should hold when every bill is out except these. */
export function expectedBalance({ account, balance }: AccountView, unproven: readonly Unproven[], pending: readonly string[]): Cents {
  const own = unproven.filter(({ accountId }) => accountId === account.id);
  return balance - sum(own.filter(({ late }) => late).map(({ cents }) => cents)) + sum(own.filter(({ key }) => pending.includes(key)).map(({ cents }) => cents));
}

/** The day money went missing between two balances. When it can be older than this week, it must not eat into this week's money. */
const missedOn = (since: ISODate, today: ISODate, weekStart: ISODate): ISODate => (since < weekStart ? addDays(weekStart, -1) : today);

/** Less than a dollar off isn't worth a line in your history. */
const WORTH_NOTING = 100;

/**
 * You typed what your accounts really hold. What can't be explained becomes "not tracked" money,
 * except when it only moved from one of these accounts to another.
 */
export function setBalances(data: VaultData, entries: readonly TypedBalance[], { today, now }: Moment): Change[] {
  const { accounts, settings, unproven } = summarize(data, today);
  const weekStart = weekStartOf(today, settings.weekStartsOn);
  const changes: Change[] = [];
  const gaps: { account: Account; diff: Cents }[] = [];
  const isDebt = (id: Id) => ['card', 'loan'].includes(data.account.get(id)?.type ?? '');
  // Debts come last: a payment that isn't out of the bank yet hasn't reached the card either.
  let views = accounts;
  for (const { accountId, cents, pending = [] } of [...entries.filter((entry) => !isDebt(entry.accountId)), ...entries.filter((entry) => isDebt(entry.accountId))]) {
    if (isDebt(accountId) && views === accounts) views = summarize(applyChanges(data, changes), today).accounts;
    const view = views.find(({ account }) => account.id === accountId);
    if (!view) continue;
    const { account } = view;
    changes.push(
      snapshotOf(account, today, cents, now),
      put('account', {
        ...account,
        balance: cents,
        balanceDate: today,
        balanceAt: now,
        balanceFrom: 'you',
        pending: pending.length ? pending : undefined,
        ...(view.card && { carried: Math.max(0, Math.min(-cents, view.card.carried)) }),
      }),
    );
    if (account.type === 'cash') changes.push(...walletState(account, [...data.transaction.values()]).unknown.map(({ tx, cents: unseen }) => put('transaction', { ...tx, unseen })));
    if (isDebt(accountId)) changes.push(...settle(applyChanges(data, changes), data, account, today));
    else changes.push(...sentOut(applyChanges(data, changes), unproven.filter((one) => one.accountId === accountId && !pending.includes(one.key))));
    if (account.type === 'tfsa' || account.type === 'loan') continue;
    const diff = cents - expectedBalance(view, unproven, pending);
    if (Math.abs(diff) >= WORTH_NOTING) gaps.push({ account, diff });
  }

  const note = ({ account }: { account: Account }, cents: Cents, more: Pick<Transaction, 'kind' | 'merchant'> & Partial<Transaction>) =>
    changes.push(
      put('transaction', {
        id: newId(),
        accountId: account.id,
        date: missedOn(account.balanceDate, today, weekStart),
        since: account.balanceDate,
        until: today,
        cents,
        name: '',
        categoryId: 'other',
        categoryBy: 'auto',
        source: 'adjustment',
        createdAt: now,
        ...more,
      }),
    );

  // Money that left one account and reached another was moved, not spent.
  const cardsFirst = gaps.filter(({ diff }) => diff > 0).sort((a, b) => Number(b.account.type === 'card') - Number(a.account.type === 'card'));
  for (const into of cardsFirst) {
    const how = into.account.type === 'card' ? (['card-payment', 'card-payment'] as const) : into.account.type === 'cash' ? (['cash-out', 'cash-out'] as const) : (['transfer-out', 'transfer-in'] as const);
    for (const from of gaps) {
      if (from.diff >= 0 || into.diff <= 0 || from.account.type === 'card') continue;
      const cents = Math.min(-from.diff, into.diff);
      note(from, -cents, { kind: 'transfer', merchant: how[0] });
      note(into, cents, { kind: 'transfer', merchant: how[1] });
      from.diff += cents;
      into.diff -= cents;
    }
  }
  const typedBank = entries.some(({ accountId }) => accounts.some(({ account }) => account.id === accountId && account.spendable));
  for (const gap of gaps) {
    if (Math.abs(gap.diff) < WORTH_NOTING) continue;
    if (gap.diff < 0) note(gap, gap.diff, { kind: 'expense', merchant: 'adjustment' });
    // Only the card was typed and you owe less: you paid it, so the money left your bank account.
    else if (gap.account.type === 'card' && !typedBank) note(gap, gap.diff, { kind: 'transfer', merchant: 'card-payment', date: today });
    else note(gap, gap.diff, { kind: 'income', incomeType: 'other', merchant: 'adjustment' });
  }
  if (entries.length) changes.push(put('settings', { ...settings, checkedWeek: weekStart }));
  return changes;
}

// --- Transactions ------------------------------------------------------------

export interface QuickEntry {
  /** Always positive. */
  cents: Cents;
  accountId: Id;
  date: ISODate;
  categoryId?: Id;
  /** Set for money coming in. */
  incomeType?: IncomeType;
  note?: string | undefined;
}

/** Adds something you typed. When the balance already felt it, it explains part of the "not tracked" money: `was` when you corrected it since. */
export function explain(data: VaultData, account: Account, tx: Transaction, was?: Id): Change[] {
  const alone = [put('transaction', tx)];
  if (isAfterBalance(account, tx)) return alone;
  const gaps = [...data.transaction.values()].filter(
    (other) =>
      other.source === 'adjustment' &&
      other.accountId === account.id &&
      other.kind !== 'transfer' &&
      other.cents > 0 === tx.cents > 0 &&
      (other.since ?? other.date) <= tx.date &&
      // Money you moved for a goal went out on any day of that week.
      (tx.since ?? tx.date) <= gapEnd(other, account),
  );
  // None is big enough when something else you didn't type went the other way.
  const biggest = [...gaps].sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))[0];
  const gap = gaps.find(({ id }) => id === was) ?? gaps.find(({ cents }) => cents === tx.cents) ?? gaps.find(({ cents }) => Math.abs(cents) >= Math.abs(tx.cents)) ?? biggest;
  const left = gap && shrinkGap(gap, tx.cents);
  const named = gap ? gap.cents - (left?.cents ?? 0) : 0;
  // What is missing from your wallet is all it gave. The rest was cash the app didn't know about.
  const next = { ...tx, unseen: unseenOf(account, tx.cents, named) };
  if (!gap) return [put('transaction', { ...next, late: true })];
  return [put('transaction', { ...next, explains: { gap, cents: named } }), left ? put('transaction', left) : drop('transaction', gap.id)];
}

/** The part of a cash purchase that didn't come out of your wallet, once you typed what is in it. */
const unseenOf = ({ type }: Account, cents: Cents, known: Cents): Cents | undefined => (type === 'cash' && known > cents ? known - cents : undefined);

/** The statement that says nothing of it is missing: the one that gave it a name, or the first one read since. */
function closedBy(data: VaultData, gap: Transaction, account: Account): ImportBatch | undefined {
  const all = [...data.import.values()].filter(({ accountId, to, at, download }) => accountId === account.id && !download && to >= gapEnd(gap, account) && at > gap.createdAt).sort((a, b) => a.at - b.at);
  return all.find(({ gaps }) => gaps?.some((one) => one.gap.id === gap.id)) ?? all[0];
}

export const inBatch = (batch: ImportBatch, gap: Transaction): Cents => batch.gaps?.find((one) => one.gap.id === gap.id)?.cents ?? 0;

/** Money that has no name after all. When a statement for those days says nothing is missing, that one remembers it. */
export function unnamed(data: VaultData, { gap, cents }: Explained): Change[] {
  const account = data.account.get(gap.accountId);
  if (!account || !cents) return [];
  const closed = closedBy(data, gap, account);
  if (closed) {
    const all = inBatch(closed, gap) + cents;
    const gaps = [...(closed.gaps ?? []).filter((one) => one.gap.id !== gap.id), ...(all ? [{ gap, cents: all }] : [])];
    return [put('import', { ...closed, gaps: gaps.length ? gaps : undefined })];
  }
  const left = data.transaction.get(gap.id);
  const now = (left?.cents ?? 0) + cents;
  if (!left && !now) return [];
  return [now && now > 0 === gap.cents > 0 ? put('transaction', { ...gap, ...left, cents: now }) : drop('transaction', gap.id)];
}

/** This much more or less has no name, and how much that really was: money that went missing never becomes money from nowhere. */
function resized(data: VaultData, gap: Transaction, more: Cents): { changes: Change[]; by: Cents } {
  const account = data.account.get(gap.accountId);
  const closed = account && closedBy(data, gap, account);
  const was = closed ? inBatch(closed, gap) : (data.transaction.get(gap.id)?.cents ?? 0);
  const now = was + more;
  const left = Math.abs(now) < WORTH_NOTING || now > 0 !== gap.cents > 0 ? 0 : now;
  return { changes: left === was ? [] : unnamed(data, { gap, cents: left - was }), by: left - was };
}

const covers = (gap: Transaction, account: Account, { date }: Transaction): boolean => (gap.since ?? gap.date) <= date && date <= gapEnd(gap, account);

/** Nothing was missing from the first balance that had felt this. Without it something would be: this is that money. */
function missingWithout(data: VaultData, account: Account, tx: Transaction): Transaction | undefined {
  const known = [...data.snapshot.values()].filter(({ accountId }) => accountId === account.id).sort((a, b) => (a.date < b.date ? -1 : 1));
  // Saved by an older version, only the last one says when.
  const timeOf = ({ date, at }: BalanceSnapshot) => at ?? (account.balanceFrom === 'you' && date === account.balanceDate ? account.balanceAt : undefined);
  const felt = known.find((one) => one.from === 'you' && !isAfterBalance({ ...account, balanceFrom: 'you', balanceDate: one.date, balanceAt: timeOf(one) ?? Infinity }, tx));
  if (!felt) return undefined;
  const at = timeOf(felt);
  const isLate = at === undefined ? todayISO(new Date(tx.createdAt)) > felt.date : tx.createdAt > at;
  // A statement read before that already said what happened on those days.
  const isSettled = [...data.import.values()].some(
    (one) =>
      one.accountId === account.id &&
      !(one.download && one.closing === null) &&
      (at === undefined ? one.to <= felt.date : one.at < at) &&
      !isAfterBalance({ ...account, balanceFrom: one.download ? 'download' : 'statement', balanceDate: one.asOf ?? one.to, balanceAt: one.at }, tx),
  );
  if (isLate || isSettled) return undefined;
  const since = known.filter((one) => one !== felt && one.date <= tx.date).at(-1)?.date ?? tx.date;
  return {
    id: newId(),
    accountId: account.id,
    date: missedOn(since, felt.date, weekStartOf(felt.date, settingsOf(data, felt.date).weekStartsOn)),
    since,
    until: felt.date,
    cents: tx.cents,
    kind: tx.cents < 0 ? 'expense' : 'income',
    ...(tx.cents > 0 && { incomeType: 'other' as const }),
    name: '',
    merchant: 'adjustment',
    categoryId: 'other',
    categoryBy: 'auto',
    source: 'adjustment',
    createdAt: at ?? tx.createdAt + 1,
  };
}

/** Typed before the balance that had felt it, so that balance did expect it. */
const isExpected = (account: Account, tx: Transaction): boolean => !isAfterBalance(account, tx) && !tx.late && (!tx.explains || tx.explains.known !== undefined);

/** What that balance didn't expect. All of it can have a name by now, or nothing was missing, but it would change with this. */
function gapWith(data: VaultData, account: Account, tx: Transaction): Transaction | undefined {
  if (tx.explains) return tx.explains.gap;
  const all = [...data.transaction.values()];
  const gaps = [...all.filter(({ source }) => source === 'adjustment'), ...all.flatMap(({ explains }) => explains?.gap ?? []), ...[...data.import.values()].flatMap((batch) => (batch.gaps ?? []).map(({ gap }) => gap))];
  return gaps.filter((one) => one.kind !== 'transfer' && one.accountId === account.id && one.createdAt > tx.createdAt && covers(one, account, tx)).sort((a, b) => a.createdAt - b.createdAt)[0] ?? missingWithout(data, account, tx);
}

/** The bank has another price, or another account, for something a balance had felt. What that balance didn't expect changes with it. */
export function atBank(data: VaultData, tx: Transaction, line: Pick<Transaction, 'accountId' | 'cents'>): Change[] {
  const account = data.account.get(tx.accountId);
  const more = tx.cents - (line.accountId === tx.accountId ? line.cents : 0);
  if (!account || !more || isAfterBalance(account, tx) || tx.late) return [];
  const gap = gapWith(data, account, tx);
  return gap && !closedBy(data, gap, account) ? resized(data, gap, more).changes : [];
}

/** It didn't explain that money after all. */
const unexplain = (data: VaultData, { explains }: Transaction): Change[] => (explains ? unnamed(data, explains) : []);

/** Something you typed before the balance that had felt it is another amount, or gone without `next`. What that balance didn't expect changes with it. */
function corrected(data: VaultData, tx: Transaction, next?: Transaction): Change[] {
  const account = data.account.get(tx.accountId);
  const now = unexplain(data, tx);
  const after = applyChanges(data, now);
  // Without your word for it, a bill that was due by then still counts as paid.
  const isBill = !next && !!account && !!tx.due && tx.due <= account.balanceDate && data.recurring.get(tx.recurringId ?? '')?.status === 'confirmed';
  const wasExpected = !!account && !isBill && isExpected(account, tx);
  const gap = wasExpected ? gapWith(after, account, tx) : undefined;
  // Cash the wallet didn't have wasn't expected to come out of it either.
  const known = tx.explains?.known ?? tx.cents + (tx.unseen ?? 0);
  const staysIn = !!account && next?.accountId === tx.accountId && !isAfterBalance(account, next);
  const isSame = !!gap && staysIn && covers(gap, account, next);
  const unseen = wasExpected && staysIn ? unseenOf(account, next.cents, known) : undefined;
  const felt = isSame ? next.cents + (unseen ?? 0) : 0;
  const size = gap && resized(after, gap, known - felt);
  const changes = [...now, ...(size?.changes ?? [])];
  if (!next) return changes;
  const plain = { ...next, explains: undefined, late: undefined, unseen: undefined };
  if (isSame) return [...changes, put('transaction', { ...plain, unseen, explains: felt === known ? undefined : { gap, cents: 0 - size!.by, known } })];
  const to = data.account.get(next.accountId);
  // Nothing was missing from that balance, before and now.
  if (!to || (wasExpected && !gap && staysIn)) return [...changes, put('transaction', { ...plain, unseen })];
  return chain(data, () => changes, (then) => explain(then, to, plain, tx.explains?.gap.id));
}

export function quickAdd(data: VaultData, { cents, accountId, date, categoryId = 'other', incomeType, note }: QuickEntry, now: number): Change[] {
  const account = data.account.get(accountId);
  if (!account || cents <= 0) return [];
  const tx: Transaction = {
    id: newId(),
    accountId,
    date,
    cents: incomeType ? cents : -cents,
    kind: incomeType ? 'income' : 'expense',
    ...(incomeType && { incomeType }),
    name: '',
    merchant: 'quick',
    categoryId,
    categoryBy: 'you',
    ...(note && { note }),
    source: 'quick',
    createdAt: now,
  };
  const changes = explain(data, account, tx);
  const settings = settingsOf(data, date);
  if (settings.quickAccountId !== accountId) changes.push(put('settings', { ...settings, quickAccountId: accountId }));
  return changes;
}

/** Cash, with or without a wallet in the app. The first cash purchase makes one, empty: it was money the app didn't know about. */
export function quickCash(data: VaultData, entry: Omit<QuickEntry, 'accountId'>, { now }: Moment): Change[] {
  const wallet = [...data.account.values()].find(({ type, closed }) => type === 'cash' && !closed);
  if (wallet) return quickAdd(data, { ...entry, accountId: wallet.id }, now);
  return chain(
    data,
    (d) => addAccount(d, { bank: 'other', type: 'cash', cents: 0 }, { today: entry.date, now: now - 1 }),
    (d) => quickCash(d, entry, { today: entry.date, now }),
  );
}

export type TransactionPatch = Partial<Pick<Transaction, 'categoryId' | 'kind' | 'incomeType' | 'note' | 'date' | 'cents' | 'accountId' | 'recurringId'>>;

function patched(tx: Transaction, patch: TransactionPatch, by: Transaction['categoryBy']): Transaction {
  const next: Transaction = { ...tx, ...patch };
  if (patch.categoryId !== undefined || patch.kind !== undefined || patch.incomeType !== undefined) {
    next.categoryBy = by;
    next.unsure = undefined;
  }
  next.incomeType = next.kind === 'income' ? (next.incomeType ?? 'other') : undefined;
  if ('recurringId' in patch && patch.recurringId !== tx.recurringId) next.due = undefined;
  return next;
}

export function editTransaction(data: VaultData, id: Id, patch: TransactionPatch): Change[] {
  const tx = data.transaction.get(id);
  if (!tx) return [];
  const edited = patched(tx, patch, 'you');
  const next = tx.goal ? { ...edited, goal: relink(data, tx, edited) } : edited;
  const isOther = next.cents !== tx.cents || next.date !== tx.date || next.accountId !== tx.accountId;
  const changes = isOther && tx.source === 'quick' ? corrected(data, tx, next) : [put('transaction', next)];
  return tx.goal ? evened(data, [...changes, ...recounted(data, tx, next.goal)]) : changes;
}

/** Remembers the choice for this merchant and fixes the past ones, except those you set one by one. */
export function alwaysFor(data: VaultData, id: Id, patch: Pick<TransactionPatch, 'categoryId' | 'kind' | 'incomeType'>, now: number): Change[] {
  const tx = data.transaction.get(id);
  if (!tx || isOperation(tx.merchant)) return editTransaction(data, id, patch);
  // Only spending has a category, refunds included. What kind of money it is depends on the way it went.
  const into = !!patch.kind && tx.cents > 0;
  const alike = (other: Transaction) => (patch.kind ? other.cents > 0 === into : other.kind === 'expense');
  const old = [...data.rule.values()].find((rule) => rule.merchant === tx.merchant && !!rule.into === into);
  return [
    put('rule', { id: newId(), createdAt: now, ...old, merchant: tx.merchant, ...(into && { into }), ...patch }),
    ...[...data.transaction.values()]
      .filter((other) => other.id === id || (other.merchant === tx.merchant && other.categoryBy !== 'you' && alike(other)))
      .map((other) => put('transaction', patched(other, patch, 'rule'))),
  ];
}

/** Bank lines stay: they can be undone with their import. Only what you typed can be deleted. */
export function deleteTransaction(data: VaultData, id: Id): Change[] {
  const tx = data.transaction.get(id);
  return tx && !fromBank(tx) ? evened(data, [drop('transaction', id), ...unmoved(data, [tx]), ...(tx.source === 'quick' ? corrected(data, tx) : [])]) : [];
}

export function gotPaid(data: VaultData, { date, cents, inBalance }: { date: ISODate; cents: Cents; inBalance: boolean }, now: number): Change[] {
  const settings = data.settings.get('settings');
  const account = (settings?.pay?.accountId && data.account.get(settings.pay.accountId)) || [...data.account.values()].find(({ spendable, type, closed }) => spendable && !closed && type !== 'cash');
  if (!account) return [];
  return [
    put('transaction', {
      id: newId(),
      accountId: account.id,
      // Not in the typed balance yet: it has to count on top of it.
      date: inBalance ? date : maxDate(date, account.balanceDate),
      cents,
      kind: 'income',
      incomeType: 'pay',
      name: '',
      merchant: 'quick',
      categoryId: 'other',
      categoryBy: 'you',
      source: 'pay',
      createdAt: inBalance ? account.balanceAt - 1 : now,
    }),
  ];
}

// --- Repeats and loans ---------------------------------------------------------

export interface PaidBill {
  repeatId: Id;
  /** Which date of the bill it was. */
  due: ISODate;
  /** Always positive. */
  cents: Cents;
  /** On a card: the monthly payment in it. The rest is for new purchases. */
  planned?: Cents | undefined;
  /** The day you paid. */
  date: ISODate;
  /** The money was already gone from the balance you typed. */
  inBalance: boolean;
}

/** "I already paid it." The bank's own line takes its place when the statement comes. */
export function payBill(data: VaultData, { repeatId, due, cents, planned, date, inBalance }: PaidBill, now: number): Change[] {
  const repeat = data.recurring.get(repeatId);
  const payer = repeat && payerIn(openAccounts(data.account.values()))(onDay(repeat, due));
  if (!repeat || !payer || cents <= 0) return [];
  const tx: Transaction = {
    id: newId(),
    accountId: payer.id,
    // Not in the balance yet: it has to count on top of it.
    date: inBalance ? minDate(date, payer.balanceDate) : maxDate(date, payer.balanceDate),
    cents: -cents,
    kind: repeat.merchant === 'card-payment' ? 'transfer' : 'expense',
    name: repeat.name,
    merchant: repeat.merchant ?? 'bill',
    categoryId: repeat.categoryId,
    categoryBy: 'you',
    source: 'quick',
    recurringId: repeatId,
    due,
    ...(planned !== undefined && repeat.merchant === 'card-payment' && { planned }),
    createdAt: inBalance ? payer.balanceAt - 1 : now,
  };
  return explain(data, payer, tx);
}

export interface RepeatDraft {
  name: string;
  cents: Cents;
  cadence: Cadence;
  /** The next payment. */
  anchor: ISODate;
  categoryId: Id;
  accountId?: Id | undefined;
  debtId?: Id | undefined;
  /** Known when it's made from a real payment. */
  merchant?: string | undefined;
}

/** A date on the last day of a month means "the last day of every month". */
const monthDay = (cadence: Cadence, anchor: ISODate): { day?: number } => (CADENCES[cadence].months && isMonthEnd(anchor) ? { day: 31 } : {});

/** A date left the way it was shown changes nothing: in February "the 30th" shows as the 28th, and it must not become the 28th. */
const datesOf = (old: Schedule | undefined, cadence: Cadence, shownFrom: ISODate, next: ISODate): Pick<Recurring, 'anchor' | 'day'> =>
  old?.cadence === cadence && nextOccurrence(old, shownFrom) === next ? { anchor: old.anchor, day: old.day } : { anchor: next, day: monthDay(cadence, next).day };

const fromSuggestion = (found: RepeatSuggestion, status: Recurring['status'], { today, now }: Moment): Recurring => ({
  id: newId(),
  status,
  name: found.name,
  merchant: found.merchant,
  accountId: found.accountId,
  categoryId: found.categoryId,
  cadence: found.cadence,
  anchor: found.anchor,
  day: found.day,
  cents: found.cents,
  min: found.min,
  max: found.max,
  from: 'found',
  setOn: today,
  createdAt: now,
});

export function confirmRepeat(found: RepeatSuggestion, patch: Partial<RepeatDraft>, moment: Moment): Change[] {
  const repeat = { ...fromSuggestion(found, 'confirmed', moment), ...patch };
  if (patch.anchor || patch.cadence) repeat.day = monthDay(repeat.cadence, repeat.anchor).day;
  return [put('recurring', { ...repeat, min: Math.min(found.min, repeat.cents), max: Math.max(found.max, repeat.cents) })];
}

export const dismissRepeat = (found: RepeatSuggestion, moment: Moment): Change[] => [put('recurring', fromSuggestion(found, 'dismissed', moment))];

/** "The next payment is today": the balance you typed today still has that money in it. */
function dueToday(data: VaultData, repeat: Recurring, next: ISODate, { today }: Moment): Change[] {
  const payer = payerIn(openAccounts(data.account.values()))(repeat);
  const key = `${repeat.id}|${today}`;
  if (next !== today || !payer?.spendable || payer.balanceFrom !== 'you' || payer.balanceDate !== today || payer.pending?.includes(key)) return [];
  return [put('account', { ...payer, pending: [...(payer.pending ?? []), key] })];
}

export function addRepeat(data: VaultData, draft: RepeatDraft, moment: Moment): Change[] {
  const { today, now } = moment;
  const repeat: Recurring = { id: newId(), status: 'confirmed', ...draft, ...monthDay(draft.cadence, draft.anchor), min: draft.cents, max: draft.cents, from: 'you', setOn: today, plannedOn: today, createdAt: now };
  return [put('recurring', repeat), ...dueToday(data, repeat, draft.anchor, moment)];
}

/** Which payments of a bill are done, and which can still change. */
function standing(data: VaultData, old: Recurring, today: ISODate) {
  const summary = summarize(data, today);
  const own = (bills: readonly Bill[]) => bills.filter(({ repeat }) => repeat.id === old.id);
  // What you planned today for today isn't done yet: you may be correcting it.
  const isFresh = (due: ISODate) => due === today && old.setOn === today && onDay(old, due) === old;
  const recent = own(summary.billsBetween(addDays(today, -31), addMonths(today, 12))).filter(({ status }) => status === 'paid' || status === 'assumed');
  const late = own(summary.bills).filter(({ status }) => status === 'late');
  return {
    /** The last one from today on that is paid. */
    settled: recent.filter(({ due, status }) => due >= today && !(status === 'assumed' && isFresh(due))).at(-1)?.due,
    /** The first one until today that isn't out yet. */
    open: late[0]?.due ?? recent.find(({ due, status }) => status === 'assumed' && isFresh(due))?.due,
    /** The last one before today that nobody has seen. On a debt, only one you said isn't out yet. */
    unseen: [...late, ...recent.filter(({ status }) => status === 'assumed' && !old.debtId)].map(({ due }) => due).filter((due) => due < today).sort().at(-1),
  };
}

/** The next payment that can still change. */
export function openPayment(data: VaultData, repeat: Recurring, today: ISODate): ISODate {
  const { settled } = standing(data, repeat, today);
  return nextOccurrence(repeat, settled ? addDays(settled, 1) : today);
}

/** Changes a bill, starting with `next`. What is settled stays the way it was. */
function changeNext(data: VaultData, old: Recurring, next: Recurring, from: ISODate, moment: Moment): Change[] {
  const { today } = moment;
  const { settled, open, unseen } = standing(data, old, today);
  // A bill comes once in its time. One that nobody has seen and that gets a new date close to it comes later than expected.
  const isLater = next.anchor !== old.anchor && !!unseen && Math.abs(diffDays(unseen, from)) <= Math.min(10, cadenceDays(next.cadence) / 2);
  const until = [open === today && addDays(today, -1), isLater && addDays(unseen, -1), addDays(from, -1)].reduce<ISODate>((first, day) => (day ? minDate(first, day) : first), today);
  return [put('recurring', changeFrom(old, next, maxDate(until, settled ?? until), today)), ...(settled && settled >= today ? [] : dueToday(data, next, from, moment))];
}

export function editRepeat(data: VaultData, id: Id, patch: Partial<RepeatDraft>, { today, now }: Moment): Change[] {
  const old = data.recurring.get(id);
  if (!old) return [];
  const next: Recurring = { ...old, ...patch };
  if (patch.anchor || patch.cadence) next.day = monthDay(next.cadence, next.anchor).day;
  if (patch.cents !== undefined && patch.cents !== old.cents) {
    next.setOn = today;
    next.min = Math.min(old.min, patch.cents);
    next.max = Math.max(old.max, patch.cents);
    // You know better than the next statement.
    if (old.from === 'statement') next.from = 'you';
  }
  return changeNext(data, old, next, nextOccurrence(next, patch.anchor ?? today), { today, now });
}

/** Sets aside the monthly payment of a card. The debt itself stays out of the weekly number. */
export function planCardPayment(data: VaultData, cardId: Id, { cents, next, payFrom, minimum = false }: { cents: Cents; next: ISODate; payFrom?: Id | undefined; minimum?: boolean }, moment: Moment): Change[] {
  const { today, now } = moment;
  const card = data.account.get(cardId);
  if (!card || cents <= 0) return [];
  const old = [...data.recurring.values()].find(({ debtId }) => debtId === cardId);
  const planned = old?.status === 'confirmed' ? old : undefined;
  const payers = [...data.account.values()].filter(({ spendable, closed, type }) => spendable && !closed && type !== 'cash');
  const plan: Recurring = {
    id: newId(),
    name: '',
    createdAt: now,
    ...old,
    accountId: payFrom ?? old?.accountId ?? (payers.find(({ bank }) => bank === card.bank) ?? payers[0])?.id,
    status: 'confirmed',
    merchant: 'card-payment',
    debtId: cardId,
    categoryId: 'debt',
    cadence: 'monthly',
    ...datesOf(planned, 'monthly', planned ? openPayment(data, planned, today) : today, next),
    // The bank's minimum is for this date. The ones after it shrink.
    ...(minimum && { anchor: next }),
    cents,
    min: cents,
    max: cents,
    from: minimum ? 'statement' : 'you',
    setOn: today,
    plannedOn: today,
    // What a plan you stopped has paid stays paid.
    earlier: old?.earlier,
  };
  return planned ? changeNext(data, planned, plan, next, moment) : [put('recurring', plan), ...dueToday(data, plan, next, moment)];
}

/** One the app found is kept as dismissed, so it isn't suggested again. So is one that has been paid before: what is paid stays paid. */
export function stopRepeat(data: VaultData, id: Id, { today }: Pick<Moment, 'today'>): Change[] {
  const old = data.recurring.get(id);
  if (!old) return [];
  const { settled, open } = standing(data, old, today);
  const stopped = open ? addDays(open, -1) : today;
  const earlier = old.status === 'confirmed' ? termsUntil(old, settled ?? stopped) : undefined;
  if (earlier) return [put('recurring', { ...old, status: 'dismissed', earlier: earlier.map((one) => (one.until > stopped ? { stopped, ...one } : one)) })];
  return [old.from === 'you' && !old.merchant ? drop('recurring', id) : put('recurring', { ...old, status: 'dismissed' })];
}

export interface LoanDraft {
  name: string;
  bank: BankId;
  owed: Cents;
  apr?: number | undefined;
  payment: Cents;
  cadence: Cadence;
  next: ISODate;
  payFrom?: Id | undefined;
}

export function addLoan(data: VaultData, { name, bank, owed, apr, payment, cadence, next, payFrom }: LoanDraft, moment: Moment): Change[] {
  const account = newAccount(data, { bank, type: 'loan', cents: -owed, name, apr }, moment);
  return [
    put('account', account),
    snapshotOf(account, moment.today, -owed, moment.now),
    ...(payment > 0 ? addRepeat(data, { name, cents: payment, cadence, anchor: next, categoryId: 'debt', accountId: payFrom, debtId: account.id }, moment) : []),
  ];
}

/** A line of the first setup. Cards can come with the monthly payment you plan. */
export interface StartRow extends AccountDraft {
  payment?: Cents | undefined;
  next?: ISODate | undefined;
}

/** The balances you type the first time. */
export function startWith(data: VaultData, rows: readonly StartRow[], moment: Moment): Change[] {
  const planned: { cardId: Id; cents: Cents; next: ISODate }[] = [];
  const accounts = chain(
    data,
    ...rows.map(({ payment, next, ...draft }) => (d: VaultData) => {
      const changes = addAccount(d, draft, moment);
      if (draft.type === 'card' && draft.cents < 0 && payment && next) planned.push({ cardId: changes[0]!.id, cents: payment, next });
      return changes;
    }),
  );
  return chain(
    data,
    () => accounts,
    ...planned.map(({ cardId, ...plan }) => (d: VaultData) => planCardPayment(d, cardId, plan, moment)),
    (d) => changeSettings(d, { checkedWeek: weekStartOf(moment.today, settingsOf(d, moment.today).weekStartsOn) }, moment.today),
  );
}

// --- Categories ------------------------------------------------------------------

/** Your own come after the built-in ones. */
const OWN_ORDER = 100;

export const addCategory = (data: VaultData, { name, icon }: Pick<Category, 'icon'> & { name: string }, id: Id = newId()): Change[] => [put('category', { id, name, icon, order: OWN_ORDER + data.category.size })];

export function editCategory(data: VaultData, id: Id, patch: { name?: string; icon?: string }): Change[] {
  const old = data.category.get(id);
  return old ? [put('category', { ...old, ...patch })] : [];
}

/** Everything that used it goes to "Other". */
export function deleteCategory(data: VaultData, id: Id): Change[] {
  const changes: Change[] = [drop('category', id)];
  for (const budget of data.budget.values()) if (budget.categoryId === id) changes.push(drop('budget', budget.id));
  for (const tx of data.transaction.values()) if (tx.categoryId === id) changes.push(put('transaction', { ...tx, categoryId: 'other' }));
  for (const repeat of data.recurring.values()) if (repeat.categoryId === id) changes.push(put('recurring', { ...repeat, categoryId: 'other' }));
  for (const rule of data.rule.values()) {
    if (rule.categoryId === id) changes.push(rule.kind || rule.incomeType ? put('rule', { ...rule, categoryId: undefined }) : drop('rule', rule.id));
  }
  return changes;
}

// --- Budgets and plan ------------------------------------------------------------

export function setBudget(data: VaultData, categoryId: Id, cents: Cents, period: Budget['period'], now: number): Change[] {
  const old = [...data.budget.values()].find((budget) => budget.categoryId === categoryId);
  if (cents <= 0) return old ? [drop('budget', old.id)] : [];
  return [put('budget', { id: old?.id ?? newId(), categoryId, cents, period, createdAt: old?.createdAt ?? now })];
}

/** `next` is the first payday after today. */
export const planPay = (old: Pay | undefined, { cents, cadence, next }: { cents: Cents; cadence: Cadence; next: ISODate }, today: ISODate): Pay => ({
  ...old,
  cents,
  cadence,
  ...datesOf(old, cadence, addDays(today, 1), next),
});

export function changeSettings(data: VaultData, patch: Partial<Omit<Settings, 'id'>>, today: ISODate): Change[] {
  const old = settingsOf(data, today);
  return [put('settings', { ...old, ...patch, ...(patch.mode && patch.mode !== old.mode && { modeSince: today }) })];
}

export const snooze = (data: VaultData, key: string, until: ISODate, today: ISODate): Change[] =>
  changeSettings(data, { snoozed: { ...settingsOf(data, today).snoozed, [key]: until } }, today);
