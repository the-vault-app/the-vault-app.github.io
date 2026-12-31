import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { deleteTransaction, quickAdd, setBalances } from '../../src/data/actions';
import { buyWithGoal, linkMove, moveMoney, movedBack, putAway, unlinkGoal } from '../../src/data/goals';
import { type Change, type Goal, type ImportBatch, put, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { account, and, FRIDAY, repeat, settings, world } from '../fixtures/world';

/** Goals and "not tracked" money, when the bank's lines come from a download. */
const day = (n: number): ISODate => addDays(FRIDAY, n);
let clock = 5000;
const at = (n: number) => ({ today: day(n), now: ++clock });
const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', saved: 0, createdAt: 1, ...more });
const chq = (more = {}) => account({ balance: 100000, balanceDate: day(0), balanceAt: 100, ...more });
const tfsa = account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 50000, balanceDate: day(0), balanceAt: 100, order: 5 });
const line = (n: number, cents: number, text = 'WINNERS 204 MAGOG', type = ''): ParsedLine => ({ date: day(n), type, text, cents });
const sent = (n: number, cents: number) => line(n, cents, 'WEALTHSIMPLE', 'Virement');
type Lines = readonly ParsedLine[];
const file = (from: number, to: number, lines: Lines, more: Partial<ParsedStatement> = {}): ParsedStatement => ({
  bank: 'scotia', type: 'chequing', from: day(from), to: day(to), opening: null, closing: null, offBy: null, lines: [...lines], ...more,
});
const paper = (from: number, to: number, opening: number, lines: Lines) => file(from, to, lines, { opening, closing: opening + lines.reduce((all, { cents }) => all + cents, 0), offBy: 0 });
const download = (from: number, to: number, lines: Lines) => file(from, to, lines, { download: true });
const read = (data: VaultData, one: ParsedStatement) => and(data, ...saveReview(reviewStatement(one, data, { hash: `h${++clock}`, at: ++clock })));
const without = (data: VaultData, which: (batch: ImportBatch) => boolean) => and(data, ...undoImport([...data.import.values()].find(which)!, data));
const see = (data: VaultData, n: number) => summarize(data, day(n));
const one = (data: VaultData, n: number) => see(data, n).goals[0]!;
const missing = (data: VaultData) => [...data.transaction.values()].filter(({ source }) => source === 'adjustment').map(({ cents }) => cents);
const balance = (data: VaultData, id: string, n: number) => see(data, n).accounts.find(({ account: { id: is } }) => is === id)!.balance;
const isFile = (batch: ImportBatch) => !!batch.download;

