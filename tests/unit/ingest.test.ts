import { describe, expect, test } from 'vitest';
import { type Account, applyChanges, type Change, emptyData, put, type Rule, type Transaction, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { makeRepeat } from '../fixtures/world';

const AT = 1_930_000_000_000;
const buy = (date: string, cents: number, text = 'Xpos Winners 204 Magog QCCA'): ParsedLine => ({ date, type: 'Achat point de vente', text, cents });
const statement = (lines: ParsedLine[], more: Partial<ParsedStatement> = {}): ParsedStatement => {
  const opening = more.opening ?? 100000;
  return {
    bank: 'scotia', type: 'chequing', last4: '2233', from: '2030-11-01', to: '2030-11-30',
    opening, closing: opening + lines.reduce((a, l) => a + l.cents, 0), offBy: 0, lines, ...more,
  };
};
const coffee = (date: string, posted: string): ParsedLine => ({ date, posted, type: '', text: 'CAFE TRUC MAGOG QC', cents: -275 });
const cardStatement = (from: string, to: string, lines: ParsedLine[]) => statement(lines, { type: 'card', last4: '1234', opening: -10000, from, to });
const account = (more: Partial<Account> = {}): Account => ({
  id: 'chq', name: 'Scotia', bank: 'scotia', type: 'chequing', spendable: true,
  balance: 50000, balanceDate: '2030-10-31', balanceAt: 1, balanceFrom: 'you', order: 0, createdAt: 1, ...more,
});
const quick = (more: Partial<Transaction> = {}): Transaction => ({
  id: 'q1', accountId: 'chq', date: '2030-11-04', cents: -1250, kind: 'expense', name: '', merchant: 'quick',
  categoryId: 'gifts', categoryBy: 'you', note: 'for Sam', source: 'quick', createdAt: 5, ...more,
});
const world = (...changes: Parameters<typeof applyChanges>[1]): VaultData => applyChanges(emptyData(), changes);
const importInto = (data: VaultData, s: ParsedStatement, hash = 'h1') => {
  const review = reviewStatement(s, data, { hash, at: AT });
  return { review, data: applyChanges(data, saveReview(review)) };
};
const txs = (data: VaultData) => [...data.transaction.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.cents - b.cents));

describe('accounts', () => {
  test('the first statement creates the account with its real balance', () => {
    const { review, data } = importInto(world(), statement([buy('2030-11-02', -2000)]));
    expect(review.accountIsNew).toBe(true);
    const [created] = [...data.account.values()];
    expect(created).toMatchObject({ bank: 'scotia', type: 'chequing', last4: '2233', spendable: true, balance: 98000, balanceDate: '2030-11-30', balanceFrom: 'statement' });
  });

  test('an account typed in by hand is adopted, not doubled', () => {
    const { review, data } = importInto(world(put('account', account())), statement([buy('2030-11-02', -2000)]));
    expect(review.accountIsNew).toBe(false);
    expect([...data.account.values()]).toHaveLength(1);
    expect(data.account.get('chq')).toMatchObject({ last4: '2233', balance: 98000, balanceDate: '2030-11-30' });
  });

  test('a balance typed in after the statement stays', () => {
    const { data } = importInto(world(put('account', account({ balance: 70000, balanceDate: '2030-12-10' }))), statement([buy('2030-11-02', -2000)]));
    expect(data.account.get('chq')).toMatchObject({ balance: 70000, balanceDate: '2030-12-10', balanceFrom: 'you', last4: '2233' });
  });

  test('another account number is another account', () => {
    const { data } = importInto(world(put('account', account({ last4: '9999' }))), statement([]));
    expect(data.account.size).toBe(2);
  });

  test('a card never counts as spendable, and what is owed at first is old debt', () => {
    const card = statement([{ date: '2030-11-13', type: '', text: 'BIDULE.COM 123', cents: -5000 }], {
      type: 'card', last4: '1234', opening: -150000, apr: 19.99, creditLimit: 500000, minPayment: 8000, dueDate: '2030-12-20',
    });
    const { review, data } = importInto(world(), card);
    expect([...data.account.values()][0]).toMatchObject({ type: 'card', spendable: false, balance: -155000, carried: 155000, apr: 19.99, creditLimit: 500000 });
    expect(review.bill).toMatchObject({ cents: 8000, cadence: 'monthly', anchor: '2030-12-20', status: 'confirmed', from: 'statement' });
  });

  test('the next card statement keeps old debt and new purchases apart', () => {
    const first = importInto(world(), statement([], { type: 'card', last4: '1234', opening: -150000, minPayment: 8000, dueDate: '2030-12-20' }));
    const [card] = [...first.data.account.values()];
    const second = importInto(first.data, statement(
      [
        { date: '2030-12-03', type: '', text: 'BIDULE.COM 123', cents: -5000 },
        { date: '2030-12-20', type: '', text: 'SCOTIABANK TRANSIT 10001 MAGOG PQ', cents: 8000 },
        { date: '2030-12-30', type: '', text: 'INTERETS SUR ACHATS', cents: -2700 },
      ],
      { type: 'card', last4: '1234', opening: -150000, from: '2030-12-01', to: '2030-12-31', minPayment: 8100, dueDate: '2031-01-20' },
    ), 'h2');
    // 150000 - 8000 paid + 2700 interest
    expect(second.data.account.get(card!.id)).toMatchObject({ balance: -149700, carried: 144700 });
    expect(second.review.bill).toMatchObject({ cents: 8100, anchor: '2031-01-20' });
    expect(second.data.recurring.size).toBe(1);
  });
});

