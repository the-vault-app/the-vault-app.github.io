import type { Account, Goal, GoalLink, Id, Transaction } from '../data/model';
import { gapEnd, paidByGoal } from './balances';
import { addDays, diffDays, type ISODate, weekStartOf } from './dates';
import { type Cents, sum } from './money';
import { payerIn } from './payments';
import type { Summary } from './summary';

/** What a goal still wants. */
export interface GoalNeed {
  id: Id;
  /** Missing until it's full. Null when it has no price: it just grows. */
  left: Cents | null;
  /** Either an amount a week, or a date to be full by. */
  weekly?: Cents | undefined;
  by?: ISODate | undefined;
  /** What it got of this week's amount. */
  put: Cents;
  /** You said yes or no for this week. */
  answered: boolean;
}

/** What it wants in the week that starts on this Friday, with this much missing. */
function wantOf({ weekly, by }: GoalNeed, friday: ISODate, left: Cents): Cents {
  if (!by) return Math.min(left, weekly ?? 0);
  const fridays = Math.floor(diffDays(friday, by) / 7) + 1;
  return fridays < 1 ? 0 : Math.min(left, Math.ceil(left / fridays / 100) * 100);
}

/**
 * What every goal gets in each week, the oldest goal first. `rooms` is what the bills leave from each week on, all weeks before it included.
 * What doesn't fit comes later: the goal still misses it.
 */
export function shareOut(needs: readonly GoalNeed[], start: ISODate, rooms: readonly Cents[]): Map<Id, Cents>[] {
  const left = new Map(needs.map((need) => [need.id, need.left ?? Infinity]));
  let given = 0;
  return rooms.map((room, week) => {
    const got = new Map<Id, Cents>();
    for (const need of needs) {
      const missing = left.get(need.id)!;
      const [put, done] = week ? [0, false] : [need.put, need.answered];
      const want = done ? 0 : Math.min(missing, wantOf(need, addDays(start, 7 * week), missing + put) - put);
      const cents = Math.min(want, room - given);
      if (cents <= 0) continue;
      got.set(need.id, cents);
      left.set(need.id, missing - cents);
      given += cents;
    }
    return got;
  });
}

/** Ten years. After that it's a dream, not a plan. */
const FAR_WEEKS = 520;

/** The plan's weeks first, then as long as it takes, with nothing in the way. */
export const allWeeks = (needs: readonly GoalNeed[], start: ISODate, rooms: readonly Cents[] = []): Map<Id, Cents>[] =>
  shareOut(needs, start, Array.from({ length: FAR_WEEKS }, (_, week) => rooms[week] ?? Infinity));

/** The Friday it's full. Null when it never is, or already is. */
export function readyOn(need: GoalNeed, start: ISODate, weeks = allWeeks([need], start)): ISODate | null {
  if (!need.left) return null;
  let missing = need.left;
  const last = weeks.findIndex((week) => (missing -= week.get(need.id) ?? 0) <= 0);
  return last < 0 ? null : addDays(start, 7 * last);
}

export interface GoalView {
  goal: Goal;
  /** What is in it now. */
  holds: Cents;
  /** Everything put in, minus what was taken out. What it paid for is still in there. */
  saved: Cents;
  used: Cents;
  /** Missing until it's full. Null without a price. */
  left: Cents | null;
  /** Its money sits in the accounts you spend from. Otherwise in the one it's kept in. */
  inside: boolean;
  /** The part of what it holds that sits there: all of it, or what came back to your bank for a purchase it didn't pay after all. */
  here: Cents;
  /** Everything that came back to your bank and wasn't needed there. */
  over: Cents;
  /** You bought it. It has nothing left to save for. */
  bought: boolean;
  /** Its date passed before it was full. */
  overdue: boolean;
  /** Already put away for this week. */
  put: Cents;
  answered: boolean;
  /** What it still gets this week. `wants` is what it would get without the bills and without your answer. */
  week: Cents;
  wants: Cents;
  ready: ISODate | null;
  /** You bought it from another account, and its money still has to follow. When it's in several, one after the other. */
  toMove: Cents;
  toMoveFrom: Id | undefined;
  /** All of that together. */
  behind: Cents;
}

