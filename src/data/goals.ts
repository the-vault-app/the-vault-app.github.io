import { addDays, type ISODate, maxDate, minDate, weekStartOf } from '../core/dates';
import type { GoalView } from '../core/goals';
import { type Cents, sum } from '../core/money';
import { payerIn } from '../core/payments';
import { summarize, type Summary } from '../core/summary';
import { evened, explain, type Moment, quickAdd, quickCash, type QuickEntry, unmoved } from './actions';
import { type Account, chain, type Change, drop, type Goal, type GoalLink, type Id, newId, put, type Transaction, type VaultData } from './model';

/** Everything you can do with a savings goal. The money stays where it is: the app only counts it apart, or follows it when you moved it. */

export interface GoalDraft {
  name: string;
  icon?: string | undefined;
  target?: Cents | undefined;
  /** An amount a week or a date, never both. */
  weekly?: Cents | undefined;
  by?: ISODate | undefined;
  /** Only for a new one. See `placeGoal` for one that holds money. */
  accountId?: Id | undefined;
}

export interface MoveOptions {
  /** The balance you typed already felt it. */
  inBalance?: boolean;
}

/** What went in is remembered this long, to tell whether you spent too much in one of those weeks. */
const PUT_WEEKS = 5;

export function saveGoal(data: VaultData, { name, icon, target, weekly, by, accountId }: GoalDraft, { now }: Moment, id?: Id): Change[] {
  const old = id && data.goal.get(id);
  const plan = { target, by, weekly: by ? undefined : weekly || undefined };
  if (old) return [put('goal', { ...old, name: name.trim(), icon: icon ?? old.icon, ...plan })];
  return [put('goal', { id: newId(), name: name.trim(), icon, ...plan, accountId, saved: 0, createdAt: now })];
}

export const removeGoal = (data: VaultData, id: Id): Change[] => (data.goal.has(id) ? [drop('goal', id)] : []);

const weekOf = ({ settings, today }: Summary): ISODate => weekStartOf(today, settings.weekStartsOn);

/** The goal, with this much more put away for this week. Below zero when it came back out. */
function counted(goal: Goal, week: ISODate, cents: Cents): Goal {
  const before = goal.puts?.find((one) => one.week === week)?.cents ?? 0;
  const others = (goal.puts ?? []).filter((one) => one.week !== week && one.week > addDays(week, -7 * PUT_WEEKS));
  return { ...goal, puts: [...others, { week, cents: Math.max(0, before + cents) }] };
}

/** The bank account money goes out of, and comes back to. */
const bankIn = (data: VaultData, { accounts }: Summary): Account | undefined => payerIn(accounts.map(({ account }) => account))(data.settings.get('settings')?.pay ?? {});

/** Money that went to where goals are kept, or came back. The bank's own line takes its place later. */
function transfer(data: VaultData, bank: Account, cents: Cents, goal: GoalLink, week: ISODate, { today, now }: Moment, { inBalance = false }: MoveOptions): Change[] {
  const tx: Transaction = {
    id: newId(),
    accountId: bank.id,
    // Not in the balance yet: it has to count on top of it.
    date: inBalance ? minDate(today, bank.balanceDate) : maxDate(today, bank.balanceDate),
    // You can say it days after you did it.
    since: week,
    cents,
    kind: 'transfer',
    name: '',
    merchant: cents < 0 ? 'transfer-out' : 'transfer-in',
    categoryId: 'other',
    categoryBy: 'you',
    source: 'quick',
    goal,
    createdAt: inBalance ? bank.balanceAt - 1 : now,
  };
  return [put('transaction', tx), ...explain(data, bank, tx)];
}

/** Friday's question: everything your goals get this week. For the ones kept elsewhere you moved the money yourself, in one go. */
export function putAway(data: VaultData, moment: Moment, options: MoveOptions = {}): Change[] {
  const summary = summarize(data, moment.today);
  const week = weekOf(summary);
  const asked = summary.goals.filter((view) => view.week > 0);
  const answer = (view: GoalView, saved: Cents) => put('goal', { ...counted(view.goal, week, view.week), saved: view.goal.saved + saved, answered: week });
  const bank = bankIn(data, summary);
  const places = [...new Set(asked.filter(({ inside }) => !inside).map(({ goal }) => goal.accountId!))];
  return chain(
    data,
    () => asked.filter(({ inside }) => inside).map((view) => answer(view, view.week)),
    ...places.map((place) => (now: VaultData): Change[] => {
      const there = asked.filter(({ inside, goal }) => !inside && goal.accountId === place);
      if (!bank) return [];
      const parts = there.map((view) => ({ id: view.goal.id, cents: view.week }));
      return [...there.map((view) => answer(view, 0)), ...transfer(now, bank, -sum(parts.map(({ cents }) => cents)), { parts, with: place }, week, moment, options)];
    }),
  );
}

/** Not this week: the money goes back to your weeks. */
export function skipWeek(data: VaultData, { today }: Pick<Moment, 'today'>): Change[] {
  const summary = summarize(data, today);
  return summary.goals.filter((view) => view.week > 0).map(({ goal }) => put('goal', { ...goal, answered: weekOf(summary) }));
}

