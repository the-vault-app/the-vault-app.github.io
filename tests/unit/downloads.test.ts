import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { type Account, applyChanges, type Change, emptyData, put, type Transaction, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { makeRepeat, settings } from '../fixtures/world';

/** The bank's own download, taken any day, next to the monthly statement of the same account. */

const AT = 1_930_000_000_000;
const buy = (date: string, cents: number, text = 'Xpos Winners 204 Magog QCCA'): ParsedLine => ({ date, type: 'Achat point de vente', text, cents });
const got = (date: string, cents: number, text = 'WINNERS 204 MAGOG'): ParsedLine => ({ date, type: '', text, cents });
const total = (lines: ParsedLine[]) => lines.reduce((sum, { cents }) => sum + cents, 0);

const paper = (lines: ParsedLine[], more: Partial<ParsedStatement> = {}): ParsedStatement => {
  const opening = more.opening ?? 100000;
  return { bank: 'scotia', type: 'chequing', last4: '2233', from: '2030-11-01', to: '2030-11-30', opening, closing: opening + total(lines), offBy: 0, lines, ...more };
};
const download = (lines: ParsedLine[], more: Partial<ParsedStatement> = {}): ParsedStatement => ({
  bank: 'scotia', type: 'chequing', last4: '2233', from: '2030-11-01', to: '2030-11-15', opening: null, closing: null, offBy: null, lines, download: true, ...more,
});
const account = (more: Partial<Account> = {}): Change =>
  put('account', {
    id: 'chq', name: 'Scotia', bank: 'scotia', type: 'chequing', spendable: true, last4: '2233',
    balance: 100000, balanceDate: '2030-10-31', balanceAt: 1, balanceFrom: 'you', order: 0, createdAt: 1, ...more,
  });
const typed = (more: Partial<Transaction> = {}): Change =>
  put('transaction', {
    id: 'q1', accountId: 'chq', date: '2030-11-04', cents: -1250, kind: 'expense', name: '', merchant: 'quick',
    categoryId: 'gifts', categoryBy: 'you', note: 'for Sam', source: 'quick', createdAt: 5, ...more,
  });

const world = (...changes: Change[]): VaultData => applyChanges(emptyData(), [account(), ...changes]);
const read = (data: VaultData, file: ParsedStatement) => {
  const review = reviewStatement(file, data, { hash: `h${data.import.size}`, at: AT + data.import.size });
  return { review, data: applyChanges(data, saveReview(review)) };
};
const readAll = (data: VaultData, ...files: ParsedStatement[]) => files.reduce((before, file) => read(before, file).data, data);
const remove = (data: VaultData, which: (batch: { download?: boolean | undefined; to: string }) => boolean) => applyChanges(data, undoImport([...data.import.values()].find(which)!, data));
const isDownload = ({ download: is }: { download?: boolean | undefined }) => !!is;
const isPaper = (batch: { download?: boolean | undefined }) => !isDownload(batch);
const lines = (data: VaultData) =>
  [...data.transaction.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.cents - b.cents)).map(({ date, cents, source }) => `${date} ${cents} ${source}`);
const balance = (data: VaultData, today: string) => summarize(applyChanges(data, [settings()]), today).accounts[0]!.balance;

describe('downloads that overlap', () => {
  test('keep every line once, and two identical coffees stay two', () => {
    const first = read(world(), download([got('2030-11-10', -275), got('2030-11-10', -275), got('2030-11-12', -900)]));
    expect(first.review).toMatchObject({ added: 3, known: 0 });
    const next = read(first.data, download([got('2030-11-10', -275), got('2030-11-10', -275), got('2030-11-12', -900), got('2030-11-18', -275)], { from: '2030-11-08', to: '2030-11-22' }));
    expect(next.review).toMatchObject({ added: 1, known: 3 });
    expect(next.data.transaction.size).toBe(4);
  });

  test('the same price a day later is another purchase', () => {
    const { review } = read(readAll(world(), download([got('2030-11-10', -275)])), download([got('2030-11-10', -275), got('2030-11-11', -275)], { to: '2030-11-16' }));
    expect(review).toMatchObject({ added: 1, known: 1 });
  });

  test('a line stays as long as one of them has it', () => {
    const both = readAll(world(), download([got('2030-11-10', -275), got('2030-11-02', -900)]), download([got('2030-11-10', -275)], { from: '2030-11-08', to: '2030-11-22' }));
    const left = remove(both, ({ to }) => to === '2030-11-15');
    expect(lines(left)).toEqual(['2030-11-10 -275 download']);
    // The one that's left knows it: reading the removed one again doesn't double it.
    expect(read(left, download([got('2030-11-10', -275), got('2030-11-02', -900)])).review).toMatchObject({ added: 1, known: 1 });
    expect(remove(left, isDownload).transaction.size).toBe(0);
  });
});