describe('a download shows money that moved for a goal', () => {
  const start = world(settings({ checkedWeek: FRIDAY }), chq(), tfsa, goal({ accountId: 'tfsa', weekly: 2000, createdAt: 1 }));

  test('before you said so: it asks, and you can still say it was something else', () => {
    const came = read(start, download(0, 2, [sent(2, -2000)]));
    const { found } = see(came, 3);
    expect(found?.parts).toEqual([{ id: 'pc', cents: 2000 }]);
    const yes = and(came, ...linkMove(came, found!.tx.id, at(3)));
    expect(one(yes, 3).holds).toBe(2000);
    expect([balance(yes, 'chq', 3), balance(yes, 'tfsa', 3)]).toEqual([98000, 52000]);
    const no = and(yes, ...unlinkGoal(yes, found!.tx.id));
    expect(one(no, 3).holds).toBe(0);
    expect([balance(no, 'chq', 3), balance(no, 'tfsa', 3)]).toEqual([98000, 50000]);
    // Without the file nothing moved, so this week's question is open again.
    const gone = without(yes, isFile);
    expect(one(gone, 3)).toMatchObject({ holds: 0, week: one(start, 3).week });
    expect(gone.goal.get('pc')!.answered).toBeUndefined();
  });

  test('after you said so: once, and it stays said when the download goes', () => {
    const said = and(start, ...putAway(start, at(3)));
    const came = read(said, download(0, 3, [sent(2, -2000)]));
    expect(see(came, 3).found).toBeNull();
    expect([one(came, 3).holds, balance(came, 'chq', 3), balance(came, 'tfsa', 3)]).toEqual([2000, 98000, 52000]);
    const gone = without(came, isFile);
    expect([one(gone, 3).holds, balance(gone, 'chq', 3), balance(gone, 'tfsa', 3)]).toEqual([2000, 98000, 52000]);
  });

  test('back in the bank for what you bought: that line is the one', () => {
    const saved = world(settings({ checkedWeek: FRIDAY }), chq(), tfsa, goal({ accountId: 'tfsa', saved: 30000, target: 30000 }));
    const bought = and(saved, ...buyWithGoal(saved, 'pc', { cents: 30000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));
    const came = read(bought, download(0, 3, [line(1, -30000), sent(3, 30000)]));
    expect([one(came, 3).toMove, balance(came, 'chq', 3)]).toEqual([30000, 100000]);
    const back = and(came, ...movedBack(came, 'pc', at(3)));
    expect([one(back, 3).toMove, balance(back, 'chq', 3), balance(back, 'tfsa', 3)]).toEqual([0, 100000, 20000]);
  });

  test('the other account\'s download shows the other side, once', () => {
    const two = world(settings(), chq(), account({ id: 'save', type: 'savings', bank: 'bmo', spendable: false, balance: 50000, balanceDate: day(0), balanceAt: 100, order: 2 }), goal({ accountId: 'save' }));
    const moved = and(two, ...moveMoney(two, 'pc', 2000, at(1)));
    expect([balance(moved, 'chq', 3), balance(moved, 'save', 3)]).toEqual([98000, 52000]);
    const came = read(moved, { ...download(0, 3, [line(1, 2000, 'VIREMENT RECU', 'Virement')]), bank: 'bmo', type: 'savings' });
    expect([balance(came, 'chq', 3), balance(came, 'save', 3)]).toEqual([98000, 52000]);
  });
});

describe('"not tracked" money next to downloads', () => {
  /** $300 went missing between Friday and the balance typed on day 10. */
  const start = (() => {
    const before = world(settings(), chq());
    return and(before, ...setBalances(before, [{ accountId: 'chq', cents: 70000 }], at(10)));
  })();

  test('a download for all those days still leaves room to say what the rest was', () => {
    const came = read(start, download(0, 11, [line(3, -10000)]));
    expect(missing(came)).toEqual([-20000]);
    const said = and(came, ...quickAdd(came, { cents: 5000, accountId: 'chq', date: day(5), categoryId: 'fun' }, ++clock));
    expect(missing(said)).toEqual([-15000]);
    expect(balance(said, 'chq', 11)).toBe(70000);
    const typed = [...said.transaction.values()].find(({ source }) => source === 'quick')!;
    expect(missing(and(said, ...deleteTransaction(said, typed.id)))).toEqual([-20000]);
  });

  test('a line that a statement also has stays explained without the download, and is missing without both', () => {
    const lines = [line(3, -10000)];
    for (const [first, second] of [[download(0, 6, lines), paper(0, 5, 100000, lines)], [paper(0, 5, 100000, lines), download(0, 6, lines)]] as const) {
      const both = read(read(start, first), second);
      expect(missing(both)).toEqual([-20000]);
      for (const which of [isFile, (batch: ImportBatch) => !isFile(batch)]) {
        const left = without(both, which);
        expect(missing(left)).toEqual([-20000]);
        const none = without(left, () => true);
        expect(missing(none)).toEqual([-30000]);
        expect(balance(none, 'chq', 11)).toBe(70000);
      }
    }
  });

  test('the statement for all those days closes it, whatever the download said before', () => {
    const lines = [line(3, -10000), line(8, -4000)];
    const both = read(read(start, download(0, 6, lines.slice(0, 1))), paper(0, 15, 100000, lines));
    expect(missing(both)).toEqual([]);
    const only = without(both, isFile);
    expect(missing(only)).toEqual([]);
    expect(missing(without(only, () => true))).toEqual([-30000]);
    const file = without(both, (batch) => !isFile(batch));
    expect(missing(file)).toEqual([-20000]);
    expect(missing(without(file, () => true))).toEqual([-30000]);
  });

  describe('taking one file out changes nothing about what the others explain', () => {
    const last = download(8, 9, [line(8, -10000)]);
    const back = (data: VaultData) => {
      const before = missing(data);
      const both = read(data, last);
      expect(missing(both)).toEqual([before[0]! + 10000]);
      expect(missing(without(both, ({ from }) => from === day(8)))).toEqual(before);
    };

    test('a line that was here before that balance was typed', () => {
      const first = read(world(settings(), chq()), download(0, 3, [line(2, -7000)]));
      const typed = and(first, ...setBalances(first, [{ accountId: 'chq', cents: 60000 }], at(10)));
      const second = read(typed, download(1, 6, [line(2, -7000), line(5, -3000)]));
      back(without(second, ({ from }) => from === day(0)));
    });

    test('something you typed late, that the bank showed since', () => {
      const late = and(start, ...quickAdd(start, { cents: 5000, accountId: 'chq', date: day(4), categoryId: 'fun' }, ++clock));
      back(read(late, download(0, 6, [line(4, -5000)])));
    });

    test('a bill, which that balance expected', () => {
      const bill = world(settings(), chq(), repeat({ cents: 8000, anchor: day(4), cadence: 'monthly' }));
      const typed = and(bill, ...setBalances(bill, [{ accountId: 'chq', cents: 60000 }], at(10)));
      expect(missing(typed)).toEqual([-32000]);
      back(read(typed, download(0, 6, [line(4, -8000, 'PRET ZED MAGOG')])));
    });
  });

  test('deleting what a right balance had felt leaves that money without a name, unless the bank\'s own balance knew better', () => {
    const late = (n: number) => (data: VaultData) => and(data, ...quickAdd(data, { cents: 5000, accountId: 'chq', date: day(n), categoryId: 'fun' }, ++clock));
    const checked = (data: VaultData) => and(data, ...setBalances(data, [{ accountId: 'chq', cents: balance(data, 'chq', 10) }], at(10)));
    const deleted = (data: VaultData) => missing(and(data, ...deleteTransaction(data, [...data.transaction.values()].find(({ source }) => source === 'quick')!.id)));
    const none = world(settings(), chq());
    // Only lines, and it isn't one of them.
    expect(deleted(checked(read(late(1)(none), download(0, 8, [line(6, -1000)]))))).toEqual([-5000]);
    // A balance of day 8, though its last line is older.
    const told = { ...download(0, 1, [line(1, -1000)]), opening: 100000, closing: 99000, asOf: day(8) };
    expect(deleted(checked(read(late(3)(none), told)))).toEqual([]);
  });

  test('a statement read by version 1.1.0 gives back only what it explained itself', () => {
    const gap = [...start.transaction.values()].find(({ source }) => source === 'adjustment')!;
    const old = read(start, paper(0, 4, 100000, [line(3, -10000)]));
    // That version kept the whole of it, the way it was before.
    const was = and(old, ...[...old.import.values()].map((batch) => put('import', { ...batch, gaps: undefined, replaced: [gap] })));
    const both = read(was, download(5, 9, [line(6, -5000)]));
    expect(missing(both)).toEqual([-15000]);
    expect(missing(without(both, (batch) => !isFile(batch)))).toEqual([-25000]);
    expect(missing(without(without(both, isFile), () => true))).toEqual([-30000]);
  });
});

test('goals wait while the bank\'s file is asked for, until you say later', () => {
  const old = read(world(settings({ checkedWeek: FRIDAY, lastBackupAt: Date.UTC(2030, 10, 9) }), chq({ balance: 90000 }), goal({ weekly: 2000 })), download(0, 1, [line(1, -1000)]));
  const ids = (data: VaultData) => nudges(data, see(data, 8), Date.UTC(2030, 10, 9)).map(({ id }) => id);
  expect(ids(old)).toContain('fetch');
  expect(ids(old)).not.toContain('goals');
  const later = and(old, settings({ checkedWeek: day(7), lastBackupAt: Date.UTC(2030, 10, 9), snoozed: { fetch: day(14) } }));
  expect(ids(later)).toContain('goals');
});
