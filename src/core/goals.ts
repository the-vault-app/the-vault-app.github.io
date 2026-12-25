import type { Account, Goal, Id, Transaction } from '../data/model';
import { paidByGoal } from './balances';
import { addDays, diffDays, type ISODate } from './dates';
import { type Cents, sum } from './money';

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
  /** Its date passed before it was full. */
  overdue: boolean;
  /** Already put away for this week. */
  put: Cents;
  answered: boolean;
  /** What it still gets this week, and what it would without the bills. */
  week: Cents;
  wants: Cents;
  ready: ISODate | null;
  /** You bought it from another account, and its money still has to follow. */
  toMove: Cents;
}

/** Where every goal stands, the oldest first. What it gets each week depends on the bills, so that comes later. */
export function goalViews(goals: Iterable<Goal>, accounts: readonly Account[], txs: readonly Transaction[], today: ISODate, weekStart: ISODate): GoalView[] {
  const isElsewhere = (id: Id | undefined) => accounts.some((account) => account.id === id && !account.spendable);
  return [...goals]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((goal) => {
      const own = txs.flatMap((tx) => {
        const parts = tx.goal?.parts.filter(({ id }) => id === goal.id) ?? [];
        return parts.length ? [{ link: tx.goal!, cents: sum(parts.map(({ cents }) => cents)), paid: paidByGoal(tx) }] : [];
      });
      const moved = own.filter(({ link }) => link.with);
      const bought = own.filter(({ link }) => !link.with).map(({ link, cents, paid }) => ({ link, cents: Math.min(cents, paid) }));
      const saved = goal.saved + sum(moved.filter(({ link }) => !link.back).map(({ cents }) => cents));
      const used = (goal.spent ?? 0) + sum(bought.map(({ cents }) => cents));
      const left = goal.target === undefined ? null : Math.max(0, goal.target - saved);
      const waiting = sum(bought.filter(({ link }) => isElsewhere(link.from)).map(({ cents }) => cents));
      const back = sum(moved.filter(({ link }) => link.back).map(({ cents }) => cents));
      return {
        goal,
        holds: Math.max(0, saved - used),
        saved,
        used,
        left,
        inside: !isElsewhere(goal.accountId),
        overdue: !!goal.by && goal.by < today && left !== 0,
        put: sum((goal.puts ?? []).filter(({ week }) => week === weekStart).map(({ cents }) => cents)),
        answered: !!goal.answered && goal.answered >= weekStart,
        week: 0,
        wants: 0,
        ready: null,
        toMove: Math.max(0, waiting - back),
      };
    });
}

export const needOf = ({ goal: { id, weekly, by }, left, overdue, put, answered }: GoalView): GoalNeed => ({ id, left, weekly, by: overdue ? undefined : by, put, answered });