describe('the monthly statement on top of downloads', () => {
  const november = download([got('2030-11-04', -1250), got('2030-11-08', -4000), got('2030-11-10', -275)]);
  const statement = paper([buy('2030-11-06', -1250), buy('2030-11-08', -4000), buy('2030-11-12', -275), buy('2030-11-25', -275)]);

  test('is recognised by price and nearest day, whichever comes first', () => {
    const after = read(readAll(world(), november), statement);
    expect(after.review).toMatchObject({ added: 1, known: 3 });
    const other = read(readAll(world(), statement), november);
    expect(other.review).toMatchObject({ added: 0, known: 3 });
    // The statement's day counts: that's the day its balance goes by.
    const days = ['2030-11-06 -1250 statement', '2030-11-08 -4000 statement', '2030-11-12 -275 statement', '2030-11-25 -275 statement'];
    expect(lines(after.data)).toEqual(days);
    expect(lines(other.data)).toEqual(days);
  });

  test('five days apart, or another price, is another purchase', () => {
    expect(read(readAll(world(), download([got('2030-11-04', -1250)])), paper([buy('2030-11-09', -1250)])).review).toMatchObject({ added: 1, known: 0 });
    expect(read(readAll(world(), download([got('2030-11-04', -1250)])), paper([buy('2030-11-04', -1251)])).review).toMatchObject({ added: 1, known: 0 });
  });

  test('each line is used once, and one moves over when that saves another', () => {
    // The closest day alone would pair the 8th with the 9th, and leave the 5th with nothing.
    const { review } = read(readAll(world(), download([got('2030-11-05', -275), got('2030-11-08', -275)])), paper([buy('2030-11-09', -275), buy('2030-11-12', -275)]));
    expect(review).toMatchObject({ added: 0, known: 2 });
  });

  test('a line one statement has can\'t also be the next one\'s', () => {
    const data = readAll(world(), download([got('2030-11-29', -275)]), paper([buy('2030-11-30', -275)]));
    const { review } = read(data, paper([buy('2030-12-02', -275)], { from: '2030-12-01', to: '2030-12-31' }));
    expect(review).toMatchObject({ added: 1, known: 0 });
  });

  describe('what a file can\'t have never takes the place of what it has', () => {
    const both = (a: ParsedStatement, b: ParsedStatement) => [readAll(world(), a, b), readAll(world(), b, a)];

    test('a coffee from after the statement', () => {
      const statement = paper([buy('2030-11-24', -275), buy('2030-11-28', -275)]);
      const week = download([got('2030-11-28', -275), got('2030-12-02', -275)], { from: '2030-11-25', to: '2030-12-08' });
      for (const data of both(statement, week)) {
        expect(lines(data)).toEqual(['2030-11-24 -275 statement', '2030-11-28 -275 statement', '2030-12-02 -275 download']);
        expect(lines(remove(data, isPaper))).toEqual(['2030-11-28 -275 download', '2030-12-02 -275 download']);
        expect(lines(remove(data, isDownload))).toEqual(['2030-11-24 -275 statement', '2030-11-28 -275 statement']);
      }
    });

    test('a coffee from before the download', () => {
      // A card: what you bought on the 29th only comes on the next statement.
      const statement = paper([buy('2030-11-24', -275), buy('2030-11-26', -275)]);
      const week = download([got('2030-11-26', -275), got('2030-11-29', -275)], { from: '2030-11-25', to: '2030-12-08' });
      for (const data of both(statement, week)) expect(lines(data)).toEqual(['2030-11-24 -275 statement', '2030-11-26 -275 statement', '2030-11-29 -275 download']);
    });

    test('a coffee from its last days that the bank posted too late for it', () => {
      const card = (bought: string, posted: string) => ({ ...buy(bought, -275), posted });
      const statement = paper([card('2030-11-20', '2030-11-23'), card('2030-11-23', '2030-11-23'), card('2030-11-25', '2030-11-26')]);
      // This website shows the day you bought it.
      const week = download([got('2030-11-23', -275), got('2030-11-25', -275), got('2030-11-29', -275)], { from: '2030-11-22', to: '2030-12-05' });
      for (const data of both(statement, week)) {
        expect(lines(data)).toEqual(['2030-11-20 -275 statement', '2030-11-23 -275 statement', '2030-11-25 -275 statement', '2030-11-29 -275 download']);
        expect(lines(remove(data, isPaper))).toEqual(['2030-11-23 -275 download', '2030-11-25 -275 download', '2030-11-29 -275 download']);
      }
    });

    test('but either day a card prints will do', () => {
      const statement = paper([{ ...buy('2030-11-23', -275), posted: '2030-11-25' }]);
      for (const data of both(statement, download([got('2030-11-25', -275)], { from: '2030-11-25', to: '2030-12-08' }))) expect(data.transaction.size).toBe(1);
    });
  });

  test('is never taken for "already added" because it brings nothing new', () => {
    const same = download([got('2030-11-04', -1250)], { to: '2030-11-30' });
    const { review, data } = read(readAll(world(), same), paper([buy('2030-11-04', -1250)]));
    expect(review.alreadyImported).toBeNull();
    expect(data.account.get('chq')).toMatchObject({ balance: 98750, balanceDate: '2030-11-30', balanceFrom: 'statement' });
  });

  test('your category, note and bill stay', () => {
    const once = readAll(world(typed()), download([got('2030-11-05', -1250)]));
    expect([...once.transaction.values()]).toMatchObject([{ id: 'q1', source: 'download', categoryId: 'gifts', note: 'for Sam' }]);
    const twice = readAll(once, paper([buy('2030-11-06', -1250)]));
    expect([...twice.transaction.values()]).toMatchObject([{ id: 'q1', source: 'statement', date: '2030-11-06', categoryId: 'gifts', categoryBy: 'you', note: 'for Sam' }]);
  });

  test('takes the statement\'s words, so a bill looks the same every month', () => {
    const data = readAll(world(), download([got('2030-11-05', -1250, 'POS PURCHASE 0042')]), paper([buy('2030-11-06', -1250)]));
    expect([...data.transaction.values()]).toMatchObject([{ name: 'Winners', merchant: 'winners', categoryId: 'shopping' }]);
  });
});

