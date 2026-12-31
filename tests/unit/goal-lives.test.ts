import { describe, expect, test } from 'vitest';
import { addDays, type ISODate, maxDate, weekStartOf } from '../../src/core/dates';
import { bankFor, mayHaveFelt } from '../../src/core/goals';
import { sum } from '../../src/core/money';
import { type Summary, summarize } from '../../src/core/summary';
import { deleteAccount, deleteTransaction, editTransaction, quickAdd, quickCash, setBalances } from '../../src/data/actions';
import { buyWithGoal, linkMove, moveMoney, movedBack, placeGoal, putAway, removeGoal, saveGoal, skipWeek, unlinkGoal } from '../../src/data/goals';
import { type Change, put, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedStatement } from '../../src/sources/types';
import { account, and, FRIDAY, repeat, settings, world } from '../fixtures/world';

/**
 * Someone who saves for three things, moves money to a TFSA, buys and changes their mind, next to a bank that keeps its own books.
 * Every day the app must have exactly the money the bank has, for everything it was told, and every goal exactly what went in minus what it paid.
 */

const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

interface Line { place: string; date: ISODate; cents: number; type: string; text: string; at: number; told: boolean; tx?: string }
/** A statement holds whole days. A download only has what was there when you took it. */
interface Read { place: string; id: string; from: ISODate; to: ISODate; at: number; download: boolean }

