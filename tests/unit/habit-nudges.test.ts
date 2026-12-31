import { describe, expect, test } from 'vitest';
import { addDays } from '../../src/core/dates';
import { START_WITH } from '../../src/core/nospend';
import { type Nudge, nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { saidAlert, saidBest } from '../../src/data/habits';
import { put, type Transaction, type VaultData, type Wish } from '../../src/data/model';
import { leaveWish, waitMore } from '../../src/data/wishes';
import { account, and, batch, FRIDAY, settings, tx, world } from '../fixtures/world';

/** Tuesday morning, everything else on Home answered. */
const TODAY = '2030-11-05';
const NOW = new Date(2030, 10, 5, 10).getTime();
const HOUR = 3_600_000;
const calm = settings({ checkedWeek: FRIDAY, lastBackupAt: NOW });
const read = batch('2030-10-01', '2030-11-04');
const line = (date: string, cents: number, more: Partial<Transaction> = {}) => tx(date, cents, { source: 'statement', merchant: 'resto bidule', categoryId: 'eating', ...more });
const wish = (more: Partial<Wish> = {}) => put('wish', { id: 'w', name: 'Headphones', cents: 5000, decideAt: NOW - HOUR, createdAt: NOW - 49 * HOUR, ...more });
const asked = (data: VaultData, now = NOW) => nudges(data, summarize(data, TODAY), now);
const ids = (data: VaultData, now?: number) => asked(data, now).map(({ id }) => id);
const twice = [line('2030-11-03', -1200), line('2030-11-03', -1200)];

describe('habits on Home', () => {
  test('a wish asks once its 48 hours are over, the oldest first', () => {
    const data = world(calm, account(), read, wish(), wish({ id: 'later', decideAt: NOW + HOUR }), wish({ id: 'first', decideAt: NOW - 2 * HOUR }));
    expect(asked(data)).toMatchObject([{ id: 'wish', view: { wish: { id: 'first' }, ready: true } }]);
    const next = and(data, ...leaveWish(data, 'first', NOW));
    expect(asked(next)).toMatchObject([{ id: 'wish', view: { wish: { id: 'w' } } }]);
    const last = and(next, ...waitMore(next, 'w', NOW));
    expect(ids(last)).toEqual([]);
    expect(ids(last, NOW + 2 * HOUR)).toEqual(['wish']);
  });

  test('one at a time: what happened to your money, then a wish', () => {
    const data = world(calm, account(), read, ...twice, wish());
    const [alert] = asked(data) as [Extract<Nudge, { id: 'alert' }>];
    expect(ids(data)).toEqual(['alert']);
    expect(alert.alert).toMatchObject({ kind: 'twice' });
    const next = and(data, ...saidAlert(data, alert.alert, TODAY));
    expect(ids(next)).toEqual(['wish']);
  });

  test('after what changes the number itself', () => {
    const data = world(settings({ lastBackupAt: NOW }), account({ balanceDate: '2030-10-20' }), wish());
    expect(ids(data)).toEqual(['check', 'wish', 'import']);
  });

  test('a new best without spending, said once', () => {
    const follow = settings({ checkedWeek: FRIDAY, lastBackupAt: NOW, noSpend: { categories: START_WITH } });
    const data = world(follow, account(), read, line('2030-10-24', -900), line('2030-10-28', -900), ...Array.from({ length: 11 }, (_, i) => line(addDays('2030-10-01', i * 2), -900 - i)));
    expect(asked(data)).toMatchObject([{ id: 'best', before: 3, since: '2030-10-29' }]);
    const said = and(data, ...saidBest(data, '2030-10-29', TODAY));
    expect(ids(said)).toEqual([]);
    expect(ids(and(said, line('2030-11-01', -900)))).toEqual([]);
  });
});