describe('the website and the statement use other words', () => {
  const only = (data: VaultData, date: string) => [...data.transaction.values()].find((tx) => tx.date === date);
  const later = (line: ParsedLine) => download([line], { from: '2030-12-01', to: '2030-12-15' });

  test('a bill is known by its amount and its name somewhere in the line', () => {
    const bill = put('recurring', makeRepeat({ cadence: 'monthly', anchor: '2030-11-10', cents: 15000 }));
    const paid = (cents: number, text: string) => {
      const data = readAll(world(bill), download([got('2030-11-11', cents, text)]));
      return summarize(applyChanges(data, [settings()]), '2030-11-15').billsBetween('2030-11-10', '2030-11-10')[0]!.status;
    };
    expect(paid(-15000, 'MISC PAYMENT PRET ZED INC')).toBe('paid');
    expect(paid(-9000, 'MISC PAYMENT PRET ZED INC')).toBe('assumed');
    expect(paid(-15000, 'MISC PAYMENT PRET ZEDER')).toBe('assumed');
  });

  test('once a statement named a line, the same words are the same shop', () => {
    const learned = readAll(world(), download([got('2030-11-05', -1250, 'PURCHASE W-NNRS 204')]), paper([buy('2030-11-06', -1250)]));
    const next = readAll(learned, later(got('2030-12-03', -3000, 'PURCHASE W-NNRS 310')));
    expect(only(next, '2030-12-03')).toMatchObject({ name: 'Winners', merchant: 'winners', categoryId: 'shopping', raw: 'PURCHASE W-NNRS 310' });
  });

  test('words the bank uses for more than one shop say nothing', () => {
    const learned = readAll(
      world(),
      download([got('2030-11-05', -1250, 'PURCHASE'), got('2030-11-15', -4000, 'PURCHASE')]),
      paper([buy('2030-11-05', -1250), buy('2030-11-15', -4000, 'Xpos Resto Bidule Magog QCCA')]),
    );
    expect(only(readAll(learned, later(got('2030-12-03', -3000, 'PURCHASE'))), '2030-12-03')!.name).toBe('Purchase');
  });
});

