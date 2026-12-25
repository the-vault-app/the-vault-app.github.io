import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { type GoalNeed, readyOn, shareOut } from '../../src/core/goals';
import { planWeek, type WeekInput } from '../../src/core/weekly';
import { FRIDAY } from '../fixtures/world';

const need = (more: Partial<GoalNeed> = {}): GoalNeed => ({ id: 'pc', left: null, put: 0, answered: false, ...more });
const lots = (weeks: number) => Array.from({ length: weeks }, () => Infinity);
const weeksOf = (one: GoalNeed, weeks = 4) => shareOut([one], FRIDAY, lots(weeks)).map((week) => week.get(one.id) ?? 0);

describe('what a goal gets each week', () => {
  test('its amount, and at the end only what is left', () => {
    expect(weeksOf(need({ weekly: 2000, left: 5000 }))).toEqual([2000, 2000, 1000, 0]);
    expect(weeksOf(need({ weekly: 2000 }))).toEqual([2000, 2000, 2000, 2000]);
  });

  test('with a date, what it takes to be full by then, in whole dollars', () => {
    // Four Fridays, the last one on the day itself.
    expect(weeksOf(need({ by: addDays(FRIDAY, 21), left: 10050 }), 5)).toEqual([2600, 2500, 2500, 2450, 0]);
    expect(weeksOf(need({ by: addDays(FRIDAY, 6), left: 10050 }))).toEqual([10050, 0, 0, 0]);
  });

  test('nothing once its date has passed, when it is full, or without a plan', () => {
    expect(weeksOf(need({ by: addDays(FRIDAY, -1), left: 10000 }))).toEqual([0, 0, 0, 0]);
    expect(weeksOf(need({ weekly: 2000, left: 0 }))).toEqual([0, 0, 0, 0]);
    expect(weeksOf(need({ left: 10000 }))).toEqual([0, 0, 0, 0]);
  });

  test('a week you answered for asks nothing more', () => {
    expect(weeksOf(need({ weekly: 2000, answered: true }))).toEqual([0, 2000, 2000, 2000]);
    // Skipped: a goal with a date catches up by itself.
    expect(weeksOf(need({ by: addDays(FRIDAY, 21), left: 9000, answered: true }))).toEqual([0, 3000, 3000, 3000]);
  });

  test('what you put in by hand this week counts for this week', () => {
    expect(weeksOf(need({ weekly: 2000, put: 1500 }))).toEqual([500, 2000, 2000, 2000]);
    expect(weeksOf(need({ weekly: 2000, put: 5000 }))).toEqual([0, 2000, 2000, 2000]);
    expect(weeksOf(need({ by: addDays(FRIDAY, 21), left: 8000, put: 2000 }))).toEqual([500, 2500, 2500, 2500]);
  });

  test('only what the bills leave, the oldest goal first. The rest comes later', () => {
    const two = [need({ id: 'a', weekly: 2000, left: 3000 }), need({ id: 'b', weekly: 1000 })];
    const weeks = shareOut(two, FRIDAY, [2500, 2500, 9000, 9000]);
    expect(weeks.map((week) => [week.get('a') ?? 0, week.get('b') ?? 0])).toEqual([[2000, 500], [0, 0], [1000, 1000], [0, 1000]]);
    expect(shareOut(two, FRIDAY, [-100, -100]).flatMap((week) => [...week.values()])).toEqual([]);
  });

  test('the week it is ready', () => {
    expect(readyOn(need({ weekly: 2000, left: 5000 }), FRIDAY)).toBe(addDays(FRIDAY, 14));
    expect(readyOn(need({ weekly: 2000, left: 5000, answered: true }), FRIDAY)).toBe(addDays(FRIDAY, 21));
    expect(readyOn(need({ by: addDays(FRIDAY, 24), left: 9000 }), FRIDAY)).toBe(addDays(FRIDAY, 21));
    expect(readyOn(need({ weekly: 2000 }), FRIDAY)).toBeNull();
    expect(readyOn(need({ left: 5000 }), FRIDAY)).toBeNull();
    expect(readyOn(need({ left: 0 }), FRIDAY)).toBeNull();
    // A cent a week for a house.
    expect(readyOn(need({ weekly: 1, left: 90000000 }), FRIDAY)).toBeNull();
  });
});

const plan = (more: Partial<WeekInput>) => planWeek({ today: FRIDAY, available: 40000, spent: 0, bills: [], until: addDays(FRIDAY, 27), ...more });

describe('goals in the weekly number', () => {
  test('they come off every week until the plan ends', () => {
    const week = plan({ goals: [need({ weekly: 2000 })] });
    expect(week).toMatchObject({ allowance: 8000, limit: { goals: 8000 }, squeezed: false });
    expect([...week.goals]).toEqual([['pc', 2000]]);
  });

  test('bills go first: a goal never leaves one short', () => {
    const week = plan({ bills: [{ date: addDays(FRIDAY, 25), cents: 37000 }], goals: [need({ weekly: 2000 })] });
    expect(week).toMatchObject({ allowance: 0, short: null, squeezed: true, free: 3000 });
    expect([...week.goals]).toEqual([['pc', 2000]]);
    const none = plan({ bills: [{ date: addDays(FRIDAY, 25), cents: 45000 }], goals: [need({ weekly: 2000 })] });
    // It isn't the goals that leave nothing here.
    expect(none).toMatchObject({ allowance: 0, squeezed: false, free: 0 });
    expect([...none.goals]).toEqual([]);
  });
});