function live(seed: number, { days = 120, downloads = false } = {}): string[] {
  const next = random(seed * 7919);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const cents = (from: number, to: number) => from + Math.floor(next() * (to - from));
  const wrong: string[] = [];
  const steps: string[] = [];
  const say = (what: string) => wrong.push(`life ${seed}: ${what}\n    after ${steps.slice(-6).join(' / ')}`);
  let clock = 1e12;
  const tick = () => ++clock;

  const opening: Record<string, number> = { chq: cents(100000, 700000), bmo: cents(20000, 200000), card: -cents(5000, 90000), tfsa: 250000 };
  const withPay = seed % 3 === 0;
  let data: VaultData = world(
    settings({ target: addDays(FRIDAY, 7 * cents(5, 30) - 1), ...(withPay && { mode: 'pay', pay: { cents: cents(20000, 90000), cadence: pick(['weekly', 'biweekly'] as const), anchor: addDays(FRIDAY, 7) } }) }),
    account({ balance: opening.chq!, last4: '1111' }),
    account({ id: 'bmo', bank: 'bmo', balance: opening.bmo!, order: 1, last4: '3333' }),
    account({ id: 'card', type: 'card', balance: opening.card!, carried: -opening.card!, order: 2, apr: 20, last4: '2222' }),
    account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: opening.tfsa!, order: 3 }),
    account({ id: 'cash', type: 'cash', bank: 'other', balance: 0, order: 4 }),
    repeat({ cents: cents(4000, 30000), anchor: addDays(FRIDAY, cents(1, 13)), setOn: FRIDAY }),
    repeat({ id: 'gym', name: 'Gym', merchant: 'gym zed', accountId: 'bmo', cadence: 'monthly', anchor: addDays(FRIDAY, cents(1, 25)), cents: cents(1500, 6000), setOn: FRIDAY }),
    put('goal', { id: 'pc', name: 'PC', target: cents(50000, 150000), weekly: cents(5, 60) * 100, saved: 0, createdAt: 1 }),
    put('goal', { id: 'trip', name: 'Trip', target: cents(30000, 90000), by: addDays(FRIDAY, cents(30, 200)), saved: cents(0, 20000), accountId: 'tfsa', createdAt: 2 }),
    put('goal', { id: 'grow', name: '', weekly: cents(2, 30) * 100, saved: 0, ...(next() < 0.5 && { accountId: 'tfsa' }), createdAt: 3 }),
  );

  // The bank's own books, and what the app was told of them.
  const lines: Line[] = [];
  const typedAt: Record<string, number> = {};
  const typedOn: Record<string, ISODate> = {};
  /** Accounts you still have. One closes along the way in half of the lives. */
  let open = ['chq', 'bmo', 'card'];
  const closes = next() < 0.5 ? { on: addDays(FRIDAY, cents(20, 90)), place: pick(open) } : null;
  /** Every file still in the app, the newest last. */
  let read: Read[] = [];
  const newestOf = (place: string, files: readonly Read[]) => files.filter((file) => file.place === place).map(({ to }) => to).reduce(maxDate, FRIDAY);
  const readTo: Record<string, ISODate> = { chq: FRIDAY, bmo: FRIDAY, card: FRIDAY };
  /** Statements follow each other, whatever you downloaded in between. */
  const printedTo: Record<string, ISODate> = { ...readTo };
  const has = (file: Read, line: Line) => file.place === line.place && file.from <= line.date && line.date <= file.to && line.at < file.at;
  const isRead = (line: Line) => read.some((file) => has(file, line));
  const holds: Record<string, number> = Object.fromEntries([...data.goal.values()].map(({ id, saved }) => [id, saved]));
  /** Bought from the bank, while the money for it is still in the TFSA. */
  const behind: Record<string, number> = {};
  let toTfsa = 0;
  /** Really back in your bank, and you haven't said so yet. */
  let returning: { id: string; line: Line } | null = null;
  let moved: { date: ISODate; at: number; cents: number; bank: string; line: Line; ids: string[]; week: ISODate } | null = null;
  const book = (place: string, date: ISODate, amount: number, told: boolean, text = 'Boutique Nord Magog QC', type = ''): Line => {
    const line = { place, date, cents: amount, type, text, at: tick(), told };
    lines.push(line);
    return line;
  };
  const isKnown = (line: Line) => line.told || isRead(line) || line.at < (typedAt[line.place] ?? 0);
  const should = (place: string) => opening[place]! + sum(lines.filter((line) => line.place === place && isKnown(line)).map((line) => line.cents));

  const shown = (s: Summary) => JSON.stringify([s.accounts.map(({ balance }) => balance), s.goals.map((view) => [view.holds, view.toMove, view.bought]), s.money.available]);
  const check = (today: ISODate, what: string) => {
    const s = summarize(data, today);
    for (const place of open) {
      const has = s.accounts.find(({ account: { id } }) => id === place)!.balance;
      if (has !== should(place)) say(`${today} ${what}: ${place} shows ${has}, the bank has ${should(place)}`);
    }
    const tfsa = s.accounts.find(({ account: { id } }) => id === 'tfsa')!.balance;
    if (tfsa !== opening.tfsa! + toTfsa) say(`${today} ${what}: the TFSA shows ${tfsa} instead of ${opening.tfsa! + toTfsa}`);
    for (const { goal: { id }, holds: has, toMove, here, inside } of s.goals) {
      const stays = inside ? holds[id] : Math.min(holds[id]!, Math.max(0, -(behind[id] ?? 0)));
      if (here !== stays) say(`${today} ${what}: ${id} has ${here} in the bank instead of ${stays}`);
      if (has !== holds[id]) say(`${today} ${what}: ${id} holds ${has} instead of ${holds[id]}`);
      if (toMove !== Math.max(0, behind[id] ?? 0)) say(`${today} ${what}: ${id} has ${toMove} to bring back instead of ${behind[id] ?? 0}`);
    }
    return s;
  };
  /** Everything you'd notice, to compare a detour with never having taken it. */
  const all = (of: VaultData, today: ISODate) => {
    const s = summarize(of, today);
    const gaps = [...of.transaction.values()].filter(({ source }) => source === 'adjustment').map((tx) => `${tx.accountId} ${tx.date} ${tx.cents}`).sort();
    return JSON.stringify([shown(s), s.goals.map(({ week, here }) => [week, here]), s.week.spent, s.week.safe, gaps]);
  };
  const added = (was: VaultData, is: VaultData) => [...is.transaction.values()].filter(({ id, source }) => source === 'quick' && !was.transaction.has(id));
  /** Deleting what you just typed is as if you never did. */
  const neverMind = (was: VaultData, today: ISODate, what: string) => {
    const [tx, ...more] = added(was, data);
    if (!tx || more.length) return;
    const [then, now] = [all(was, today), all(and(data, ...deleteTransaction(data, tx.id)), today)];
    if (then !== now) say(`${today} deleting what was just typed (${what}) left something behind: ${then} became ${now}`);
  };
  /** There and back again. */
  const detour = (today: ISODate, what: string, ...ways: ((from: VaultData) => Change[])[]) => {
    const [then, now] = [data, ways.reduce((from, way) => and(from, ...way(from)), data)].map((one) => all(one, today));
    if (then !== now) say(`${today} ${what} left something behind: ${then} became ${now}`);
  };
  const untracked = () => sum([...data.transaction.values()].filter(({ source }) => source === 'adjustment').map((tx) => tx.cents));
  const statement = (place: string, to: ISODate): ParsedStatement => {
    const at = (day: ISODate) => opening[place]! + sum(lines.filter((line) => line.place === place && line.date <= day).map((line) => line.cents));
    const from = addDays(printedTo[place]!, 1);
    const mine = lines.filter((line) => line.place === place && line.date >= from && line.date <= to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.at - b.at));
    return {
      bank: place === 'bmo' ? 'bmo' : 'scotia', type: place === 'card' ? 'card' : 'chequing', last4: { chq: '1111', bmo: '3333', card: '2222' }[place]!, from, to, opening: at(printedTo[place]!), closing: at(to), offBy: 0,
      lines: mine.map(({ date, cents: amount, type, text }) => ({ date, cents: amount, type, text, ...(place === 'card' && { posted: date }) })),
    } as ParsedStatement;
  };
  /** From the start of this period, or later when you had the days before. A card's has no balance in it. */
  const download = (place: string, to: ISODate): ParsedStatement => {
    const from = addDays(next() < 0.5 ? printedTo[place]! : readTo[place]!, 1 - cents(0, 6));
    const file = { ...statement(place, to), from, download: true as const };
    const mine = lines.filter((line) => line.place === place && line.date > FRIDAY && line.date >= from && line.date <= to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.at - b.at));
    const at = (day: ISODate) => opening[place]! + sum(lines.filter((line) => line.place === place && line.date <= day).map((line) => line.cents));
    return { ...file, ...(place === 'card' ? { opening: null, closing: null } : { opening: at(addDays(from, -1)), closing: at(to) }), lines: mine.map(({ date, cents: amount, type, text }) => ({ date, cents: amount, type, text })) };
  };
  /** Without this one, the others still have every line up to the last one they have. */
  const canGo = (file: Read) => {
    const left = read.filter((one) => one !== file);
    return lines.every((line) => !left.some((one) => one.place === line.place && line.date <= one.to && line.at < one.at) || left.some((one) => has(one, line)));
  };

  for (let i = 1; i < days && !wrong.length; i++) {
    const today = addDays(FRIDAY, i);
    const week = weekStartOf(today, 5);
    for (const bill of summarize(data, today).billsBetween(today, today)) book(bill.repeat.accountId ?? bankFor(summarize(data, today))!.id, today, -bill.cents, true, `${bill.repeat.id === 'gym' ? 'Gym Zed' : 'Pret Zed'} Magog QC`);
    const moment = { today, now: tick() };
    const before = check(today, 'in the morning');
    if (wrong.length) break;
    const available = before.money.available;
    const apply = (changes: Change[], what: string) => {
      steps.push(`${today} ${what}`);
      data = and(data, ...changes);
      return check(today, what);
    };
    const bank = bankFor(before)!.id;
    const view = pick(before.goals);
    const { goal } = view;
    if (moved && (moved.week !== week || (!before.found && sum(before.goals.filter(({ goal: { id }, week: gets }) => moved!.ids.includes(id) && gets > 0).map(({ week: gets }) => gets)) !== moved.cents))) moved = null;
    // Now and then the statement comes before you say you moved it, or you type your balance first.
    const isWaiting = moved !== null && moved.date < today && next() < 0.5;
    const isFelt = moved !== null && (typedAt[moved.bank] ?? 0) > moved.at;
    const roll = isWaiting && !isFelt ? pick([0.85, 0.9]) : (before.found || isFelt) && next() < 0.5 ? 0.5 : next();

    if (closes && today >= closes.on && open.length === 3 && !moved && !returning) {
      const { place } = closes;
      open = open.filter((one) => one !== place);
      read = read.filter((one) => one.place !== place);
      apply(deleteAccount(data, place, { today }), `closed ${place}`);
      continue;
    }
    if (next() < 0.12) {
      // Something you typed, also before a balance that felt it: another price, and the right one again.
      const typed = lines.filter((one) => one.tx && data.transaction.get(one.tx)?.source === 'quick');
      const line = typed.length ? pick(typed) : undefined;
      if (line) for (const price of [Math.trunc(line.cents / 10), line.cents * 2]) detour(today, `${price} instead of ${line.cents} on ${line.place}, ${line.date}, and back`, (d) => editTransaction(d, line.tx!, { cents: price }), (d) => editTransaction(d, line.tx!, { cents: line.cents }));
      // Deleted, and typed again: without it the balance you typed would miss that money, so the week and what is left don't change meanwhile.
      const plain = line && !data.transaction.get(line.tx!)!.goal && line.at < (typedAt[line.place] ?? 0) && line.date > readTo[line.place]! && line.date !== typedOn[line.place] && !before.txs.some((one) => one.source === 'adjustment' && one.accountId === line.place && one.cents > 0) ? line : undefined;
      if (plain) {
        detour(today, `${plain.cents} of ${plain.date} on ${plain.place} deleted, and typed again`, (d) => deleteTransaction(d, plain.tx!), (d) => quickAdd(d, { cents: -plain.cents, accountId: plain.place, date: plain.date, categoryId: 'fun' }, moment.now));
        const without = summarize(and(data, ...deleteTransaction(data, plain.tx!)), today);
        // When the balance before it is from another week, nobody knows in which one it left.
        const spent = before.week.spent - without.week.spent;
        // Then it can be the cash a goal paid with again.
        const freed = before.money.goals - without.money.goals;
        if (freed < 0 || (freed && !before.txs.some((one) => one.accountId === 'cash' && one.goal)) || before.money.available !== without.money.available - freed || (spent && spent !== -plain.cents)) say(`${today} ${plain.cents} of ${plain.date} on ${plain.place} deleted: ${before.money.available} and ${before.week.spent} became ${without.money.available} and ${without.week.spent}`);
      }
      // One move for more than one goal, or to where a goal is kept: less of it, and all of it again.
      const move = before.txs.find((one) => one.source === 'quick' && one.goal?.with && !one.goal.back && (one.goal.placed || one.goal.parts.length > 1));
      if (move) for (const part of [2, 10]) detour(today, `${move.cents} / ${part} moved, and back`, (d) => editTransaction(d, move.id, { cents: Math.trunc(move.cents / part) }), (d) => editTransaction(d, move.id, { cents: move.cents }));
      // Kept somewhere else, and the money didn't move after all. What sat in the bank already is another matter.
      if (view.holds && !view.toMove && !view.over) {
        const went = (d: VaultData) => [...d.transaction.values()].findLast((one) => one.goal?.placed)!;
        const go = (d: VaultData) => placeGoal(d, goal.id, view.inside ? 'tfsa' : undefined, { moved: true }, { today, now: moment.now });
        detour(today, `${goal.id} kept somewhere else, and not after all`, go, (d) => deleteTransaction(d, went(d).id));
        detour(today, `${goal.id} kept somewhere else, a third of it, and not after all`, go, (d) => editTransaction(d, went(d).id, { cents: Math.trunc(went(d).cents / 3) || 1 }), (d) => deleteTransaction(d, went(d).id));
      }
    }
    const extra = next();
    if (extra < 0.05) {
      // Forgotten until now. Typed on the same day as a balance nobody can tell which came first, so not those.
      const forgotten = lines.filter((one) => !one.told && !one.type && open.includes(one.place) && one.date > readTo[one.place]! && one.date !== typedOn[one.place]);
      if (forgotten.length) {
        const line = pick(forgotten);
        const was = data;
        line.told = true;
        const after = apply(quickAdd(data, { cents: -line.cents, accountId: line.place, date: line.date, categoryId: 'fun' }, moment.now), `said late: ${-line.cents} on ${line.place}, ${line.date}`);
        const isFelt = line.at < (typedAt[line.place] ?? 0);
        // What was missing could have been the cash a goal paid with. Now it has another name, and that cash is held back again.
        const held = after.money.goals - before.money.goals;
        if (held < 0 || (held && !after.txs.some((one) => one.accountId === 'cash' && one.goal))) say(`a late ${line.cents} changed the goals by ${held}`);
        if (after.money.available !== available - held + (isFelt ? 0 : line.cents)) say(`a late ${line.cents} changed what is left by ${after.money.available - available}`);
        const [tx] = added(was, data);
        line.tx = tx!.id;
        neverMind(was, today, 'late');
        const now = all(data, today);
        for (const typo of [{ cents: Math.trunc(line.cents / 10) }, { date: today }]) {
          const typed = and(data, ...editTransaction(data, line.tx, typo));
          const fixed = all(and(typed, ...editTransaction(typed, line.tx, { cents: line.cents, date: line.date })), today);
          if (fixed !== now) say(`correcting ${JSON.stringify(typo)} left something behind: ${now} became ${fixed}`);
        }
      }
    } else if (extra < 0.09) {
      // Typed and deleted later: only the bank knows again.
      const line = lines.findLast((one) => one.told && one.tx && data.transaction.get(one.tx)?.source === 'quick' && one.date > readTo[one.place]!);
      const tx = line && data.transaction.get(line.tx!)!;
      if (line && tx && !(tx.goal && returning)) {
        line.told = false;
        for (const part of tx.goal?.parts ?? []) {
          holds[part.id]! += part.cents;
          if (tx.goal!.from) behind[part.id]! -= part.cents;
        }
        apply(deleteTransaction(data, line.tx!), `deleted ${line.cents} of ${line.date} on ${line.place}`);
        delete line.tx;
      }
    } else if (extra < 0.12) {
      // A statement taken out again, long after.
      const some = read.filter(({ place, download: isDownload }, i) => open.includes(place) && (downloads || i === read.findLastIndex((one) => one.place === place && !isDownload)));
      const file = some.length ? pick(some) : undefined;
      const left = read.filter((one) => one !== file);
      const isLast = file && !read.some((one) => one !== file && !one.download && !file.download && one.place === file.place && one.to > file.to);
      const own = [...data.transaction.values()].filter(({ importId, date }) => importId === file?.id && !left.some((one) => one.place === file!.place && one.from <= date && date <= one.to));
      if (file && isLast && canGo(file) && !own.some((tx) => tx.goal?.with)) {
        read = left;
        readTo[file.place] = newestOf(file.place, read);
        if (!file.download) printedTo[file.place] = newestOf(file.place, read.filter((one) => !one.download));
        apply(undoImport(data.import.get(file.id)!, data), `took out the ${file.download ? 'download' : 'statement'} of ${file.place}, ${file.from} to ${file.to}`);
      }
    } else if (extra < 0.15) {
      // Another price than you typed first, before any balance or statement had the real one.
      const line = lines.findLast((one) => one.told && one.tx && data.transaction.get(one.tx)?.goal && data.transaction.get(one.tx)?.source === 'quick' && one.date > readTo[one.place]! && one.at > (typedAt[one.place] ?? 0));
      if (line && !returning) {
        const tx = data.transaction.get(line.tx!)!;
        const [part] = tx.goal!.parts;
        const now = all(data, today);
        const price = cents(5000, 70000);
        const paid = part!.cents === -tx.cents ? Math.min(price, part!.cents + holds[part!.id]!) : Math.min(price, part!.cents);
        line.cents = -price;
        holds[part!.id]! -= paid - part!.cents;
        if (tx.goal!.from) behind[part!.id]! += paid - part!.cents;
        apply(editTransaction(data, tx.id, { cents: -price }), `it cost ${price}, not ${-tx.cents}`);
        // Another day, and back.
        const typed = and(data, ...editTransaction(data, tx.id, { date: addDays(tx.date, -1) }));
        const [is, fixed] = [data, and(typed, ...editTransaction(typed, tx.id, { date: tx.date }))].map((one) => all(one, today));
        if (is !== fixed) say(`another day and back left something behind: ${is} became ${fixed}`);
        if (price === -tx.cents && now !== is) say('the same price changed something');
      }
    } else if (extra < 0.17) {
      // Out of the machine. Nobody types that in.
      steps.push(`${today} cash out`);
      book(pick(open), today, -cents(1, 8) * 2000, false, 'Magog QC', 'Retrait GAB');
    } else if (extra < 0.21) {
      const was = data;
      const price = cents(500, 9000);
      const entry = { cents: price, date: today, categoryId: 'fun' };
      const wallet = Math.min(price, before.accounts.find(({ account: { id } }) => id === 'cash')!.balance);
      if (next() < 0.5 || !view.holds || view.bought || returning?.id === goal.id) {
        const after = apply(quickCash(data, entry, moment), `${price} in cash`);
        if (after.money.available !== available - wallet) say(`${wallet} from the wallet took ${available - after.money.available}`);
      } else {
        const paid = Math.min(view.holds, price);
        holds[goal.id]! -= paid;
        if (!view.inside) behind[goal.id] = (behind[goal.id] ?? 0) + paid;
        const after = apply(buyWithGoal(data, goal.id, entry, moment), `${price} in cash from ${goal.id}`);
        const left = after.goals.find(({ goal: { id } }) => id === goal.id)!.here;
        // Until a balance shows it, the goal's money is still held back. One that already did, did.
        const gave = after.money.available - available - (view.here - left) + wallet;
        const held = Math.min(price - wallet, paid);
        if (gave < -held || gave > 0) say(`cash from a goal gave the week ${gave}, and ${held} was the most to hold back`);
      }
      neverMind(was, today, 'cash');
    } else if (roll < 0.14) {
      const was = data;
      const amount = cents(1000, 3000);
      const place = pick(open);
      const line = book(place, today, -amount, true);
      const after = apply(quickAdd(data, { cents: amount, accountId: place, date: today, categoryId: 'fun' }, moment.now), `buy ${amount} on ${place}`);
      line.tx = added(was, data)[0]!.id;
      neverMind(was, today, 'a purchase');
      if (after.money.available !== available - amount) say(`a purchase of ${amount} took ${available - after.money.available}`);
    } else if (roll < 0.2) {
      // Never typed in: only the bank knows.
      steps.push(`${today} untold`);
      book(pick(open), today, -cents(5000, 9000), false);
    } else if (roll < 0.28) {
      const plan = pick([{ weekly: cents(1, 80) * 100 }, { by: addDays(today, cents(-3, 200)) }, { target: cents(20000, 200000) }, { weekly: undefined, by: undefined }]);
      const after = apply(saveGoal(data, { name: goal.name, target: goal.target, weekly: goal.weekly, by: goal.by, ...plan }, moment, goal.id), `plan ${goal.id} ${JSON.stringify(plan)}`);
      if (after.money.available !== available) say('a new plan moved money');
    } else if (roll < 0.36) {
      const isIn = next() < 0.6;
      const amount = cents(500, 15000);
      const most = isIn ? before.week.free : view.holds;
      const real = Math.min(amount, most);
      const was = data;
      const after = (() => {
        const changes = moveMoney(data, goal.id, isIn ? amount : -amount, moment);
        holds[goal.id]! += isIn ? real : -real;
        // What is in the bank already doesn't come from the TFSA.
        const here = isIn || view.inside ? 0 : Math.min(real, view.here);
        if (here) behind[goal.id]! += here;
        if (!view.inside && real > here) {
          book(bank, today, isIn ? -real : real - here, true, 'WEALTHSIMPLE', 'Virement');
          toTfsa += isIn ? real : here - real;
        }
        return apply(changes, `${isIn ? 'in' : 'out of'} ${goal.id} ${real}`);
      })();
      if (after.money.available !== available + (isIn ? -real : real)) say(`moving ${real} changed what is left by ${after.money.available - available}`);
      if (isIn && after.week.short && !before.week.short) say('putting money away left a bill short');
      // What was in the bank already isn't in that transfer, so it doesn't come back with it.
      if (isIn || !view.here) neverMind(was, today, `${isIn ? 'in' : 'out of'} ${goal.id}`);
    } else if (roll < 0.44) {
      // The money really goes to the TFSA, on a day of its own. Saying so comes later, or never.
      const there = before.goals.filter(({ inside, week: gets }) => !inside && gets > 0);
      if (!moved && there.length) {
        const total = sum(there.map(({ week: gets }) => gets));
        steps.push(`${today} really moved ${total}`);
        const line = book(bank, today, -total, false, 'WEALTHSIMPLE', 'Virement');
        moved = { date: today, at: line.at, cents: total, bank, line, ids: there.map(({ goal: { id } }) => id), week };
      }
    } else if (roll < 0.62) {
      const asked = before.goals.filter(({ week: gets }) => gets > 0);
      const there = asked.filter(({ inside }) => !inside);
      if (before.found) {
        // The bank's line came first.
        if (moved && before.found.tx.date === moved.date && before.found.tx.cents === -moved.cents) {
          for (const { id, cents: got } of before.found.parts) holds[id]! += got;
          toTfsa += moved.cents;
          moved = null;
          const after = apply(linkMove(data, before.found.tx.id, moment), 'yes, that line was for them');
          if (after.money.available !== available) say('saying what a line was for moved money');
        }
      } else if (asked.length && (!there.length || (moved && moved.cents === sum(there.map(({ week: gets }) => gets)) && moved.bank === bank && !isKnownByStatement(moved.line)))) {
        const inBalance = there.length > 0 && mayHaveFelt(before) && (typedAt[bank] ?? 0) > moved!.at;
        const lost = untracked();
        for (const one of asked) holds[one.goal.id]! += one.week;
        if (there.length) {
          toTfsa += moved!.cents;
          moved!.line.told = true;
        }
        const after = apply(putAway(data, moment, { inBalance }), `put away ${asked.map(({ goal: { id }, week: gets }) => `${id} ${gets}`).join()}${inBalance ? ', in the balance' : ''}`);
        if (there.length) moved = null;
        // What was missing from the balance you typed has a name now.
        const unnamed = untracked();
        // Unless something else you haven't said yet came in and hides a part of it.
        if (inBalance && !returning && unnamed - lost !== sum(there.map(({ week: gets }) => gets))) say(`what moved is still "not tracked" too: ${lost} became ${unnamed}`);
        if (!inBalance && after.week.safe !== before.week.safe) say(`putting it away changed the week from ${before.week.safe} to ${after.week.safe}`);
        if (after.goals.some(({ week: gets }) => gets > 0)) say('it still asks after a yes');
      }
    } else if (roll < 0.65) {
      if (before.goals.some(({ week: gets }) => gets > 0)) {
        const after = apply(skipWeek(data, moment), 'not this week');
        if (after.week.safe < before.week.safe) say(`skipping lowered the week from ${before.week.safe} to ${after.week.safe}`);
        moved = null;
      }
    } else if (roll < 0.7) {
      if (view.holds > 0 && !view.bought && returning?.id !== goal.id) {
        const price = cents(20000, 60000);
        const place = pick(open);
        const paid = Math.min(view.holds, price);
        const typed = next() < 0.6;
        holds[goal.id]! -= paid;
        const line = book(place, today, -price, true, 'Ordi Zed Magog QC');
        const isFar = !view.inside;
        if (isFar) behind[goal.id] = (behind[goal.id] ?? 0) + paid;
        let after: Summary;
        if (typed) {
          const was = data;
          after = apply(buyWithGoal(data, goal.id, { cents: price, accountId: place, date: today, categoryId: 'shopping' }, moment), `bought ${goal.id} for ${price} on ${place}`);
          line.tx = added(was, data)[0]!.id;
          neverMind(was, today, 'bought with a goal');
        }
        else {
          data = and(data, ...quickAdd(data, { cents: price, accountId: place, date: today, categoryId: 'shopping' }, moment.now));
          const tx = [...data.transaction.values()].find((one) => one.cents === -price && !one.goal)!;
          line.tx = tx.id;
          after = apply(buyWithGoal(data, goal.id, { txId: tx.id }, moment), `bought ${goal.id} for ${price} on ${place}, linked`);
        }
        // What came back before and wasn't needed is there for this one.
        const left = isFar ? Math.min(holds[goal.id]!, Math.max(0, -behind[goal.id]!)) : holds[goal.id]!;
        if (after.money.available !== available - price + view.here - left) say(`buying for ${price} with ${paid} from the goal took ${available - after.money.available}`);
      }
    } else if (roll < 0.74) {
      const back = before.goals.find(({ goal: { id }, toMove }) => toMove > 0 && (!returning || returning.id === id));
      if (back && !returning && next() < 0.5) {
        // Really there again, but you only say so later.
        steps.push(`${today} really back ${back.toMove}`);
        returning = { id: back.goal.id, line: book(bank, today, back.toMove, false, 'WEALTHSIMPLE', 'Virement') };
      } else if (back && returning) {
        const { line } = returning;
        const isRead = isKnownByStatement(line);
        const inBalance = !isRead && (typedAt[bank] ?? 0) > line.at;
        if (isRead || line.place === bank) {
          returning = null;
          line.told = true;
          toTfsa -= back.toMove;
          behind[back.goal.id] = 0;
          const after = apply(movedBack(data, back.goal.id, moment, { inBalance }), `said ${back.toMove} is back${isRead ? ', the bank shows it' : inBalance ? ', in the balance' : ''}`);
          const more = isRead || inBalance ? 0 : back.toMove;
          if (after.money.available !== available + more) say(`saying ${back.toMove} is back gave ${after.money.available - available}`);
        }
      } else if (back) {
        book(bank, today, back.toMove, true, 'WEALTHSIMPLE', 'Virement');
        toTfsa -= back.toMove;
        behind[back.goal.id] = 0;
        const after = apply(movedBack(data, back.goal.id, moment), `brought back ${back.toMove}`);
        if (after.money.available !== available + back.toMove) say(`bringing back ${back.toMove} gave ${after.money.available - available}`);
      }
    } else if (roll < 0.77) {
      const tx = before.txs.find((one) => one.goal && !one.goal.with);
      const [part] = tx?.goal?.parts ?? [];
      const owner = before.goals.find(({ goal: { id } }) => id === part?.id);
      if (tx && part && owner && !returning) {
        holds[part.id]! += part.cents;
        if (tx.goal!.from) behind[part.id]! -= part.cents;
        const after = apply(unlinkGoal(data, tx.id), `the purchase wasn't for ${part.id}`);
        // The money that came back is the goal's again.
        const reserved = after.goals.find(({ goal: { id } }) => id === part.id)!.here - owner.here;
        // What was held back for cash isn't anymore: now it's a purchase like any other.
        const gave = after.money.available - available + reserved;
        if (gave < 0 || gave > (tx.accountId === 'cash' ? part.cents : 0)) say(`the goal got ${reserved} back and the week ${after.money.available - available}`);
      }
    } else if (roll < 0.79) {
      if (!view.toMove && !(moved && moved.ids.includes(goal.id))) {
        const place = view.inside ? 'tfsa' : undefined;
        const real = view.inside ? -view.holds : view.holds - view.here;
        if (real) {
          book(bank, today, real, true, 'WEALTHSIMPLE', 'Virement');
          toTfsa -= real;
        }
        behind[goal.id] = 0;
        const after = apply(placeGoal(data, goal.id, place, { moved: true }, moment), `keep ${goal.id} in ${place ?? 'the bank'}`);
        if (after.money.available !== available) say('moving a goal changed what is left');
      }
    } else if (roll < 0.81) {
      // A typing mistake, fixed right after.
      const tx = before.txs.find((one) => one.source === 'quick' && one.goal?.with && !one.goal.back && one.goal.parts.length === 1 && Math.abs(one.cents) > 200);
      if (tx) {
        const typo = and(data, ...editTransaction(data, tx.id, { cents: Math.trunc(tx.cents / 10) }));
        if (summarize(typo, today).goals.some(({ holds: has }) => has < 0)) say('a typing mistake left a goal in debt');
        data = and(typo, ...editTransaction(typo, tx.id, { cents: tx.cents }));
        steps.push(`${today} typed ${tx.cents} wrong, and fixed it`);
        if (shown(summarize(data, today)) !== shown(before)) say(`fixing a typing mistake left something behind: ${shown(before)} became ${shown(summarize(data, today))}`);
      }
    } else if (roll < 0.87) {
      const places = open.filter((place) => (isWaiting && place === moved!.bank) || next() < 0.6);
      if (places.length) {
        const real = (place: string) => opening[place]! + sum(lines.filter((line) => line.place === place).map((line) => line.cents));
        const entries = places.map((place) => ({ accountId: place, cents: real(place) }));
        const now = tick();
        for (const place of places) {
          typedAt[place] = now;
          typedOn[place] = today;
        }
        const after = apply(setBalances(data, entries, { today, now }), `typed the balances of ${places.join()}`);
        // Every bank balance is new: nothing is held back anymore but what the goals hold there.
        if (open.every((place) => place === 'card' || places.includes(place))) {
          const has = sum(after.accounts.filter(({ account: { spendable } }) => spendable).map(({ balance }) => balance));
          const left = has - after.money.newOnCards - sum(after.goals.map(({ here }) => here));
          if (after.money.available !== left) say(`${after.money.available} is left instead of ${left}`);
        }
      }
    } else {
      const place = isWaiting ? moved!.bank : pick(open);
      const isDownload = downloads && next() < 0.7;
      const to = addDays(today, isDownload ? -cents(0, 3) : isWaiting ? -1 : -cents(1, 5));
      // Without a balance, nobody can tell if what the bank shows for the day you typed yours was in it.
      const isUnclear = isDownload && place === 'card' && lines.some((one) => one.place === place && !one.told && one.date === typedOn[place] && one.at > typedAt[place]!);
      if (to > (isDownload ? readTo : printedTo)[place]! && !isUnclear) {
        const what = isDownload ? 'download' : 'statement';
        const review = reviewStatement(isDownload ? download(place, to) : statement(place, to), data, { hash: `${place}${to}`, at: tick() });
        const saved = and(data, ...saveReview(review));
        data = and(saved, ...undoImport(review.batch, saved));
        if (shown(summarize(data, today)) !== shown(before)) say(`a ${what} of ${place} left something behind: ${shown(before)} became ${shown(summarize(data, today))}`);
        // Said late, or never mind: the same with the statement in between as without it.
        const isOpen = (one: Line) => one.place === place && one.date > maxDate(to, readTo[place]!) && one.date !== typedOn[place];
        const late = lines.find((one) => isOpen(one) && !one.told && !one.type);
        const typed = lines.find((one) => isOpen(one) && one.tx && data.transaction.get(one.tx)?.source === 'quick');
        const ways: ((from: VaultData) => Change[])[] = [
          ...(late ? [(d: VaultData) => quickAdd(d, { cents: -late.cents, accountId: place, date: late.date, categoryId: 'fun' }, moment.now)] : []),
          ...(typed ? [(d: VaultData) => deleteTransaction(d, typed.tx!), (d: VaultData) => editTransaction(d, typed.tx!, { cents: Math.trunc(typed.cents / 2) })] : []),
        ];
        for (const [i, way] of ways.entries()) {
          const [plain, around] = [data, saved].map((d) => and(d, ...way(d)));
          const [then, now] = [plain!, and(around!, ...undoImport(around!.import.get(review.batch.id)!, around!))].map((one) => all(one, today));
          if (then !== now) say(`${today} way ${i} with a ${what} of ${place} to ${to} in between: ${then} became ${now}`);
        }
        data = saved;
        read.push({ place, id: review.batch.id, from: review.batch.from, to, at: review.batch.at, download: isDownload });
        readTo[place] = newestOf(place, read);
        if (!isDownload) printedTo[place] = to;
        steps.push(`${today} ${what} of ${place}, ${review.batch.from} to ${to}`);
        check(today, `with the ${what} of ${place}`);
      }
    }

    const s = summarize(data, today);
    const { split } = s;
    if (split.bills + split.goals + split.you + split.stays !== split.total && !split.short) say(`${today}: ${JSON.stringify(split)} doesn't add up`);
    if ([split.bills, split.goals, split.you, split.stays].some((part) => part < 0)) say(`${today}: a part below zero in ${JSON.stringify(split)}`);
    // Goals wait for the bills: without any plan to save, no bill is better off.
    const none = summarize(and(data, ...[...data.goal.values()].map((one) => put('goal', { ...one, weekly: undefined, by: undefined }))), today);
    if (JSON.stringify(none.week.short) !== JSON.stringify(s.week.short)) say(`${today}: the plans for the goals leave a bill short`);
    if (s.payTooLow !== none.payTooLow) say(`${today}: the goals changed whether the pay is enough`);
  }

  // At the end: every last line of the bank, in any order. Then the goals give their money back.
  const end = addDays(FRIDAY, days);
  for (const { place } of open.map((place) => ({ place, at: next() })).sort((a, b) => a.at - b.at)) {
    if (wrong.length || printedTo[place]! >= addDays(end, -1)) continue;
    const to = addDays(end, -1);
    const review = reviewStatement(statement(place, to), data, { hash: `${place}end`, at: tick() });
    data = and(data, ...saveReview(review));
    read.push({ place, id: review.batch.id, from: review.batch.from, to, at: review.batch.at, download: false });
    readTo[place] = to;
    check(to, `at the end, with ${place}`);
  }
  // Closing an account changes nothing for the goals, or for the TFSA.
  for (const place of wrong.length ? [] : open) {
    const day = addDays(end, -1);
    const of = (s: Summary) => JSON.stringify([s.goals.map(({ holds: has, toMove, here }) => [has, toMove, here]), s.accounts.find(({ account: { id } }) => id === 'tfsa')!.balance]);
    const closed = and(data, ...deleteAccount(data, place));
    const [was, is] = [data, closed].map((one) => of(summarize(one, day)));
    if (was !== is) say(`closing ${place} changed the goals: ${was} became ${is}`);
    // Life goes on: what still has to come back can.
    for (const { goal: { id }, toMove, holds: has } of summarize(closed, day).goals.filter((one) => one.toMove > 0)) {
      const after = summarize(and(closed, ...movedBack(closed, id, { today: end, now: tick() })), end);
      const now = after.goals.find(({ goal }) => goal.id === id)!;
      if (now.toMove || now.holds !== has) say(`${place} is closed, and ${toMove} for ${id} came back: ${now.toMove} still to move, it holds ${now.holds} instead of ${has}`);
    }
  }
  for (const id of wrong.length ? [] : Object.keys(holds)) {
    const day = addDays(end, -1);
    const before = summarize(data, day);
    const { here } = before.goals.find(({ goal }) => goal.id === id)!;
    data = and(data, ...removeGoal(data, id));
    const gave = summarize(data, day).money.available - before.money.available;
    if (gave !== here) say(`deleting ${id} gave back ${gave} instead of ${here}`);
  }
  return wrong;

  function isKnownByStatement(line: Line) {
    return isRead(line);
  }
}

const [FIRST, LAST] = (process.env.GOAL_LIVES ?? '1-5').split('-').map(Number) as [number, number];
describe('saving for something, next to a bank with its own books', () => {
  test('not a cent is lost or counted twice', { timeout: 200_000 }, () => {
    const wrong: string[] = [];
    for (let seed = FIRST; seed <= LAST; seed++) wrong.push(...live(seed));
    expect(wrong.slice(0, Number(process.env.SHOW ?? 6)), `${wrong.length} wrong`).toEqual([]);
  });

  test('also with a download in between, now and then', { timeout: 200_000 }, () => {
    const wrong: string[] = [];
    for (let seed = FIRST; seed <= LAST; seed++) wrong.push(...live(seed, { downloads: true }));
    expect(wrong.slice(0, Number(process.env.SHOW ?? 6)), `${wrong.length} wrong`).toEqual([]);
  });
});