describe('duplicates', () => {
  test('two identical coffees stay two, and importing again adds nothing', () => {
    const s = statement([buy('2030-11-02', -450), buy('2030-11-02', -450), buy('2030-11-03', -900)]);
    const once = importInto(world(), s);
    expect(once.review).toMatchObject({ added: 3, known: 0 });
    const twice = importInto(once.data, s, 'other-file');
    expect(twice.review).toMatchObject({ added: 0, known: 3 });
    expect(twice.data.transaction.size).toBe(3);
  });

  test('overlapping statements only add what is missing', () => {
    const once = importInto(world(), statement([buy('2030-11-02', -450)]));
    const twice = importInto(once.data, statement([buy('2030-11-02', -450), buy('2030-11-02', -450), buy('2030-12-03', -700)], { to: '2030-12-31' }), 'h2');
    expect(twice.review).toMatchObject({ added: 2, known: 1 });
  });

  test('the same month in the other language adds nothing', () => {
    const once = importInto(world(), statement([{ date: '2030-11-03', type: 'Pment Crt Cr./LDC', text: '', cents: -7000 }]));
    const twice = importInto(once.data, statement([{ date: '2030-11-03', type: 'Credit card payment', text: '', cents: -7000 }]), 'h2');
    expect(twice.review).toMatchObject({ added: 0, known: 1 });
  });

  test('the same price on the same day, on the next card statement, is another purchase', () => {
    // Both bought on the closing day. The second one was posted two days later, so the next statement has it.
    const once = importInto(world(), cardStatement('2030-10-13', '2030-11-12', [coffee('2030-11-12', '2030-11-12')]));
    const next = cardStatement('2030-11-13', '2030-12-12', [coffee('2030-11-12', '2030-11-14')]);
    const twice = importInto(once.data, next, 'h2');
    expect(twice.review).toMatchObject({ added: 1, known: 0 });
    expect(twice.data.transaction.size).toBe(2);
    expect(importInto(twice.data, next, 'h3').review).toMatchObject({ added: 0, known: 1 });
  });

  test('the same file is recognised', () => {
    const once = importInto(world(), statement([buy('2030-11-02', -450)]));
    expect(reviewStatement(statement([]), once.data, { hash: 'h1', at: AT }).alreadyImported).toMatchObject({ fileHash: 'h1' });
    expect(once.review.alreadyImported).toBeNull();
  });
});