/** Where every goal stands, the oldest first. What it gets each week depends on the bills, so that comes later. */
export function goalViews(goals: Iterable<Goal>, accounts: readonly Account[], txs: readonly Transaction[], today: ISODate, weekStart: ISODate): GoalView[] {
  const isElsewhere = (id: Id | undefined) => accounts.some((account) => account.id === id && !account.spendable);
  return [...goals]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((goal) => {
      const own = txs.flatMap((tx) => {
        const parts = tx.goal?.parts.filter(({ id }) => id === goal.id) ?? [];
        return parts.length ? [{ tx, link: tx.goal!, cents: sum(parts.map(({ cents }) => cents)) }] : [];
      });
      const moved = own.filter(({ link }) => link.with);
      const bought = own.filter(({ link }) => !link.with).map(({ tx, link, cents }) => ({ tx, link, cents: Math.min(cents, paidByGoal(tx)) }));
      const saved = goal.saved + sum(moved.filter(({ link }) => !link.back).map(({ cents }) => cents));
      const used = (goal.spent ?? 0) + sum(bought.map(({ cents }) => cents));
      // An older one, from before it had a price, doesn't finish it.
      const isBought = !!goal.bought && (!!goal.spent || (used > 0 && bought.some(({ link }) => link.done)));
      const holds = Math.max(0, saved - used);
      const left = isBought ? 0 : goal.target === undefined ? null : Math.max(0, goal.target - holds);
      const elsewhere = bought.filter(({ link }) => isElsewhere(link.from)).sort((a, b) => (a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : a.tx.createdAt - b.tx.createdAt));
      const cameBack = moved.filter(({ link }) => link.back);
      const owed = (goal.owing ?? []).filter(({ id }) => isElsewhere(id));
      const waiting = sum([...owed, ...elsewhere].map(({ cents }) => cents));
      const back = sum(cameBack.map(({ cents }) => cents)) + (goal.returned ?? 0);
      const inside = !isElsewhere(goal.accountId);
      const over = Math.max(0, back - waiting);
      const behind = Math.max(0, waiting - back);
      // Each account owes what was bought with its money. What came back for nothing counts for the oldest.
      const from = (id: Id) => sum([...owed.filter((one) => one.id === id), ...elsewhere.filter(({ link }) => link.from === id)].map(({ cents }) => cents)) - sum(cameBack.filter(({ link }) => link.with === id).map(({ cents }) => cents));
      const owing = [...new Set([...owed.map(({ id }) => id), ...elsewhere.map(({ link }) => link.from!)])].map((id) => ({ id, cents: Math.max(0, from(id)) }));
      let spare = Math.max(0, sum(owing.map(({ cents }) => cents)) - behind);
      for (const one of owing) {
        const part = Math.min(one.cents, spare);
        one.cents -= part;
        spare -= part;
      }
      // The purchase can be gone, with the card it was on.
      const rest = behind - sum(owing.map(({ cents }) => cents));
      const last = inside ? owing[0]?.id : goal.accountId;
      if (rest > 0 && last) {
        const known = owing.find(({ id }) => id === last);
        if (known) known.cents += rest;
        else owing.push({ id: last, cents: rest });
      }
      const next = owing.find(({ cents }) => cents > 0);
      return {
        goal,
        holds,
        saved,
        used,
        left,
        inside,
        here: inside ? holds : Math.min(holds, over),
        over,
        bought: isBought,
        overdue: !!goal.by && goal.by < today && left !== 0,
        put: sum((goal.puts ?? []).filter(({ week }) => week === weekStart).map(({ cents }) => cents)),
        answered: !!goal.answered && goal.answered >= weekStart,
        week: 0,
        wants: 0,
        ready: null,
        toMove: next?.cents ?? behind,
        toMoveFrom: next?.id ?? owing[0]?.id,
        behind,
      };
    });
}

export const needOf = ({ goal: { id, weekly, by }, left, overdue, put, answered }: GoalView): GoalNeed => ({ id, left, weekly, by: overdue ? undefined : by, put, answered });

/** The same move with another amount. The first goals keep theirs. */
function spread(parts: GoalLink['parts'], total: Cents): GoalLink['parts'] {
  let left = Math.abs(total);
  return parts
    .map(({ id, cents }, i) => {
      const part = i === parts.length - 1 ? left : Math.min(Math.abs(cents), left);
      left -= part;
      return { id, cents: cents < 0 ? -part : part };
    })
    .filter(({ cents }) => cents);
}

/** What a transaction does for your goals once its amount is `cents`. A goal that paid all of a purchase still does, as far as it can. */
export function refit(tx: Transaction, cents: Cents, goals: Iterable<Goal>, txs: Iterable<Transaction>): GoalLink | undefined {
  const link = tx.goal;
  if (!link || cents === tx.cents) return link;
  if (link.with) {
    const first = link.first ?? link.parts;
    const parts = spread(first, cents);
    return { ...link, parts, first: first.length > 1 && JSON.stringify(parts) !== JSON.stringify(first) ? first : undefined };
  }
  const paid = paidByGoal(tx);
  const [part] = link.parts;
  if (!part) return link;
  if (link.first || paid < -tx.cents) {
    // It paid all it had.
    const most = (link.first ?? link.parts)[0]!.cents;
    const now = Math.min(most, Math.max(0, -cents));
    return { ...link, parts: [{ id: part.id, cents: now }], first: -cents <= most ? [{ id: part.id, cents: most }] : undefined };
  }
  const goal = [...goals].find(({ id }) => id === part.id);
  const spare = goal ? goalViews([goal], [], [...txs], '', '')[0]!.holds : 0;
  return { ...link, parts: [{ id: part.id, cents: Math.max(0, Math.min(-cents, paid + spare)) }] };
}

/** Money that went somewhere or came back, by the bank's words: not a purchase, not a card payment, not cash. */
const MOVES = ['transfer-out', 'interac-out', 'withdrawal', 'transfer-in', 'interac-in', 'deposit'];
export const looksMoved = ({ kind, merchant }: Pick<Transaction, 'kind' | 'merchant'>): boolean => MOVES.includes(merchant) || (kind === 'transfer' && merchant !== 'card-payment' && merchant !== 'cash-out');

