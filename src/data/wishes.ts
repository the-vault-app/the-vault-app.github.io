import { WAIT } from '../core/wishes';
import type { Cents } from '../core/money';
import { type Moment, quickAdd, quickCash } from './actions';
import { type Bought, type GoalDraft, saveGoal } from './goals';
import { type Change, drop, type Id, newId, put, type VaultData, type Wish } from './model';

/** Things you want, kept apart from your week until you decide. */

export function saveWish(data: VaultData, { name, cents }: { name: string; cents: Cents }, { now }: Pick<Moment, 'now'>, id?: Id): Change[] {
  const old = id && data.wish.get(id);
  const what = { name: name.trim(), cents };
  return [put('wish', old ? { ...old, ...what } : { id: newId(), ...what, decideAt: now + WAIT, createdAt: now })];
}

const change = (data: VaultData, id: Id, patch: Partial<Wish>): Change[] => {
  const wish = data.wish.get(id);
  return wish ? [put('wish', { ...wish, ...patch })] : [];
};

/** Another 48 hours. */
export const waitMore = (data: VaultData, id: Id, now: number): Change[] => change(data, id, { decideAt: now + WAIT });
/** Not anymore. */
export const leaveWish = (data: VaultData, id: Id, now: number): Change[] => change(data, id, { outcome: 'skipped', decidedAt: now });
/** Typed by mistake: it never was a wish. */
export const removeWish = (data: VaultData, id: Id): Change[] => (data.wish.has(id) ? [drop('wish', id)] : []);

/** Adds the purchase, or points to the one the bank already has. */
export function buyWish(data: VaultData, id: Id, what: Bought, moment: Moment): Change[] {
  const wish = data.wish.get(id);
  if (!wish) return [];
  const done = (txId: Id) => change(data, id, { outcome: 'bought', txId, decidedAt: moment.now });
  if ('txId' in what) return data.transaction.has(what.txId) ? done(what.txId) : [];
  const { accountId, ...entry } = { ...what, note: what.note || wish.name };
  const added = accountId ? quickAdd(data, { ...entry, accountId }, moment.now) : quickCash(data, entry, moment);
  const bought = added.find((one) => one.kind === 'transaction' && one.value?.source === 'quick');
  return bought ? [...added, ...done(bought.id)] : [];
}

export const wishToGoal = (data: VaultData, id: Id, draft: GoalDraft, moment: Moment): Change[] => [...saveGoal(data, draft, moment), ...change(data, id, { outcome: 'goal', decidedAt: moment.now })];