describe('goals that take everything', () => {
  const all = [need({ weekly: 40000 })];

  test('what you already spent this week doesn’t hide it', () => {
    // 50 spread over 4 weeks looks like an amount for the week, but there's nothing more to come.
    expect(plan({ available: 35000, spent: 5000, goals: all })).toMatchObject({ allowance: 1250, safe: 0, next: 0, squeezed: true });
  });

  test('it isn’t them when the bills leave nothing anyway, or when you spent your week', () => {
    expect(plan({ available: 35000, spent: 5000, bills: [{ date: addDays(FRIDAY, 6), cents: 35000 }], goals: all })).toMatchObject({ safe: 0, next: 0, squeezed: false });
    expect(plan({ available: 28000, spent: 12000, goals: [need({ weekly: 2000 })] })).toMatchObject({ safe: 0, squeezed: false });
    expect(plan({ available: 28000, spent: 12000, until: addDays(FRIDAY, 6), goals: [need({ weekly: 30000 })] })).toMatchObject({ next: null, squeezed: false });
  });
});

// The promises of the plan, with random made-up money.
describe('whatever the money looks like', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));

  test('putting away, skipping, buying and dreaming bigger do what they say', () => {
    const wrong: string[] = [];
    for (let i = 0; i < 6000 && wrong.length < 5; i++) {
      const into = int(0, 6);
      const today = addDays(FRIDAY, into);
      const weeks = int(4, 14);
      const available = int(0, 600000);
      const spent = random() < 0.5 ? 0 : int(0, 30000);
      const bills = Array.from({ length: int(0, 12) }, () => ({ date: addDays(FRIDAY, int(into + 1, weeks * 7 + 20)), cents: int(500, 40000) }));
      const paid = random() < 0.5 ? int(20000, 90000) : 0;
      const step = random() < 0.5 ? 7 : 14;
      const first = int(1, step);
      const pay = paid ? Array.from({ length: Math.floor((weeks * 7) / step) }, (_, n) => ({ date: addDays(today, first + n * step), cents: paid })) : [];
      const usual = Math.max(1, Math.floor((paid * 7) / step - bills.reduce((all, { cents }) => all + cents, 0) / weeks));
      const cap = paid ? usual : null;
      const one = (id: string): GoalNeed => {
        const left = random() < 0.7 ? int(1, 200000) : null;
        const dated = left !== null && random() < 0.4;
        return { id, left, put: random() < 0.2 ? int(0, 4000) : 0, answered: random() < 0.15, ...(dated ? { by: addDays(FRIDAY, int(-3, 150)) } : random() < 0.9 && { weekly: int(100, 15000) }) };
      };
      const goals = Array.from({ length: int(1, 3) }, (_, n) => one(`g${n}`));
      const see = (list: readonly GoalNeed[], more: Partial<WeekInput> = {}) => planWeek({ today, available, spent, bills, pay, until: addDays(FRIDAY, weeks * 7 - 1), cap, goals: list, ...more });
      const say = (what: string, ...about: unknown[]) => wrong.push(`${i} ${what}: ${JSON.stringify(about)} with ${JSON.stringify({ today, weeks, available, spent, bills, paid, step, cap, goals })}`);

      const none = see([]);
      const open = see(goals);
      const sum = [...open.goals.values()].reduce((all, cents) => all + cents, 0);
      const answer = (given: (id: string) => number) => goals.map((goal): GoalNeed => {
        const cents = given(goal.id);
        return goal.answered ? goal : { ...goal, answered: true, put: goal.put + cents, left: goal.left === null ? null : goal.left - cents };
      });
      const number = ({ allowance, safe, over, next }: typeof open) => JSON.stringify([allowance, safe, over, next]);

      const done = see(answer((id) => open.goals.get(id) ?? 0), { available: available - sum });
      if (number(done) !== number(open)) say('putting it away moved the week', number(open), number(done));
      const skip = see(answer(() => 0));
      // A goal with a date rounds up to whole dollars, so all weeks together can be under a dollar off.
      if (skip.safe < open.safe - (goals.some(({ by }) => by) ? 99 : 0)) say('skipping lowered the week', open.safe, skip.safe);
      if (open.safe > none.safe) say('a goal raised the week', none.safe, open.safe);
      const more = see(goals.map((goal) => ({ ...goal, ...(goal.weekly && { weekly: goal.weekly * 2 }) })));
      if (more.safe > open.safe) say('a bigger goal raised the week', open.safe, more.safe);
      if (JSON.stringify(none.short) !== JSON.stringify(open.short) || JSON.stringify(none.short) !== JSON.stringify(done.short)) say('a goal left a bill short', none.short, open.short, done.short);
      if (sum > open.free) say('more than the bills leave', sum, open.free);
      const later = int(0, 5000);
      const spend = see(goals, { available: available - later, spent: spent + later });
      if (spend.safe > open.safe) say('spending raised the week', open.safe, spend.safe);
    }
    expect(wrong).toEqual([]);
  });

  test('every cent goes to a goal once, and never past its price', () => {
    for (let i = 0; i < 3000; i++) {
      const left = int(0, 90000);
      const by = addDays(FRIDAY, int(0, 200)) as ISODate;
      const got = weeksOf(need(random() < 0.5 ? { by, left } : { weekly: int(1, 9000), left }), 40);
      const total = got.reduce((all, cents) => all + cents, 0);
      expect(total).toBeLessThanOrEqual(left);
      if (left && readyOn(need({ by, left }), FRIDAY)! > by) throw new Error(`late for ${by}`);
    }
  });
});