describe('taking files out', () => {
  const week = download([got('2030-11-04', -1250), got('2030-11-08', -4000)]);
  const month = paper([buy('2030-11-06', -1250), buy('2030-11-08', -4000), buy('2030-11-25', -700)]);

  test('the download goes, what the statement also has stays', () => {
    const left = remove(readAll(world(), week, month), isDownload);
    expect(lines(left)).toEqual(['2030-11-06 -1250 statement', '2030-11-08 -4000 statement', '2030-11-25 -700 statement']);
    expect(read(left, week).review).toMatchObject({ added: 0, known: 2 });
  });

  test('the statement goes, what the download also has goes back to its day', () => {
    for (const files of [[week, month], [month, week]] as const) {
      const left = remove(readAll(world(), ...files), isPaper);
      expect(lines(left)).toEqual(['2030-11-04 -1250 download', '2030-11-08 -4000 download']);
      expect(left.account.get('chq')).toMatchObject({ balance: 100000, balanceDate: '2030-10-31', balanceFrom: 'you' });
      expect(read(left, month).review).toMatchObject({ added: 1, known: 2 });
    }
  });

  test('on a card, a statement that goes takes its posting day along', () => {
    const card = account({ id: 'card', type: 'card', last4: '1234', spendable: false, balance: -5000, order: 1 });
    const kind = { type: 'card', last4: '1234' } as const;
    const line = { ...buy('2030-11-05', -1250), type: '' };
    const both = readAll(world(card), download([got('2030-11-07', -1250)], kind), paper([{ ...line, posted: '2030-11-07' }], { ...kind, opening: -5000 }));
    expect([...both.transaction.values()]).toMatchObject([{ date: '2030-11-05', posted: '2030-11-07' }]);
    const [left] = [...remove(both, isPaper).transaction.values()];
    expect([left!.date, left!.posted]).toEqual(['2030-11-07', undefined]);
  });

  test('what you typed only comes back with the last one', () => {
    for (const files of [[week, month], [month, week]] as const) {
      for (const first of [isDownload, isPaper]) {
        const before = world(typed());
        const both = readAll(before, ...files);
        expect(both.transaction.size).toBe(3);
        const one = remove(both, first);
        expect(one.transaction.get('q1')).toMatchObject({ note: 'for Sam', source: first === isPaper ? 'download' : 'statement' });
        expect(lines(one)).toHaveLength(first === isPaper ? 2 : 3);
        const none = remove(one, () => true);
        expect(none.transaction).toEqual(before.transaction);
        expect(none.account).toEqual(before.account);
        expect([none.import.size, none.snapshot.size]).toEqual([0, 0]);
      }
    }
  });

  test('cash from a machine stays in the wallet while one of them has it', () => {
    const wallet = account({ id: 'cash', type: 'cash', bank: 'other', last4: undefined, balance: 0, order: 1 });
    const out = { date: '2030-11-05', type: 'Retrait GAB', text: '', cents: -6000 };
    const both = readAll(world(wallet), download([out]), paper([{ ...out, date: '2030-11-06' }]));
    expect(both.transaction.size).toBe(2);
    const one = remove(both, isDownload);
    expect([...one.transaction.values()].map(({ accountId, cents }) => [accountId, cents]).sort()).toEqual([['cash', 6000], ['chq', -6000]]);
    expect(remove(one, isPaper).transaction.size).toBe(0);
  });
});