/** The bank shows the money for your goals leaving before you said you moved it. `gets` is what this week would give them with that money still there. */
export function findMove(goals: readonly GoalView[], gets: (back: Cents) => ReadonlyMap<Id, Cents>, txs: readonly Transaction[], isOurs: (tx: Transaction) => boolean): { tx: Transaction; parts: { id: Id; cents: Cents }[] } | null {
  for (const tx of txs) {
    if (tx.source !== 'statement' || tx.goal || tx.cents >= 0 || !looksMoved(tx) || !isOurs(tx)) continue;
    const week = gets(-tx.cents);
    const waiting = goals.filter(({ goal, inside }) => !inside && week.get(goal.id));
    const places = [...new Set(waiting.map(({ goal }) => goal.accountId))].map((place) => waiting.filter(({ goal }) => goal.accountId === place));
    const group = [...places, ...waiting.map((view) => [view])].find((some) => sum(some.map(({ goal }) => week.get(goal.id)!)) === -tx.cents);
    if (group) return { tx, parts: group.map(({ goal: { id } }) => ({ id, cents: week.get(id)! })) };
  }
  return null;
}

/** Money that has to come back to your bank for what you bought: since when, the bank's own line if it's there, and whether a balance you typed may have felt it. */
export function comingBack({ goal, toMove, toMoveFrom }: GoalView, summary: Pick<Summary, 'accounts' | 'settings' | 'txs' | 'today'>): { since: ISODate; line: Transaction | undefined; mayHaveFelt: boolean } | null {
  const { accounts, txs } = summary;
  if (!toMove || !toMoveFrom) return null;
  const since = txs.filter((tx) => tx.goal?.from === toMoveFrom && tx.goal.parts.some(({ id }) => id === goal.id)).map(({ date }) => date).sort()[0] ?? goal.bought ?? addDays(summary.today, -BOUGHT_DAYS);
  const counts = new Set(accounts.filter(({ account }) => account.spendable).map(({ account }) => account.id));
  const line = txs.find((tx) => tx.source === 'statement' && !tx.goal && tx.cents === toMove && tx.date >= since && tx.incomeType !== 'pay' && looksMoved(tx) && counts.has(tx.accountId));
  const bank = bankFor(summary);
  return { since, line, mayHaveFelt: !line && bank?.balanceFrom === 'you' && bank.balanceDate >= since };
}

/** The bank account money for goals goes out of, and comes back to. */
export const bankFor = ({ accounts, settings }: Pick<Summary, 'accounts' | 'settings'>): Account | undefined => payerIn(accounts.map(({ account }) => account))(settings.pay ?? {});

/** The balance you typed this week may already have felt money you moved. */
export function mayHaveFelt(summary: Pick<Summary, 'accounts' | 'settings' | 'today'>): boolean {
  const bank = bankFor(summary);
  return bank?.balanceFrom === 'you' && bank.balanceDate >= weekStartOf(summary.today, summary.settings.weekStartsOn);
}

/** The most you can put in by hand: what the bills leave, or what was already gone when you typed your balance this week. */
export function mostIn(summary: Pick<Summary, 'accounts' | 'settings' | 'today' | 'txs' | 'week'>, { inside }: GoalView): Cents {
  const { txs, week } = summary;
  if (inside || !mayHaveFelt(summary)) return week.free;
  const bank = bankFor(summary)!;
  const gone = txs.filter((tx) => tx.source === 'adjustment' && tx.accountId === bank.id && tx.kind !== 'transfer' && gapEnd(tx, bank) >= week.start);
  return Math.max(week.free, ...gone.map(({ cents }) => -cents));
}

/** Which goal could cover what is missing for a bill, and with how much. The fullest one that is in your accounts. */
export function coverFor({ goals, week }: Pick<Summary, 'goals' | 'week'>): { view: GoalView; cents: Cents } | null {
  const view = goals.filter(({ here }) => here > 0).sort((a, b) => b.here - a.here)[0];
  return week.short && view ? { view, cents: Math.min(view.here, week.short.cents) } : null;
}

/** A purchase older than this was said long ago, or never will be. */
const BOUGHT_DAYS = 60;

/** Purchases that could be the thing this goal was for, the closest in price first. */
export function purchasesFor({ txs, links, accounts, today }: Pick<Summary, 'txs' | 'links' | 'accounts' | 'today'>, { goal, holds }: GoalView): Transaction[] {
  const price = goal.target ?? holds;
  const counts = new Set(accounts.filter(({ account }) => account.spendable || account.type === 'card').map(({ account }) => account.id));
  const off = ({ cents }: Transaction) => Math.abs(-cents - price);
  return txs
    .filter((tx) => tx.kind === 'expense' && tx.cents < 0 && -tx.cents * 2 >= price && !tx.goal && !links.has(tx.id) && tx.source !== 'adjustment' && counts.has(tx.accountId) && tx.date >= addDays(today, -BOUGHT_DAYS))
    .sort((a, b) => off(a) - off(b))
    .slice(0, 3);
}