describe('quick adds', () => {
  test('a quick add becomes the bank line and keeps your category and note', () => {
    const { review, data } = importInto(world(put('account', account()), put('transaction', quick())), statement([buy('2030-11-06', -1250)]));
    expect(review).toMatchObject({ added: 0, matched: 1 });
    expect(txs(data)).toHaveLength(1);
    expect(data.transaction.get('q1')).toMatchObject({ date: '2030-11-06', name: 'Winners', categoryId: 'gifts', categoryBy: 'you', note: 'for Sam', source: 'statement' });
  });

  test('one quick add matches only one bank line', () => {
    const { review, data } = importInto(world(put('account', account()), put('transaction', quick())), statement([buy('2030-11-05', -1250), buy('2030-11-05', -1250)]));
    expect(review).toMatchObject({ added: 1, matched: 1 });
    expect(data.transaction.size).toBe(2);
  });

  test('the same coffee every day, posted days later, is never counted twice', () => {
    const typed = ['04', '05', '06', '07', '08'].map((day) => put('transaction', quick({ id: day, date: `2030-11-${day}`, cents: -275 })));
    const posted = ['2030-11-06', '2030-11-07', '2030-11-08', '2030-11-11', '2030-11-12'];
    const { review, data } = importInto(world(put('account', account()), ...typed), statement(posted.map((date) => buy(date, -275))));
    expect(review).toMatchObject({ added: 0, matched: 5 });
    expect(txs(data).map((tx) => tx.date)).toEqual(posted);
  });

  describe('two purchases at the same price', () => {
    const resto = 'Xpos Resto Bidule Magog QCCA';

    test('one you forgot to type leaves the next one alone', () => {
      const start = world(put('account', account()), put('transaction', quick({ date: '2030-11-05' })));
      const { data } = importInto(start, statement([buy('2030-11-04', -1250, resto), buy('2030-11-05', -1250)]));
      expect(txs(data)).toMatchObject([{ name: 'Resto Bidule', categoryBy: 'auto' }, { id: 'q1', name: 'Winners', categoryId: 'gifts' }]);
    });

    test('each one keeps its day, even when the bank posts the second one first', () => {
      const start = world(put('account', account()), put('transaction', quick()), put('transaction', quick({ id: 'q2', date: '2030-11-06' })));
      const { data } = importInto(start, statement([buy('2030-11-06', -1250, resto), buy('2030-11-07', -1250)]));
      expect(data.transaction.get('q1')!.name).toBe('Winners');
      expect(data.transaction.get('q2')!.name).toBe('Resto Bidule');
    });

    test('the account you typed it on comes first, even when you typed it a day late', () => {
      const card = account({ id: 'card', type: 'card', spendable: false });
      const start = world(put('account', account()), put('account', card), put('transaction', quick({ id: 'on-card', accountId: 'card' })), put('transaction', quick({ date: '2030-11-05' })));
      const { data } = importInto(start, statement([buy('2030-11-04', -1250)]));
      expect(data.transaction.get('q1')!.source).toBe('statement');
      expect(data.transaction.get('on-card')!.source).toBe('quick');
    });
  });

  test('a card prints the day you bought something, so one typed a day late is found before one from the day before', () => {
    const card = account({ type: 'card', spendable: false });
    const start = world(put('account', card), put('transaction', quick({ date: '2030-11-11', cents: -275 })), put('transaction', quick({ id: 'late', date: '2030-11-13', cents: -275 })));
    const once = importInto(start, cardStatement('2030-10-13', '2030-11-12', [coffee('2030-11-12', '2030-11-12')]));
    expect(once.data.transaction.get('late')!.source).toBe('statement');
    // The bank was slow with the first one, so it is on the next statement.
    const twice = importInto(once.data, cardStatement('2030-11-13', '2030-12-12', [coffee('2030-11-11', '2030-11-14')]), 'h2');
    expect(twice.review).toMatchObject({ added: 0, matched: 1 });
  });

  test('too far apart in time, another amount, or paid in cash is not a match', () => {
    const start = (tx: Transaction) => world(put('account', account()), put('account', account({ id: 'cash', type: 'cash', bank: 'other' })), put('transaction', tx));
    expect(importInto(start(quick()), statement([buy('2030-11-12', -1250)])).review.matched).toBe(0);
    expect(importInto(start(quick()), statement([buy('2030-11-02', -1250)])).review.matched).toBe(0);
    expect(importInto(start(quick()), statement([buy('2030-11-05', -1500)])).review.matched).toBe(0);
    expect(importInto(start(quick({ accountId: 'cash' })), statement([buy('2030-11-05', -1250)])).review.matched).toBe(0);
  });

  describe('a price typed in a hurry', () => {
    const typed = (cents: number, ...more: Change[]) => world(put('account', account()), put('transaction', quick({ cents })), ...more);

    test('becomes the price the bank charged, and the check shows what you had typed', () => {
      const { review, data } = importInto(typed(-700), statement([buy('2030-11-05', -689)]));
      expect(review).toMatchObject({ added: 0, matched: 1, lines: [{ status: 'matched', typed: -700 }] });
      expect(txs(data)).toMatchObject([{ id: 'q1', cents: -689, categoryId: 'gifts', note: 'for Sam' }]);
    });

    test('comes before the exact price on another account', () => {
      const card = put('account', account({ id: 'card', type: 'card', spendable: false }));
      const { data } = importInto(typed(-300, card, put('transaction', quick({ id: 'on-card', accountId: 'card', cents: -275 }))), statement([buy('2030-11-04', -275)]));
      expect(data.transaction.get('q1')!.source).toBe('statement');
      expect(data.transaction.get('on-card')!.source).toBe('quick');
    });

    test('gives way to the exact price', () => {
      const { review } = importInto(typed(-700), statement([buy('2030-11-04', -689), buy('2030-11-05', -700)]));
      expect(review.lines.map(({ status }) => status)).toEqual(['new', 'matched']);
      expect(review.lines[1]).not.toHaveProperty('typed');
    });

    test.each([
      [-300, -400, 1], // rounded: a dollar is always close
      [-300, -401, 0],
      [-2000, -2300, 1], // without the tax or a small tip
      [-2000, -2301, 0],
      [-2000, -1699, 0],
    ])('%i typed, %i charged: %i match', (cents, charged, matched) => {
      expect(importInto(typed(cents), statement([buy('2030-11-04', charged)])).review.matched).toBe(matched);
    });

    test('is never money you moved: that isn\'t a purchase', () => {
      const moved = world(put('account', account()), put('transaction', quick({ cents: -10000, kind: 'transfer' })));
      expect(importInto(moved, statement([buy('2030-11-04', -9500)])).review.matched).toBe(0);
    });

    test('is never mistaken for a bill, a withdrawal, or something on another account', () => {
      const bill = put('recurring', makeRepeat({ merchant: 'winners', cents: 1264, anchor: '2030-11-04' }));
      expect(importInto(typed(-1250, bill), statement([buy('2030-11-04', -1264)])).review.matched).toBe(0);
      expect(importInto(typed(-2100), statement([{ date: '2030-11-04', type: 'Retrait GAB', text: '', cents: -2000 }])).review.matched).toBe(0);
      const onCard = world(put('account', account()), put('account', account({ id: 'card', type: 'card', spendable: false })), put('transaction', quick({ accountId: 'card' })));
      expect(importInto(onCard, statement([buy('2030-11-04', -1264)])).review.matched).toBe(0);
    });
  });

  test('a quick add put on the wrong card is still the same purchase', () => {
    const data = world(put('account', account()), put('account', account({ id: 'card', type: 'card', spendable: false })), put('transaction', quick({ accountId: 'card' })));
    const after = importInto(data, statement([buy('2030-11-05', -1250)]));
    expect(after.review.matched).toBe(1);
    expect(after.data.transaction.get('q1')!.accountId).toBe('chq');
  });

  test('pay you confirmed by hand takes the real amount from the bank', () => {
    const pay = quick({ id: 'p1', cents: 90000, kind: 'income', incomeType: 'pay', merchant: 'quick', source: 'pay', date: '2030-11-15' });
    const { data } = importInto(world(put('account', account()), put('transaction', pay)), statement([{ date: '2030-11-15', type: 'Depot direct', text: 'PAIE BIDULE INC', cents: 91234 }]));
    expect(txs(data)).toHaveLength(1);
    expect(data.transaction.get('p1')).toMatchObject({ cents: 91234, incomeType: 'pay' });
  });

  test('"not tracked" money shrinks by what the statement explains', () => {
    const gap = quick({ id: 'a1', cents: -10000, merchant: 'adjustment', source: 'adjustment', since: '2030-11-01', date: '2030-12-04', categoryId: 'other' });
    const start = world(put('account', account({ balance: 60000, balanceDate: '2030-12-04' })), put('transaction', gap));
    const partly = importInto(start, statement([buy('2030-11-10', -7000)]));
    expect(partly.data.transaction.get('a1')!.cents).toBe(-3000);
    const fully = importInto(partly.data, statement([buy('2030-12-02', -2500)], { from: '2030-12-01', to: '2030-12-31' }), 'h2');
    expect(fully.data.transaction.has('a1')).toBe(false);
  });
});