describe('taking files out leaves nothing behind', () => {
  const gap = typed({ id: 'gap', cents: -10000, merchant: 'adjustment', source: 'adjustment', since: '2030-11-01', date: '2030-11-10', note: undefined, categoryId: 'other' });
  const same = (left: VaultData, before: VaultData) => {
    expect(left.transaction).toEqual(before.transaction);
    expect(left.account).toEqual(before.account);
    expect([left.import.size, left.snapshot.size]).toEqual([0, 0]);
  };

  test('an account that a file started goes with the last file it has', () => {
    const none = applyChanges(emptyData(), []);
    const first = download([got('2030-11-10', -500)], { to: '2030-11-10', closing: 200000, asOf: '2030-11-10' });
    const second = download([got('2030-11-11', -5000)], { from: '2030-11-11', to: '2030-11-11' });
    const both = readAll(none, first, second);
    expect(both.account.size).toBe(1);
    const one = remove(both, ({ to }) => to === '2030-11-10');
    expect(one.account.size).toBe(1);
    same(remove(one, isDownload), none);
    // A balance you typed since is yours.
    const id = [...one.account.keys()][0]!;
    const mine = applyChanges(one, [put('account', { ...one.account.get(id)!, balance: 5, balanceFrom: 'you' })]);
    expect(remove(mine, isDownload).account.size).toBe(1);
  });

  test('"not tracked" money stays explained by a file that is left', () => {
    const before = world(account({ balance: 60000, balanceDate: '2030-11-10' }), gap);
    const a = download([got('2030-11-05', -10000)], { to: '2030-11-10' });
    const b = download([got('2030-11-05', -10000), got('2030-11-12', -1000)], { to: '2030-11-12' });
    const both = readAll(before, a, b);
    expect(both.transaction.has('gap')).toBe(false);
    const left = remove(both, ({ to }) => to === '2030-11-10');
    expect(lines(left)).toEqual(['2030-11-05 -10000 download', '2030-11-12 -1000 download']);
    same(remove(left, isDownload), before);
    same(remove(remove(both, ({ to }) => to === '2030-11-12'), isDownload), before);
  });

  test('"not tracked" money grows by just what the file that goes explained', () => {
    const before = world(account({ balance: 60000, balanceDate: '2030-11-10' }), gap);
    const files = [
      download([got('2030-11-03', -2000)], { to: '2030-11-04' }),
      download([got('2030-11-03', -2000), got('2030-11-06', -3000)], { from: '2030-11-02', to: '2030-11-07' }),
      download([got('2030-11-08', -1000)], { from: '2030-11-08', to: '2030-11-09' }),
    ];
    const all = readAll(before, ...files);
    const rest = (data: VaultData) => data.transaction.get('gap')?.cents;
    expect(rest(all)).toBe(-4000);
    const names = files.map(({ to }) => to);
    const left: Record<string, number> = { '0': -4000, '1': -7000, '2': -5000, '01': -9000, '02': -5000, '12': -8000, '012': -10000 };
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      let data = all;
      const gone: number[] = [];
      for (const i of order) {
        data = remove(data, ({ to }) => to === names[i]);
        gone.push(i);
        expect(rest(data), `without ${gone}`).toBe(left[[...gone].sort().join('')]);
      }
      same(data, before);
    }
  });
});

describe('a card statement the version before this one read', () => {
  // It didn't keep the day the bank posted a line.
  const card = account({ id: 'card', type: 'card', last4: '1234', spendable: false, balance: -5000, order: 1 });
  const kind = { type: 'card', last4: '1234' } as const;
  const old = (data: VaultData) => applyChanges(data, [...data.transaction.values()].map(({ posted: _, ...tx }) => put('transaction', tx)));
  const line = { ...buy('2030-11-28', -7500), type: '', posted: '2030-11-30' };
  const next = download([got('2030-11-30', -7500)], { ...kind, from: '2030-11-30', to: '2030-12-08' });

  test('isn\'t doubled by a download that starts on the posting day', () => {
    const { review, data } = read(old(readAll(world(card), paper([line], { ...kind, opening: -42500 }))), next);
    expect(review).toMatchObject({ added: 0, known: 1 });
    expect(summarize(applyChanges(data, [settings()]), '2030-12-08').accounts[1]!.balance).toBe(-50000);
  });

  test('a day that was kept is still gone by', () => {
    const { review } = read(readAll(world(card), paper([{ ...line, posted: '2030-11-28' }], { ...kind, opening: -42500 })), next);
    expect(review).toMatchObject({ added: 1, known: 0 });
  });
});

