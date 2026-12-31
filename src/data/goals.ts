import { fromBank } from '../core/balances';
import { addDays, type ISODate, maxDate, minDate, weekStartOf } from '../core/dates';
import { bankFor, comingBack, coverFor, type GoalView, mostIn } from '../core/goals';
import { type Cents, sum } from '../core/money';
import { summarize, type Summary } from '../core/summary';
import { evened, explain, type Moment, movesOf, placed, putBy, quickAdd, quickCash, type QuickEntry, unmoved } from './actions';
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

/** The goal, with this much more put away for this week, up to what it still wants. Below zero when it came back out. */
function counted(goal: Goal, week: ISODate, cents: Cents, wants: Cents, tx?: Id): Goal {
  const before = goal.puts?.find((one) => one.week === week);
  const others = (goal.puts ?? []).filter((one) => one.week !== week && one.week > addDays(week, -7 * PUT_WEEKS));
  const moves = [...(before ? movesOf(before) : []), { cents, most: (before?.cents ?? 0) + Math.max(0, wants), ...(tx && { tx }) }];
  return { ...goal, puts: [...others, { week, cents: putBy(moves), moves }] };
}

/** Money that went to where goals are kept, or came back. The bank's own line takes its place later. */
function transfer(data: VaultData, bank: Account, cents: Cents, goal: GoalLink, since: ISODate, { today, now }: Moment, { inBalance = false }: MoveOptions, id = newId()): Change[] {
  const tx: Transaction = {
    id,
    accountId: bank.id,
    // Not in the balance yet: it has to count on top of it.
    date: inBalance ? minDate(today, bank.balanceDate) : maxDate(today, bank.balanceDate),
    // You can say it days after you did it.
    since,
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
  return explain(data, bank, tx);
}

/** Friday's question: everything your goals get this week. For the ones kept elsewhere you moved the money yourself, in one go. */
export function putAway(data: VaultData, moment: Moment, options: MoveOptions = {}): Change[] {
  const summary = summarize(data, moment.today);
  const week = weekOf(summary);
  const asked = summary.goals.filter((view) => view.week > 0);
  const answer = (view: GoalView, saved: Cents, tx?: Id) => put('goal', { ...counted(view.goal, week, view.week, view.week, tx), saved: view.goal.saved + saved, answered: week });
  const bank = bankFor(summary);
  const places = [...new Set(asked.filter(({ inside }) => !inside).map(({ goal }) => goal.accountId!))];
  return chain(
    data,
    () => asked.filter(({ inside }) => inside).map((view) => answer(view, view.week)),
    ...places.map((place) => (now: VaultData): Change[] => {
      const there = asked.filter(({ inside, goal }) => !inside && goal.accountId === place);
      if (!bank) return [];
      const parts = there.map((view) => ({ id: view.goal.id, cents: view.week }));
      const id = newId();
      return [...there.map((view) => answer(view, 0, id)), ...transfer(now, bank, -sum(parts.map(({ cents }) => cents)), { parts, with: place, yes: true }, week, moment, options, id)];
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
  const cents = wanted > 0 ? Math.min(wanted, options.inBalance ? mostIn(summary, view) : summary.week.free) : -Math.min(-wanted, view.holds);
  if (!cents) return [];
  const week = weekOf(summary);
  const tx = newId();
  const goal = counted(view.goal, week, cents, view.wants, view.inside ? undefined : tx);
  if (view.inside) return [put('goal', { ...goal, saved: goal.saved + cents })];
  const bank = bankFor(summary);
  if (!bank) return [];
  // What is in your bank already doesn't have to be moved first.
  const here = Math.min(view.here, Math.max(0, -cents));
  const away = cents + here;
  return [
    put('goal', here ? { ...goal, saved: goal.saved - here, returned: (goal.returned ?? 0) - here } : goal),
    ...(away ? transfer(data, bank, -away, { parts: [{ id, cents: away }], with: goal.accountId }, week, moment, options, tx) : []),
  ];
}

/** The bank already shows the money you moved: that line is the one, so nothing is added. */
export function linkMove(data: VaultData, txId: Id, { today }: Pick<Moment, 'today'>): Change[] {
  const summary = summarize(data, today);
  if (summary.found?.tx.id !== txId) return [];
  const { tx, parts } = summary.found;
  const week = weekOf(summary);
  const goals = parts.map(({ id, cents }) => ({ goal: data.goal.get(id)!, cents }));
  return [
    put('transaction', { ...moved(tx), since: week, goal: { parts, with: goals[0]!.goal.accountId, yes: true } }),
    ...goals.map(({ goal, cents }) => put('goal', { ...counted(goal, week, cents, cents, tx.id), answered: week })),
  ];
}

const moved = (tx: Transaction): Transaction => ({ ...tx, kind: 'transfer', incomeType: undefined, unsure: undefined, categoryBy: 'you' });

/** Keeps a goal somewhere else from now on. What it holds moved with it, or was there all along. */
export function placeGoal(data: VaultData, id: Id, place: Id | undefined, { moved: isMoved, ...options }: MoveOptions & { moved: boolean }, moment: Moment): Change[] {
  const summary = summarize(data, moment.today);
  const view = summary.goals.find(({ goal }) => goal.id === id);
  if (!view || view.goal.accountId === place) return [];
  const { holds, here, inside } = view;
  const bank = bankFor(summary);
  // From now on it's all in one place.
  const stays = put('goal', { ...view.goal, accountId: place, placedBy: undefined, returned: (view.goal.returned ?? 0) - view.over || undefined });
  if (!isMoved || !holds || !bank) return [stays];
  // From one place to the other, by way of your bank.
  if (!inside && place) return chain(data, (d) => placeGoal(d, id, undefined, { moved: isMoved, ...options }, moment), (d) => placeGoal(d, id, place, { moved: isMoved, ...options }, moment));
  const cents = inside ? holds : here - holds;
  if (!cents) return [stays];
  const { accountId: was, placedBy: by } = view.goal;
  const tx = newId();
  const link: GoalLink = { parts: [{ id, cents }], with: inside ? place : was, placed: { cents, was, by, over: view.over } };
  return [put('goal', placed(view.goal, tx, link, cents)), ...transfer(data, bank, -cents, link, weekOf(summary), moment, options, tx)];
}

export type Bought = { txId: Id } | (Omit<QuickEntry, 'accountId'> & { /** Nothing for cash. */ accountId?: Id | undefined });

/** Links the purchase to the goal. The goal pays what it can, the rest is from your week like any other purchase. */
export function buyWithGoal(data: VaultData, id: Id, what: Bought, { today, now }: Moment, { inBalance = false }: MoveOptions = {}): Change[] {
  const account = 'txId' in what ? undefined : data.account.get(what.accountId ?? '');
  const moment = { today, now: inBalance && account ? account.balanceAt - 1 : now };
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
    put('transaction', { ...tx, goal: { parts: [{ id, cents }], ...(from && { from }), ...(goal.target && { done: true }) } }),
    // One without a price just goes on.
    ...(goal.target ? [put('goal', { ...goal, bought: tx.date })] : []),
  ];
}

/** It wasn't for the goal after all. Money you only said you moved is removed instead. */
export function unlinkGoal(data: VaultData, txId: Id): Change[] {
  const tx = data.transaction.get(txId);
  if (!tx?.goal || (tx.goal.with && !fromBank(tx))) return [];
  return evened(data, [put('transaction', { ...tx, goal: undefined, since: undefined }), ...unmoved(data, [tx])]);
}

/** You bought it from your bank, and now the goal's money is there too. When the bank already shows it, that line is the one. */
export function movedBack(data: VaultData, id: Id, moment: Moment, options: MoveOptions = {}): Change[] {
  const summary = summarize(data, moment.today);
  const view = summary.goals.find(({ goal }) => goal.id === id);
  const bank = bankFor(summary);
  const back = view && comingBack(view, summary);
  if (!back || !bank) return [];
  const link: GoalLink = { parts: [{ id, cents: view.toMove }], with: view.toMoveFrom, back: true };
  if (back.line) return [put('transaction', { ...moved(back.line), goal: link })];
  return transfer(data, bank, view.toMove, link, back.since, moment, options);
}

/** A bill can't be covered: takes what is missing out of a goal. */
export function coverFromGoal(data: VaultData, moment: Moment): Change[] {
  const cover = coverFor(summarize(data, moment.today));
  return cover ? moveMoney(data, cover.view.goal.id, -cover.cents, moment) : [];
}
