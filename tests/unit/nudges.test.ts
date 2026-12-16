import { describe, expect, test } from 'vitest';
import { nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import type { Change } from '../../src/data/model';
import { account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

const MONDAY = '2030-11-04';
const NOW = Date.UTC(2030, 10, 4, 15);
const calm = { checkedWeek: FRIDAY, lastBackupAt: NOW };
const ids = (today: string, ...changes: Change[]) => {
  const data = world(...changes);
  return nudges(data, summarize(data, today), NOW).map((nudge) => nudge.id);
};

describe('what Home asks about', () => {
  test('nothing when all is well', () => {
    expect(ids(MONDAY, settings(calm), account(), batch('2030-10-01', '2030-10-31'))).toEqual([]);
  });

  test('a bill that cannot be covered comes first and says which one', () => {
    const data = world(settings(calm), account({ balance: 10000 }), repeat({ anchor: '2030-11-08' }), batch('2030-10-01', '2030-10-31'));
    expect(nudges(data, summarize(data, MONDAY), NOW)[0]).toMatchObject({ id: 'short', date: '2030-11-08', cents: 5000, bill: { repeat: { name: 'Piano' } } });
  });

  test('a new week asks to check the balances, once', () => {
    expect(ids('2030-11-08', settings(calm), account(), batch('2030-10-01', '2030-10-31'))).toEqual(['check']);
    expect(ids('2030-11-08', settings({ ...calm, checkedWeek: '2030-11-08' }), account(), batch('2030-10-01', '2030-10-31'))).toEqual([]);
  });

  test('without any statement, it suggests adding one', () => {
    expect(ids(MONDAY, settings(calm), account())).toEqual(['import']);
  });

  test('repeat payments found, and money in that needs a name', () => {
    const piano = ['2030-10-11', '2030-10-25'].map((date) => tx(date, -15000, { merchant: 'pret zed', categoryId: 'debt', source: 'statement' }));
    const gift = tx('2030-10-20', 5000, { unsure: true, merchant: 'interac-in', source: 'statement' });
    expect(ids(MONDAY, settings(calm), account(), batch('2030-10-01', '2030-10-31'), ...piano, gift)).toEqual(['sort', 'repeats']);
  });

  test('a first pay offers to switch, and a long silence offers to switch back', () => {
    const pay = tx(MONDAY, 80000, { incomeType: 'pay', merchant: 'paie', source: 'statement' });
    expect(ids(MONDAY, settings(calm), account(), batch('2030-10-01', '2030-10-31'), pay)).toEqual(['start-pay']);
    const paid = settings({ ...calm, checkedWeek: '2030-11-29', mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY } });
    expect(ids('2030-12-02', paid, account({ balanceDate: '2030-12-02' }), batch('2030-10-01', '2030-10-31'), pay)).toContain('stop-pay');
  });

  test('the target date is offered for a stretch three weeks ahead', () => {
    expect(ids(MONDAY, settings({ ...calm, target: '2030-11-24' }), account(), batch('2030-10-01', '2030-10-31'))).toEqual(['stretch']);
  });

  test('a backup is asked for after there is something to lose, then every 30 days', () => {
    const base = [account(), batch('2030-10-01', '2030-10-31')];
    expect(ids(MONDAY, settings({ ...calm, lastBackupAt: undefined }), ...base)).toEqual(['backup']);
    expect(ids(MONDAY, settings({ ...calm, lastBackupAt: NOW - 31 * 86_400_000 }), ...base)).toEqual(['backup']);
  });

  test('typing everything by hand for a week is also something to lose', () => {
    const typed = (days: number) => tx(MONDAY, -500, { createdAt: NOW - days * 86_400_000 });
    const never = settings({ ...calm, lastBackupAt: undefined });
    expect(ids(MONDAY, never, account(), typed(2))).toEqual(['import']);
    expect(ids(MONDAY, never, account(), typed(8), typed(1))).toEqual(['backup', 'import']);
    expect(ids(MONDAY, settings(calm), account(), typed(8))).toEqual(['import']);
  });

  test('what you put off stays away until its day', () => {
    const off = (until: string) => settings({ ...calm, lastBackupAt: undefined, snoozed: { backup: until } });
    const base = [account(), batch('2030-10-01', '2030-10-31')];
    expect(ids(MONDAY, off('2030-11-05'), ...base)).toEqual([]);
    expect(ids(MONDAY, off(MONDAY), ...base)).toEqual(['backup']);
  });
});