describe('a download is not a finished statement', () => {
  test('without a balance in it, your balance only moves by its lines', () => {
    const data = readAll(world(), download([got('2030-11-04', -1250)]));
    expect(data.account.get('chq')).toMatchObject({ balance: 100000, balanceDate: '2030-10-31', balanceFrom: 'you' });
    expect(data.snapshot.size).toBe(0);
    expect(balance(data, '2030-11-15')).toBe(98750);
  });

  test('with a balance in it, that is the balance on its day', () => {
    const file = download([got('2030-11-04', -1250)], { closing: 97000, asOf: '2030-11-16' });
    const data = readAll(world(), file);
    expect(data.account.get('chq')).toMatchObject({ balance: 97000, balanceDate: '2030-11-16', balanceFrom: 'download' });
    const back = remove(data, isDownload);
    expect(back.account.get('chq')).toMatchObject({ balance: 100000, balanceDate: '2030-10-31', balanceFrom: 'you' });
    expect(back.snapshot.size).toBe(0);
  });

  test('its balance beats one you typed the same day, not one from later', () => {
    const file = download([], { closing: 97000, asOf: '2030-11-15' });
    const at = (balanceDate: string) => readAll(applyChanges(emptyData(), [account({ balance: 99000, balanceDate })]), file).account.get('chq')!.balance;
    expect([at('2030-11-15'), at('2030-11-16')]).toEqual([97000, 99000]);
  });

  test('the statement that ends the same day has the last word', () => {
    const morning = download([got('2030-11-20', -500)], { to: '2030-11-30', closing: 99500, asOf: '2030-11-30' });
    const month = paper([buy('2030-11-20', -500), buy('2030-11-30', -70000)]);
    for (const files of [[morning, month], [month, morning]] as const) {
      const both = readAll(world(), ...files);
      expect(both.account.get('chq')).toMatchObject({ balance: 29500, balanceDate: '2030-11-30', balanceFrom: 'statement' });
      expect(both.snapshot.get('chq:2030-11-30')).toMatchObject({ cents: 29500 });
      expect(balance(both, '2030-12-01')).toBe(29500);
      const back = remove(both, isPaper);
      expect(back.account.get('chq')).toMatchObject({ balance: 99500, balanceFrom: 'download' });
      expect(back.snapshot.get('chq:2030-11-30')).toMatchObject({ cents: 99500 });
      expect(remove(both, isDownload).snapshot.get('chq:2030-11-30')).toMatchObject({ cents: 29500 });
      expect(remove(both, isDownload).account.get('chq')).toMatchObject({ balance: 29500, balanceFrom: 'statement' });
    }
  });

  test('something typed that its balance can\'t hold yet still counts', () => {
    const data = readAll(world(typed({ date: '2030-11-14' })), download([], { closing: 97000, asOf: '2030-11-15' }));
    expect(balance(data, '2030-11-15')).toBe(97000 - 1250);
  });

  test('a line the statement was too early for counts after it, whichever comes first', () => {
    // Bought on the 29th, posted on December 2nd.
    const late = download([got('2030-11-20', -4000), got('2030-11-29', -1250)], { from: '2030-11-19', to: '2030-12-03' });
    const month = paper([buy('2030-11-20', -4000)]);
    for (const files of [[late, month], [month, late]] as const) {
      const data = readAll(world(), ...files);
      expect(data.transaction.size).toBe(2);
      expect(balance(data, '2030-12-03')).toBe(96000 - 1250);
      // The next statement has it, and then it is in the balance.
      const next = read(data, paper([buy('2030-12-02', -1250)], { from: '2030-12-01', to: '2030-12-31', opening: 96000 }));
      expect(next.review).toMatchObject({ added: 0, known: 1 });
      expect(balance(next.data, '2030-12-31')).toBe(94750);
    }
  });

  test('"not tracked" money only shrinks by the lines it brings', () => {
    const gap = typed({ id: 'a1', cents: -10000, merchant: 'adjustment', source: 'adjustment', since: '2030-11-01', date: '2030-11-14', categoryId: 'other' });
    const data = readAll(world(account({ balance: 60000, balanceDate: '2030-11-14' }), gap), download([got('2030-11-05', -7000)]));
    expect(data.transaction.get('a1')!.cents).toBe(-3000);
  });

  describe('a bill that isn\'t on it', () => {
    const bill = put('recurring', makeRepeat({ cadence: 'monthly', anchor: '2030-11-10', cents: 15000 }));
    const status = (to: string) => {
      const data = readAll(world(bill), download([got('2030-11-04', -1250)], { to }));
      return summarize(applyChanges(data, [settings()]), '2030-11-25').billsBetween('2030-11-10', '2030-11-10')[0]?.status;
    };
    test('is only missing once the bank had time to show it', () => {
      expect(status('2030-11-17')).not.toBe('missing');
      expect(status('2030-11-18')).toBe('missing');
    });
  });
});