/** By hand, above zero to put in and below to take out. Never more than your accounts have after the bills, or than the goal holds. */
export function moveMoney(data: VaultData, id: Id, wanted: Cents, moment: Moment, options: MoveOptions = {}): Change[] {
  const summary = summarize(data, moment.today);
  const view = summary.goals.find(({ goal }) => goal.id === id);
  if (!view) return [];
  const cents = wanted > 0 ? Math.min(wanted, summary.week.free) : -Math.min(-wanted, view.holds);
  if (!cents) return [];
  const week = weekOf(summary);
  const goal = counted(view.goal, week, cents > 0 ? Math.min(cents, Math.max(0, view.wants)) : cents);
  if (view.inside) return [put('goal', { ...goal, saved: goal.saved + cents })];
  const bank = bankIn(data, summary);
  return bank ? [put('goal', goal), ...transfer(data, bank, -cents, { parts: [{ id, cents }], with: goal.accountId }, week, moment, options)] : [];
}

/** The bank already shows the money you moved: that line is the one, so nothing is added. */
export function linkMove(data: VaultData, txId: Id, ids: readonly Id[], { today }: Pick<Moment, 'today'>): Change[] {
  const summary = summarize(data, today);
  const tx = data.transaction.get(txId);
  const views = summary.goals.filter(({ goal, week, inside }) => ids.includes(goal.id) && week > 0 && !inside);
  const parts = views.map(({ goal, week }) => ({ id: goal.id, cents: week }));
  if (!tx || !parts.length || sum(parts.map(({ cents }) => cents)) !== -tx.cents) return [];
  const week = weekOf(summary);
  return [
    put('transaction', { ...tx, kind: 'transfer', incomeType: undefined, unsure: undefined, categoryBy: 'you', since: week, goal: { parts, with: views[0]!.goal.accountId } }),
    ...views.map((view) => put('goal', { ...counted(view.goal, week, view.week), answered: week })),
  ];
}

/** Keeps a goal somewhere else from now on. What it holds moved with it, or was there all along. */
export function placeGoal(data: VaultData, id: Id, place: Id | undefined, { moved, ...options }: MoveOptions & { moved: boolean }, moment: Moment): Change[] {
  const summary = summarize(data, moment.today);
  const view = summary.goals.find(({ goal }) => goal.id === id);
  if (!view || view.goal.accountId === place) return [];
  const { goal, holds, inside } = view;
  const bank = bankIn(data, summary);
  if (!moved || !holds || !bank) return [put('goal', { ...goal, accountId: place })];
  // From one place to the other, by way of your bank.
  if (!inside && place) return chain(data, (d) => placeGoal(d, id, undefined, { moved, ...options }, moment), (d) => placeGoal(d, id, place, { moved, ...options }, moment));
  const cents = inside ? holds : -holds;
  return [
    put('goal', { ...goal, accountId: place, saved: goal.saved - cents }),
    ...transfer(data, bank, -cents, { parts: [{ id, cents }], with: inside ? place : goal.accountId }, weekOf(summary), moment, options),
  ];
}

export type Bought = { txId: Id } | (Omit<QuickEntry, 'accountId'> & { /** Nothing for cash. */ accountId?: Id | undefined });

/** Links the purchase to the goal. The goal pays what it can, the rest is from your week like any other purchase. */
export function buyWithGoal(data: VaultData, id: Id, what: Bought, moment: Moment): Change[] {
  const { goals } = summarize(data, moment.today);
  const view = goals.find(({ goal }) => goal.id === id);
  if (!view) return [];
  const { goal, holds, inside } = view;
  const added = 'txId' in what ? [] : what.accountId ? quickAdd(data, { note: goal.name, ...what, accountId: what.accountId }, moment.now) : quickCash(data, { note: goal.name, ...what }, moment);
  const tx = 'txId' in what ? data.transaction.get(what.txId) : added.find((change) => change.kind === 'transaction' && change.value?.source === 'quick')?.value as Transaction | undefined;
  const cents = tx ? Math.min(holds, -tx.cents) : 0;
  if (!tx || tx.goal || cents <= 0) return [];
  const from = !inside && goal.accountId !== tx.accountId ? goal.accountId : undefined;
  return [
    ...added.filter((change) => change.id !== tx.id),
    put('transaction', { ...tx, goal: { parts: [{ id, cents }], ...(from && { from }) } }),
    // One without a price just goes on.
    ...(goal.target ? [put('goal', { ...goal, bought: tx.date })] : []),
  ];
}

/** It wasn't for the goal after all. Money you only said you moved is removed instead. */
export function unlinkGoal(data: VaultData, txId: Id): Change[] {
  const tx = data.transaction.get(txId);
  if (!tx?.goal || (tx.goal.with && tx.source !== 'statement')) return [];
  return evened(data, [put('transaction', { ...tx, goal: undefined, since: undefined }), ...unmoved(data, [tx])]);
}

/** You bought it from your bank, and now the goal's money is there too. */
export function movedBack(data: VaultData, id: Id, moment: Moment, options: MoveOptions = {}): Change[] {
  const summary = summarize(data, moment.today);
  const view = summary.goals.find(({ goal }) => goal.id === id);
  const bank = bankIn(data, summary);
  if (!view?.toMove || !bank) return [];
  return transfer(data, bank, view.toMove, { parts: [{ id, cents: view.toMove }], with: view.toMoveFrom, back: true }, weekOf(summary), moment, options);
}

/** Which goal could cover what is missing for a bill, and with how much. The fullest one that is in your accounts. */
export function coverFor({ goals, week }: Pick<Summary, 'goals' | 'week'>): { view: GoalView; cents: Cents } | null {
  const view = goals.filter(({ inside, holds }) => inside && holds > 0).sort((a, b) => b.holds - a.holds)[0];
  return week.short && view ? { view, cents: Math.min(view.holds, week.short.cents) } : null;
}

export function coverFromGoal(data: VaultData, moment: Moment): Change[] {
  const cover = coverFor(summarize(data, moment.today));
  return cover ? moveMoney(data, cover.view.goal.id, -cover.cents, moment) : [];
}