describe('categories', () => {
  test('your own rule wins over the built-in list', () => {
    const rule = put('rule', { id: 'r1', merchant: 'winners', categoryId: 'gifts', createdAt: 1 });
    const { data } = importInto(world(rule), statement([buy('2030-11-02', -2000)]));
    expect(txs(data)[0]).toMatchObject({ categoryId: 'gifts', categoryBy: 'rule' });
  });

  describe('money coming in and purchases at the same place are learned apart', () => {
    const deposit = { date: '2030-11-03', type: 'Depot', text: 'Xpos Winners 204 Magog QCCA', cents: 4000 };
    const refund = { date: '2030-11-04', type: 'Redressement', text: 'Xpos Winners 204 Magog QCCA', cents: 1500 };
    const three = statement([buy('2030-11-02', -2000), deposit, refund]);
    const learned = (...rules: Partial<Rule>[]) => txs(importInto(world(...rules.map((rule, i) => put('rule', { id: `r${i}`, merchant: 'winners', createdAt: 1, ...rule }))), three).data);

    test('what you said about money in changes no purchase', () => {
      const [bought, came] = learned({ into: true, kind: 'income', incomeType: 'side' });
      expect(bought).toMatchObject({ kind: 'expense', categoryId: 'shopping', categoryBy: 'auto' });
      expect(came).toMatchObject({ kind: 'income', incomeType: 'side', categoryBy: 'rule' });
      expect(came!.unsure).toBeUndefined();
    });

    test('a category for the purchases covers the refunds, but not money you never sorted', () => {
      const [bought, came, back] = learned({ categoryId: 'gifts' });
      expect(bought).toMatchObject({ kind: 'expense', categoryId: 'gifts', categoryBy: 'rule' });
      expect(came).toMatchObject({ kind: 'income', unsure: true, categoryBy: 'auto' });
      expect(back).toMatchObject({ kind: 'expense', categoryId: 'gifts', categoryBy: 'rule' });
    });

    test('money in that you call a refund goes where the purchases go', () => {
      const [, came] = learned({ categoryId: 'gifts' }, { into: true, kind: 'expense' });
      expect(came).toMatchObject({ kind: 'expense', categoryId: 'gifts', categoryBy: 'rule' });
    });
  });

  test('a reversal follows the purchase it cancels', () => {
    const once = importInto(world(), statement([buy('2030-11-02', -2000)]));
    const [bought] = txs(once.data);
    const fixed = applyChanges(once.data, [put('transaction', { ...bought!, categoryId: 'gifts', categoryBy: 'you' })]);
    const { data } = importInto(fixed, statement([{ date: '2030-12-02', type: 'Redressement', text: 'Xpos Winners 204 Magog QCCA', cents: 2000 }], { from: '2030-12-01', to: '2030-12-31' }), 'h2');
    expect(txs(data)[1]).toMatchObject({ kind: 'expense', cents: 2000, categoryId: 'gifts' });
  });

  test('cash from a machine lands in the wallet', () => {
    const wallet = put('account', account({ id: 'cash', type: 'cash', bank: 'other', balance: 1000, balanceDate: '2030-11-01' }));
    const { data } = importInto(world(wallet), statement([{ date: '2030-11-02', type: 'Retrait GAB', text: '', cents: -6000 }]));
    expect(txs(data).map((t) => [t.accountId === 'cash', t.cents, t.kind])).toEqual([[false, -6000, 'transfer'], [true, 6000, 'transfer']]);
  });
});

describe('undo', () => {
  test('undoing an import puts everything back', () => {
    const before = world(put('account', account()), put('transaction', quick()));
    const { data } = importInto(before, statement([buy('2030-11-02', -450), buy('2030-11-06', -1250)]));
    const [batch] = [...data.import.values()];
    const after = applyChanges(data, undoImport(batch!, data));
    expect(txs(after)).toEqual(txs(before));
    expect(after.account.get('chq')).toEqual(before.account.get('chq'));
    expect(after.import.size + after.snapshot.size).toBe(0);
  });

  test('undoing the import that created an account removes the account too', () => {
    const { data } = importInto(world(), statement([buy('2030-11-02', -450)]));
    const after = applyChanges(data, undoImport([...data.import.values()][0]!, data));
    expect(after.account.size).toBe(0);
  });
});
