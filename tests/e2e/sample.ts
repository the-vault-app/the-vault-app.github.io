import { addDays, diffDays, type ISODate } from '../../src/core/dates';
import { freshSettings } from '../../src/core/settings';
import { sealBackup } from '../../src/crypto/backup';
import { type Change, type Goal, put, type Transaction } from '../../src/data/model';

export const PASSWORD = 'made-up-password';

/** Tuesday. The week runs from Friday the 15th to Thursday the 21st. */
export const TODAY: ISODate = '2030-11-19';
const START: ISODate = '2030-09-02';
const FRIDAY: ISODate = '2030-11-15';
export const at = (day: ISODate, hour = 9) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`).getTime();

/** Three months of someone's money. Every name and amount is invented. */
export function sample(): Change[] {
  const txs: Transaction[] = [];
  const add = (date: ISODate, cents: number, name: string, categoryId: string, more: Partial<Transaction> = {}) => {
    if (date > TODAY) return;
    const batch = `${more.accountId === 'card' ? 'c' : 'b'}${date < '2030-11-01' ? 1 : 2}`;
    txs.push({
      id: `t${txs.length}`, accountId: 'chq', date, cents, kind: cents < 0 ? 'expense' : 'income', name, merchant: name.toLowerCase(), raw: `Achat ${name} Magog QC`,
      categoryId, categoryBy: 'auto', source: 'statement', importId: batch, bankKey: `k${txs.length}`, createdAt: at(date, 20), ...more,
    });
  };
  const wobble = (n: number, size: number) => Math.round(Math.sin(n * 12.9898) * size);

  for (let day = START, n = 0; day <= TODAY; day = addDays(day, 1), n++) {
    const age = diffDays(START, day);
    if (age % 7 === 4) add(day, -8600 + wobble(n, 1400), 'Épicerie Zed', 'groceries');
    if (age % 7 === 1) add(day, -2350 + wobble(n, 900), 'Resto Bidule', 'eating');
    if (age % 7 === 5) add(day, -1480 + wobble(n, 500), 'Café Truc', 'eating', { accountId: 'card' });
    if (age % 9 === 3) add(day, -4520 + wobble(n, 700), 'Essence Zed', 'transport');
    if (age % 11 === 6) add(day, -3100 + wobble(n, 1600), 'Boutique Machin', 'shopping', { accountId: 'card' });
    if (age % 13 === 8) add(day, -2890 + wobble(n, 300), 'Dépanneur Chose', 'alcohol');
    if (age % 10 === 2) add(day, -1999 + wobble(n, 800), 'Jeux Zed', 'fun', { accountId: 'card' });
    if (age % 14 === 11) add(day, -11875, 'Prêt Zed', 'debt', { merchant: 'pret zed' });
    if (day.endsWith('-03')) add(day, -9840, 'Assurance Bidule', 'car', { merchant: 'assurance bidule' });
    if (day.endsWith('-06')) add(day, -4599, 'Gym Zed', 'health', { merchant: 'gym zed' });
    if (day.endsWith('-08')) add(day, -1264, 'Musique Zed', 'subs', { merchant: 'musique zed' });
    if (age % 7 === 4 && day < '2030-10-01') add(day, 64000, 'Paie Machin inc.', 'other', { merchant: 'paie machin', incomeType: 'pay' });
  }
  add('2030-11-16', 15000, 'Interac received', 'other', { merchant: 'interac-in', raw: 'Virement Interac reçu', incomeType: 'other', unsure: true });
  add('2030-11-18', -700, 'Quick add', 'eating', { merchant: 'quick', raw: undefined, source: 'quick', note: 'Hot-dog', importId: undefined, bankKey: undefined });

  const account = { spendable: false, balanceDate: FRIDAY, balanceAt: at(FRIDAY, 8), balanceFrom: 'you' as const, createdAt: at(START) };
  const bill = { status: 'confirmed' as const, from: 'found' as const, setOn: FRIDAY, createdAt: at(FRIDAY) };
  const linesIn = (id: string) => txs.filter(({ importId }) => importId === id).length;
  const batch = (id: string, accountId: string, from: ISODate, to: ISODate) =>
    put('import', { id, fileHash: `made-up-${id}`, bank: 'scotia', accountId, from, to, opening: 0, closing: 0, added: linesIn(id), duplicates: 0, matched: 0, replaced: [], accountBefore: null, at: at(to) });
  return [
    put('settings', { ...freshSettings(TODAY, at(START)), target: '2031-02-06', checkedWeek: FRIDAY, lastBackupAt: at('2030-11-10') }),
    put('account', { ...account, id: 'chq', name: '', bank: 'scotia', type: 'chequing', last4: '1111', spendable: true, balance: 352775, order: 0 }),
    put('account', { ...account, id: 'card', name: '', bank: 'scotia', type: 'card', last4: '2222', balance: -74210, carried: 74210, apr: 19.99, order: 1 }),
    put('account', { ...account, id: 'bmo', name: '', bank: 'bmo', type: 'chequing', spendable: true, balance: 61840, order: 2 }),
    put('account', { ...account, id: 'tfsa', name: '', bank: 'wealthsimple', type: 'tfsa', balance: 250000, order: 3 }),
    put('account', { ...account, id: 'loan', name: 'Piano loan', bank: 'other', type: 'loan', balance: -340000, apr: 7.2, order: 4 }),
    ...txs.map((tx) => put('transaction', tx)),
    put('recurring', { ...bill, id: 'zed', name: 'Prêt Zed', merchant: 'pret zed', accountId: 'chq', categoryId: 'debt', cadence: 'biweekly', anchor: '2030-11-22', cents: 11875, min: 11875, max: 11875 }),
    put('recurring', { ...bill, id: 'insurance', name: 'Assurance Bidule', merchant: 'assurance bidule', accountId: 'chq', categoryId: 'car', cadence: 'monthly', anchor: '2030-11-03', day: 3, cents: 9840, min: 9840, max: 9840 }),
    put('recurring', { ...bill, id: 'pay-card', name: '', merchant: 'card-payment', debtId: 'card', categoryId: 'debt', cadence: 'monthly', anchor: '2030-12-05', day: 5, cents: 9000, min: 9000, max: 9000, from: 'you' }),
    put('recurring', { ...bill, id: 'pay-loan', name: 'Piano loan', debtId: 'loan', categoryId: 'debt', cadence: 'monthly', anchor: '2030-11-30', day: 31, cents: 8500, min: 8500, max: 8500, from: 'you' }),
    put('budget', { id: 'b-groceries', categoryId: 'groceries', cents: 40000, period: 'month', createdAt: 1 }),
    put('budget', { id: 'b-eating', categoryId: 'eating', cents: 13000, period: 'month', createdAt: 2 }),
    put('budget', { id: 'b-transport', categoryId: 'transport', cents: 16000, period: 'month', createdAt: 3 }),
    put('budget', { id: 'b-alcohol', categoryId: 'alcohol', cents: 2500, period: 'month', createdAt: 4 }),
    put('budget', { id: 'b-fun', categoryId: 'fun', cents: 4000, period: 'week', createdAt: 5 }),
    batch('b1', 'chq', START, '2030-10-31'),
    batch('b2', 'chq', '2030-11-01', '2030-11-18'),
    batch('c1', 'card', START, '2030-10-31'),
    batch('c2', 'card', '2030-11-01', '2030-11-18'),
  ];
}

/** Something to save for, a bit more than a quarter of the way. */
export const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', icon: 'pc', target: 120000, weekly: 2000, saved: 34000, createdAt: at(START), ...more });

/** The same thing as the app's own backup file. */
export const backupFile = async (records: Change[] = sample(), password = PASSWORD) => ({
  name: 'vault-backup-2030-11-19.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from(await sealBackup({ savedAt: at(TODAY), records }, password)),
});
