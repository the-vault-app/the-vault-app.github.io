import { describe, expect, test } from 'vitest';
import { addDays, addMonths, type ISODate } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { addAccount, addLoan, addRepeat, editRepeat, payBill, quickAdd, setBalances, stopRepeat } from '../../src/data/actions';
import type { VaultData } from '../../src/data/model';
import { planDebt } from '../../src/data/planner';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import { account, and, settings, world } from '../fixtures/world';

/**
 * Someone with two bank accounts, two cards, a loan and two bills, who changes their mind a lot.
 * Whatever they do, a new plan never touches the money they have, and what the app said would go out is what goes out.
 */

const START: ISODate = '2031-01-03';
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

function wander(seed: number, days = 100): string[] {
  const next = random(seed * 7919);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const cents = (from: number, to: number) => from + Math.floor(next() * (to - from));
  const wrong: string[] = [];
  let n = 0;
  const now = () => 1e12 + ++n;
  const known = { balanceDate: START, balanceAt: 1, createdAt: 1 };
  let data: VaultData = world(
    settings({ target: '2031-12-31', modeSince: START }),
    account({ ...known, balance: cents(300000, 900000) }),
    account({ ...known, id: 'bmo', bank: 'bmo', balance: cents(100000, 400000), order: 1, last4: '7788' }),
  );
  data = and(data, ...addAccount(data, { name: 'A', bank: 'scotia', type: 'card', cents: -cents(20000, 300000), apr: pick([0, 20]) } as never, { today: START, now: now() }));
  data = and(data, ...addAccount(data, { name: 'B', bank: 'bmo', type: 'card', cents: -cents(5000, 90000), apr: 0 } as never, { today: START, now: now() }));
  data = and(data, ...addLoan(data, { name: 'Zed', bank: 'other', owed: cents(20000, 200000), apr: pick([0, 6]), payment: cents(4000, 30000), cadence: pick(['weekly', 'biweekly', 'monthly'] as const), next: addDays(START, cents(1, 20)) }, { today: START, now: now() }));
  data = and(data, ...addRepeat(data, { name: 'Phone', cents: cents(2000, 9000), cadence: 'monthly', anchor: addDays(START, cents(1, 28)), categoryId: 'phone' }, { today: START, now: now() }));
  data = and(data, ...addRepeat(data, { name: 'Gym', cents: cents(900, 4000), cadence: pick(['weekly', 'biweekly'] as const), anchor: addDays(START, cents(1, 12)), categoryId: 'fun', accountId: 'bmo' }, { today: START, now: now() }));
  const cards = [...data.account.values()].filter(({ type }) => type === 'card').map(({ id }) => id);
  const loan = [...data.account.values()].find(({ type }) => type === 'loan')!.id;

  const look = (date: ISODate) => {
    const summary = summarize(data, date);
    return { summary, balances: Object.fromEntries(summary.accounts.map(({ account: { id }, balance, card }) => [id, `${balance}${card ? ` ${card.carried}` : ''}`])), available: summary.money.available };
  };
  const steps: string[] = [];
  const say = (what: string) => wrong.push(`life ${seed}: ${what}\n    after ${steps.slice(-5).join(' / ')}`);

  for (let i = 0; i < days; i++) {
    const today = addDays(START, i);
    const moment = { today, now: now() };
    const roll = next();
    const debt = pick([...cards, loan]);
    const plan = [...data.recurring.values()].find(({ debtId, status }) => debtId === debt && status === 'confirmed');
    const before = look(today);

    // Changes of plan: they are about later, so not a cent moves today.
    let changes: ReturnType<typeof planDebt> | null = null;
    let from: ISODate | undefined;
    if (roll < 0.16 && debt !== loan) {
      const draft = { cents: cents(1000, 40000), next: addDays(today, next() < 0.1 ? 0 : cents(1, 28)), minimum: next() < 0.2, ...(next() < 0.4 && { payFrom: pick(['chq', 'bmo']) }) };
      steps.push(`${today} plan ${JSON.stringify(draft)}`);
      from = draft.next;
      changes = planDebt(data, debt, draft, moment);
    } else if (roll < 0.2 && plan && debt === loan) {
      const patch = next() < 0.5 ? { cents: cents(4000, 40000) } : { accountId: pick(['chq', 'bmo']) };
      steps.push(`${today} loan ${JSON.stringify(patch)}`);
      changes = editRepeat(data, plan.id, patch, moment);
    } else if (roll < 0.22 && plan) {
      steps.push(`${today} stop ${debt === loan ? 'loan' : 'card'}`);
      changes = stopRepeat(data, plan.id, moment);
    } else if (roll < 0.25) {
      const bill = pick([...data.recurring.values()].filter(({ debtId }) => !debtId));
      const patch = pick([{ cents: cents(900, 9000) }, { cents: cents(900, 9000) }, { accountId: pick(['chq', 'bmo']) }, { anchor: addDays(today, next() < 0.2 ? 0 : cents(1, 28)) }, null]);
      // A date close to one that was only assumed says that one came later, so there the money does move.
      const isLater = patch?.anchor && before.summary.billsBetween(addDays(patch.anchor, -10), today).some(({ repeat, status }) => repeat.id === bill?.id && status === 'assumed');
      if (bill?.status === 'confirmed' && !isLater) {
        steps.push(`${today} ${bill.name} ${patch ? JSON.stringify(patch) : 'stop'}`);
        from = patch?.anchor;
        changes = patch ? editRepeat(data, bill.id, patch, moment) : next() < 0.4 ? stopRepeat(data, bill.id, moment) : null;
      }
    }
    if (changes) {
      data = and(data, ...changes);
      const after = look(today);
      // One moved to today goes out today, so it has to be on today's list. Unless the next one is paid already: then the change is for the one after.
      const changed = changes.filter(({ kind }) => kind === 'recurring').map(({ id }) => id);
      const goesOut = after.summary.bills.some(({ repeat, due }) => changed.includes(repeat.id) && due === today);
      const ahead = before.summary.billsBetween(today, addDays(today, 60)).some(({ repeat, status }) => changed.includes(repeat.id) && status === 'paid');
      const nothingLeft = roll < 0.16 && !after.summary.debts.some(({ account: { id } }) => id === debt);
      if (from === today && !ahead) {
        if (!goesOut && !nothingLeft) say('a payment moved to today vanished');
      } else if (JSON.stringify([before.balances, before.available]) !== JSON.stringify([after.balances, after.available])) say(`a new plan moved money: ${JSON.stringify([before.balances, before.available])} became ${JSON.stringify([after.balances, after.available])}`);
    } else if (roll < 0.34) {
      const place = pick(['chq', 'bmo', ...cards]);
      steps.push(`${today} buy on ${place.slice(0, 4)}`);
      data = and(data, ...quickAdd(data, { cents: cents(300, 9000), accountId: place, date: today, categoryId: 'fun' }, moment.now));
    } else if (roll < 0.42) {
      // "I already paid it", all of it, a part or more.
      const bill = before.summary.billsBetween(today, addDays(today, 20)).find(({ status }) => status === 'due' && next() < 0.7);
      if (bill) {
        const amount = Math.max(100, Math.round(bill.cents * pick([1, 1, 1.02, 0.4, 1.3])));
        steps.push(`${today} paid ${amount} of ${bill.cents} for ${bill.due}`);
        data = and(data, ...payBill(data, { repeatId: bill.repeat.id, due: bill.due, cents: amount, planned: bill.cents, date: today, inBalance: false }, moment.now));
        const after = look(today);
        const had = before.summary.money.accounts - after.summary.money.accounts;
        if (had !== amount) say(`paying ${amount} took ${had}`);
      }
    } else if (roll < 0.5) {
      // Every balance is exactly what the app thought: nothing else may change.
      const views = before.summary.accounts.filter(() => next() < 0.5);
      const keys = (id: string) => before.summary.unproven.filter((one) => one.accountId === id && one.late).map(({ key }) => key);
      steps.push(`${today} confirm ${views.map(({ account: { id, type } }) => (type === 'card' || type === 'loan' ? type : id)).join()}`);
      data = and(data, ...setBalances(data, views.map(({ account: { id }, balance }) => ({ accountId: id, cents: balance, pending: keys(id) })), moment));
      const after = look(today);
      const round = (state: typeof before) => state.summary.accounts.map(({ balance }) => balance).join();
      if (round(before) !== round(after)) say(`confirming what it says changed it: ${round(before)} became ${round(after)}`);
    } else if (roll < 0.54) {
      // A card statement that agrees with the app, and asks for a payment. Taken back out, everything is as it was.
      const view = before.summary.accounts.find(({ account: { id } }) => id === pick(cards))!;
      if (view && view.balance < 0 && !data.import.size) {
        const [to, owed] = [today, -view.balance];
        steps.push(`${today} statement`);
        const review = reviewStatement(
          { bank: view.account.bank as 'scotia', type: 'card', from: addDays(to, -1), to, opening: -owed, closing: -owed, offBy: 0, lines: [], minPayment: Math.min(owed, cents(1000, 15000)), dueDate: addDays(to, 21) },
          data, { hash: `h${i}`, at: moment.now, into: undefined } as never,
        );
        const added = and(data, ...saveReview(review));
        const back = and(added, ...undoImport(review.batch, added));
        const [was, is] = [before, ((data = back), look(today))];
        if (JSON.stringify([was.balances, was.available]) !== JSON.stringify([is.balances, is.available])) say('a statement left something behind');
        data = added;
      }
    }

    // What it says goes out tomorrow is what goes out tomorrow.
    const tonight = look(today);
    const tomorrow = addDays(today, 1);
    const morning = look(tomorrow);
    const due = tonight.summary.billsBetween(tomorrow, tomorrow).filter(({ status }) => status === 'due');
    const expected = due.reduce((sum, bill) => sum + bill.cents, 0);
    const late = tonight.summary.bills.filter(({ status }) => status === 'late');
    if (!late.length) {
      const went = tonight.summary.money.accounts - morning.summary.money.accounts;
      if (went !== expected) say(`${tomorrow}: ${expected} was to go out, ${went} did`);
    }
    // The calendar and the debt itself tell the same story, late payments included.
    for (const view of tonight.summary.debts) {
      const left = tonight.summary.billsBetween(START, addMonths(today, 13)).filter(({ repeat, status }) => repeat.debtId === view.account.id && (status === 'due' || status === 'late'));
      const total = left.reduce((sum, bill) => sum + bill.cents, 0);
      const paying = (view.payoff?.payments ?? []).filter(({ date }) => date <= addMonths(today, 13)).reduce((sum, { cents: each }) => sum + each, 0);
      if (total !== paying) say(`${today}: the calendar has ${total}, the debt ${paying}`);
      const dates = left.map(({ due: on }) => on);
      if (new Set(dates).size !== dates.length) say(`${today}: two payments on ${dates.join()}`);
    }
    if (wrong.length) break;
  }
  return wrong;
}

const [FIRST, LAST] = (process.env.PLANS ?? '1-25').split('-').map(Number) as [number, number];
describe('changing your mind', () => {
  test('never moves money, and what is announced is what happens', { timeout: 200_000 }, () => {
    const wrong: string[] = [];
    for (let seed = FIRST; seed <= LAST; seed++) wrong.push(...wander(seed));
    expect(wrong.slice(0, Number(process.env.SHOW ?? 6)), `${wrong.length} wrong`).toEqual([]);
  });
});
