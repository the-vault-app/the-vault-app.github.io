import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { type Nudge, nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { setBalances, snooze } from '../../src/data/actions';
import { buyWithGoal, movedBack, putAway, skipWeek } from '../../src/data/goals';
import { type Change, type Goal, put, type VaultData } from '../../src/data/model';
import { account, and, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

const NOW = Date.UTC(2030, 10, 4, 15);
const SUNDAY = '2030-11-03';
const at = (today: ISODate) => ({ today, now: NOW });
const calm = settings({ checkedWeek: FRIDAY, lastBackupAt: NOW });
const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', saved: 0, createdAt: 1, ...more });
const tfsa = account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 50000, order: 5 });
const old = batch('2030-10-01', '2030-10-30');
const asked = (data: VaultData, today: ISODate = SUNDAY) => nudges(data, summarize(data, today), NOW);
const ids = (data: VaultData, today?: ISODate) => asked(data, today).map(({ id }) => id);
const find = <K extends Nudge['id']>(data: VaultData, id: K, today?: ISODate) => asked(data, today).find((one): one is Extract<Nudge, { id: K }> => one.id === id);

describe('what Home asks about your goals', () => {
  const two = world(calm, account(), old, goal({ weekly: 2000 }), goal({ id: 'tires', name: 'Tires', weekly: 1000, createdAt: 2 }), goal({ id: 'free', name: 'Any day', createdAt: 3 }));

  test('once a week, one card for all of them, until you answer', () => {
    expect(find(two, 'goals')).toMatchObject({ cents: 3000, goals: [{ goal: { id: 'pc' } }, { goal: { id: 'tires' } }], unsure: false });
    expect(ids(and(two, ...putAway(two, at(SUNDAY))))).toEqual([]);
    expect(ids(and(two, ...skipWeek(two, at(SUNDAY))))).toEqual([]);
    // The bank's file is a week behind by then, and it brings the balance too.
    expect(ids(and(two, ...skipWeek(two, at(SUNDAY))), addDays(FRIDAY, 7))).toEqual(['fetch']);
  });

  test('after the balances are checked, and after the pay is in', () => {
    const fresh = and(two, settings({ lastBackupAt: NOW }));
    expect(ids(fresh)).toEqual(['check']);
    expect(ids(and(fresh, ...snooze(fresh, 'check', addDays(SUNDAY, 1), SUNDAY)))).toEqual(['goals']);
    const paid = and(two, settings({ checkedWeek: FRIDAY, lastBackupAt: NOW, mode: 'pay', modeSince: '2030-10-20', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY } }), account({ balanceDate: '2030-10-31' }));
    expect(ids(paid)).toEqual(['payday']);
    // "Not yet": there is nothing to put away before it comes.
    expect(ids(and(paid, ...snooze(paid, 'payday', addDays(SUNDAY, 1), SUNDAY)))).toEqual([]);
  });

  test('nothing to ask when the bills take everything', () => {
    const tight = and(two, repeat({ cents: 120000, anchor: '2030-11-20', cadence: 'yearly' }));
    expect(ids(tight)).toEqual([]);
  });

  test('kept in the TFSA: it asks about the balance you typed since Friday', () => {
    const kept = world(calm, account({ balanceDate: '2030-10-31' }), tfsa, old, goal({ accountId: 'tfsa', weekly: 2000 }));
    expect(find(kept, 'goals')).toMatchObject({ cents: 2000, unsure: false });
    const typed = and(kept, ...setBalances(kept, [{ accountId: 'chq', cents: 118000 }], at(SUNDAY)));
    expect(find(typed, 'goals')).toMatchObject({ unsure: true });
    // With a balance from the bank there is no doubt: its line would be here.
    expect(find(and(kept, account({ balanceDate: SUNDAY, balanceFrom: 'statement' })), 'goals')).toMatchObject({ unsure: false });
    expect(find(and(typed, goal({ weekly: 2000 })), 'goals')).toMatchObject({ unsure: false });
  });

  test('a bank line that looks like it: that is asked instead, once', () => {
    const line = tx('2030-11-02', -2000, { id: 'line', source: 'statement', merchant: 'interac-out' });
    const kept = world(calm, account(), tfsa, old, goal({ accountId: 'tfsa', weekly: 2000 }), line);
    expect(asked(kept)).toMatchObject([{ id: 'found', tx: { id: 'line' }, goals: [{ goal: { id: 'pc' } }] }]);
    expect(ids(and(kept, ...snooze(kept, 'goal:line', addDays(SUNDAY, 14), SUNDAY)))).toEqual(['goals']);
  });

  test('a date that passed asks for a new one', () => {
    const late = world(calm, account(), old, goal({ target: 60000, saved: 20000, by: '2030-10-31' }));
    expect(asked(late)).toMatchObject([{ id: 'goal-date', view: { goal: { id: 'pc' } } }]);
  });

  test('bought from your bank while the goal is in the TFSA', () => {
    const kept = world(calm, account({ balanceDate: '2030-10-31' }), tfsa, old, goal({ accountId: 'tfsa', saved: 30000, target: 30000 }));
    const bought = and(kept, ...buyWithGoal(kept, 'pc', { cents: 30000, accountId: 'chq', date: SUNDAY }, at(SUNDAY)));
    expect(asked(bought)).toMatchObject([{ id: 'goal-back', view: { toMove: 30000, toMoveFrom: 'tfsa' }, unsure: false }]);
    expect(ids(and(bought, ...movedBack(bought, 'pc', at(SUNDAY))))).toEqual([]);
  });

  test('a bill that cannot be covered offers the fullest goal', () => {
    const short = world(calm, account({ balance: 50000 }), tfsa, old, goal({ saved: 5000 }), goal({ id: 'trip', name: 'Trip', saved: 30000, createdAt: 2 }), goal({ id: 'far', saved: 40000, accountId: 'tfsa', createdAt: 3 }), repeat({ cadence: 'yearly', anchor: '2030-11-12', cents: 30000 }));
    expect(find(short, 'short')).toMatchObject({ cents: 15000, cover: { view: { goal: { id: 'trip' } }, cents: 15000 } });
    expect(find(and(short, put('goal', { id: 'trip', name: 'Trip', saved: 0, createdAt: 2 }), goal()), 'short')).toBeUndefined();
    expect(find(world(calm, account({ balance: 10000 }), repeat({ cadence: 'yearly', anchor: '2030-11-12', cents: 30000 })), 'short')).toMatchObject({ cover: null });
  });
});
