// Draws made-up bank statements with the same layout as the real ones. Every name, place and number is invented.
import { degrees, PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';

export type Row = { date: [day: number, month: number]; posted?: [number, number]; type?: string; text?: string; more?: string; cents: number };

const MONTHS = {
  frLong: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  frShort: ['jan', 'fév', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'],
  enLong: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  enShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

const group = (whole: string, by: string) => whole.replace(/\B(?=(\d{3})+$)/g, by);
export const fr = (cents: number) => {
  const [whole, part] = (Math.abs(cents) / 100).toFixed(2).split('.') as [string, string];
  return `${group(whole, ' ')},${part}`;
};
export const en = (cents: number) => {
  const [whole, part] = (Math.abs(cents) / 100).toFixed(2).split('.') as [string, string];
  return `${group(whole, ',')}.${part}`;
};

class Sheet {
  constructor(
    readonly page: PDFPage,
    readonly font: PDFFont,
  ) {}
  text(x: number, y: number, text: string, size = 9) {
    this.page.drawText(text, { x, y, size, font: this.font, color: rgb(0, 0, 0) });
  }
  right(x2: number, y: number, text: string, size = 9) {
    this.text(x2 - this.font.widthOfTextAtSize(text, size), y, text, size);
  }
  /** One drawing call per word, like the Visa statements. */
  words(x: number, y: number, text: string, size = 7.5) {
    for (const word of text.split(' ')) {
      this.text(x, y, word, size);
      x += this.font.widthOfTextAtSize(`${word} `, size);
    }
  }
  wordsRight(x2: number, y: number, text: string, size = 7.5) {
    this.words(x2 - this.font.widthOfTextAtSize(text, size), y, text, size);
  }
  sideways(x: number, y: number, text: string) {
    this.page.drawText(text, { x, y, size: 6, font: this.font, rotate: degrees(90) });
  }
}

class Book {
  private constructor(
    readonly doc: PDFDocument,
    readonly font: PDFFont,
  ) {}
  static async start() {
    const doc = await PDFDocument.create();
    return new Book(doc, await doc.embedFont(StandardFonts.Helvetica));
  }
  sheet() {
    return new Sheet(this.doc.addPage([612, 792]), this.font);
  }
  async bytes() {
    return new Uint8Array(await this.doc.save());
  }
}

export interface Ledger {
  lang: 'fr' | 'en';
  year: number;
  from: [number, number, number?];
  to: [number, number, number];
  number: string;
  opening: number;
  rows: Row[];
  /** Printed closing balance, when it should not match the rows. */
  printedClosing?: number;
  /** The bank's name is only in its logo, a picture. */
  unnamed?: boolean;
  /** Balances below zero are printed without their minus sign. */
  unsigned?: boolean;
  /** What the bank calls this kind of account. */
  plan?: string;
}

const total = (rows: Row[]) => rows.reduce((sum, row) => sum + row.cents, 0);

export async function scotiaChequing({ lang, from, to, number, opening, rows, printedClosing, unnamed, unsigned, plan = 'forfait Étoile' }: Ledger): Promise<Uint8Array> {
  const isFr = lang === 'fr';
  const amount = isFr ? fr : en;
  const closing = printedClosing ?? opening + total(rows);
  const long = ([d, m, y]: [number, number, number?]) =>
    isFr ? `${d} ${MONTHS.frLong[m - 1]}${y ? ` ${y}` : ''}` : `${MONTHS.enLong[m - 1]} ${d}${y ? `, ${y}` : ''}`;
  const withYear = (date: [number, number, number?]): [number, number, number] => [date[0], date[1], date[2] ?? to[2]];
  const short = ([d, m]: [number, number]) => (isFr ? `${d} ${MONTHS.frShort[m - 1]}` : `${MONTHS.enShort[m - 1]} ${d}`);
  const book = await Book.start();

  const cover = book.sheet();
  cover.text(0, 789, '----', 10);
  cover.sideways(25.9, 76.8, 'ABCDE00000_0000000_001');
  cover.text(73, 644.2, 'ALEX EXEMPLE', 10);
  cover.text(73, 634.1, '1 RUE INVENTÉE', 10);
  cover.text(454.8, 633.6, isFr ? 'Numéro de compte :' : 'Your account number:');
  cover.text(454.8, 624, number, 10);
  if (!unnamed) cover.text(454.8, 567.1, isFr ? 'www.banquescotia.com' : 'www.scotiabank.com', 10);
  cover.text(454.8, 222, isFr ? 'Offre du mois : 250,00 $' : 'Offer of the month: $250.00', 10);

  // An ad: it says nothing about this account.
  cover.text(454.8, 208, isFr ? 'Ouvrez un compte d’épargne !' : 'Open a savings account!', 8);

  let sheet = book.sheet();
  let y = 520;
  if (isFr) sheet.text(73, 660, `Sommaire de votre ${plan}`, 12);
  sheet.text(73, 640, isFr ? "Voici l'état de votre compte" : "Here's what happened in your account", 12);
  const summary: [string, number][] = isFr
    ? [
        [`Solde d'ouverture au ${long(withYear(from))}`, opening],
        ['Moins total des retraits', -total(rows.filter((r) => r.cents < 0))],
        ['Plus total des dépôts', total(rows.filter((r) => r.cents > 0))],
        [`Solde de clôture au ${long(to)}`, closing],
      ]
    : [
        [`Opening Balance on ${long(withYear(from))}`, opening],
        ['Minus total withdrawals', -total(rows.filter((r) => r.cents < 0))],
        ['Plus total deposits', total(rows.filter((r) => r.cents > 0))],
        [`Closing Balance on ${long(to)}`, closing],
      ];
  summary.forEach(([label, cents], i) => {
    sheet.text(73, 600 - i * 14, label);
    sheet.right(436, 600 - i * 14, isFr ? `${fr(cents)} $` : `$${en(cents)}`);
  });

  const head = (suite: boolean) => {
    sheet.text(72, y, isFr ? `Activités de votre compte ${suite ? '(suite)' : 'dans la période du relevé'}` : `Here's what happened in your account ${suite ? '(continued)' : 'this statement period'}`, 12);
    y -= 20;
    if (isFr) {
      sheet.text(73, y, 'Date', 8);
      sheet.text(112.8, y, 'Opérations', 8);
      sheet.right(305.9, y, 'Retraits (en $)', 8);
      sheet.right(370.9, y, 'Dépôts (en $)', 8);
      sheet.right(436, y, 'Solde (en $)', 8);
    } else {
      sheet.right(305.9, y + 9, 'Amounts', 8);
      sheet.right(370.9, y + 9, 'Amounts', 8);
      sheet.text(73, y, 'Date', 8);
      sheet.text(112.8, y, 'Transactions', 8);
      sheet.right(305.9, y, 'withdrawn ($)', 8);
      sheet.right(370.9, y, 'deposited ($)', 8);
      sheet.right(436, y, 'Balance ($)', 8);
    }
    y -= 18;
  };
  head(false);

  const line = (date: string, text: string, balance: number, cents = 0, more = '', suffix = '') => {
    if (y < 100) {
      sheet.text(426, 42, '/...');
      sheet.sideways(25.9, y + 20, '09 - 99 - -');
      sheet = book.sheet();
      sheet.text(169.9, 676.1, 'ALEX EXEMPLE');
      sheet.text(169.9, 647.5, `${long(from)} ${isFr ? 'au' : 'to'} ${long(to)}`);
      sheet.text(385.9, 647.5, number, 7);
      y = 627.1;
      head(true);
    }
    sheet.text(73, y, date);
    sheet.text(112.8, y, text);
    if (cents < 0) sheet.right(305.9, y, amount(cents));
    if (cents > 0) sheet.right(370.9, y, amount(cents));
    sheet.right(436, y, (balance < 0 && !unsigned ? '-' : '') + amount(balance) + suffix);
    if (more) sheet.text(112.8, y - 9, more);
    y -= more ? 26.4 : 17.5;
  };

  let balance = opening;
  line(short([from[0], from[1]]), isFr ? "Solde d'ouverture" : 'Opening Balance', balance);
  for (const row of rows) {
    balance += row.cents;
    line(short(row.date), row.type ?? '', balance, row.cents, row.text ?? '');
  }
  line(short([to[0], to[1]]), isFr ? 'Solde de clôture' : 'Closing Balance', closing, 0, '', isFr ? ' $' : '');
  return book.bytes();
}

export interface Card {
  lang: 'fr' | 'en';
  from: [number, number, number];
  to: [number, number, number];
  last4: string;
  opening: number;
  rows: Row[];
  due: [number, number, number];
  minimum: number;
  limit: number;
  rate: string;
  unnamed?: boolean;
}

/** Card amounts here follow the statement: purchases above zero, payments below. */
export async function scotiaVisa({ lang, from, to, last4, opening, rows, due, minimum, limit, rate, unnamed }: Card): Promise<Uint8Array> {
  const isFr = lang === 'fr';
  const money = (cents: number) => (isFr ? `${cents < 0 ? '- ' : ''}${fr(cents)} $` : `$${en(cents)}${cents < 0 ? '-' : ''}`);
  const day = ([d, m, y]: [number, number, number]) => (isFr ? `${d} ${MONTHS.frShort[m - 1]} ${y}` : `${MONTHS.enShort[m - 1]} ${d}, ${y}`);
  const short = ([d, m]: [number, number]) => (isFr ? `${d} ${MONTHS.frShort[m - 1]}` : `${MONTHS.enShort[m - 1]} ${d}`);
  const closing = opening + total(rows);
  const book = await Book.start();
  let sheet = book.sheet();
  const L = isFr
    ? { period: 'Période du relevé', account: 'N° de compte', due: 'Échéance du paiement', min: ['Montant minimum', 'exigible'], fresh: 'Nouveau solde', old: 'Solde précédent au', limit: 'Limite de crédit', buys: 'Achats', head: ['N°', 'RÉF.', 'DATE', 'OPÉR.', 'DATE', 'REP.', 'DONNÉES', 'MONTANT ($)'], sub: 'TOTAL PARTIEL', next: 'Suite à la page 2', cur: 'Paiement minimum actuel' }
    : { period: 'Statement period', account: 'Account number', due: 'Payment due date', min: ['Minimum', 'payment'], fresh: 'New balance', old: 'Previous balance,', limit: 'Credit limit', buys: 'Purchases', head: ['REF.', '#', 'TRANS.', 'DATE', 'POST', 'DATE', 'DETAILS', 'AMOUNT ($)'], sub: 'SUB-TOTAL', next: 'Continued on page 2', cur: 'Current minimum payment' };
  const side = () => {
    if (!unnamed) sheet.words(72, 693, isFr ? 'Banque Scotia' : 'Scotiabank', 9);
    sheet.words(379, 772.1, L.period, 9);
    sheet.wordsRight(585.6, 772.6, `${day(from)} - ${day(to)}`, 8);
    sheet.words(379, 751.9, L.account, 9);
    sheet.wordsRight(585.6, 752.4, `4999 XXXX XXXX ${last4}`, 8);
  };
  side();
  sheet.words(379, 577, L.due, 9);
  sheet.wordsRight(580, 577, day(due), 9);
  sheet.words(379, 564.2, L.min[0]!, 9);
  sheet.words(379, 551.5, L.min[1]!, 9);
  sheet.wordsRight(579, 549.8, money(minimum), 9);
  sheet.words(379, 533, L.fresh, 9);
  sheet.wordsRight(579, 533.3, `= ${money(closing)}`, 9);
  sheet.words(379, 478.8, L.cur, 8);
  sheet.wordsRight(579, 478.8, money(minimum), 8);
  const eve = new Date(Date.UTC(from[2], from[1] - 1, from[0] - 1));
  const eveText = isFr
    ? `${eve.getUTCDate()} ${MONTHS.frShort[eve.getUTCMonth()]} ${String(eve.getUTCFullYear()).slice(2)}`
    : `${MONTHS.enShort[eve.getUTCMonth()]} ${eve.getUTCDate()}/${String(eve.getUTCFullYear()).slice(2)}`;
  sheet.words(379, 459.6, `${L.old} ${eveText}`, 8);
  sheet.wordsRight(579, 459.6, money(opening), 8);
  sheet.words(379, 393.8, L.limit, 8);
  sheet.wordsRight(579, 393.8, money(limit), 8);
  sheet.words(379, 326.9, L.buys, 8);
  sheet.wordsRight(592, 327.1, `${rate} %`, 8);

  let y = 137;
  const head = () => {
    const [a, b, c, d, e, f, g, h] = L.head as [string, string, string, string, string, string, string, string];
    sheet.words(82.1, y, a, 7);
    sheet.words(82.1, y - 9, b, 7);
    sheet.words(104.2, y, c, 7);
    sheet.words(104.2, y - 9, d, 7);
    sheet.words(131.3, y, e, 7);
    sheet.words(131.3, y - 9, f, 7);
    sheet.words(159.8, y - 8.4, g, 7);
    sheet.wordsRight(364, y - 8.4, h, 7);
    y -= 23.2;
    sheet.words(71.8, y, `ALEX EXEMPLE - 4999 XXXX XXXX ${last4}`, 7);
    y -= 10.8;
  };
  head();
  rows.forEach((row, i) => {
    if (y < 75) {
      sheet.words(314.9, 51.1, L.next, 7);
      sheet = book.sheet();
      side();
      y = 631.4;
      head();
    }
    sheet.text(82.6, y, String(i + 1).padStart(3, '0'), 7);
    sheet.words(104.2, y, short(row.date), 7);
    sheet.words(132.2, y, short(row.posted ?? row.date), 7);
    sheet.words(160.8, y, row.text ?? '', 7);
    if (isFr) sheet.wordsRight(357.9, y, row.cents < 0 ? `- ${fr(row.cents)}` : fr(row.cents), 7);
    else sheet.wordsRight(357.9, y, row.cents < 0 ? `${en(row.cents)}-` : en(row.cents), 7);
    if (row.more) sheet.words(160.8, y - 7.9, row.more, 7);
    y -= row.more ? 17.1 : 8.6;
  });
  const debits = total(rows.filter((r) => r.cents > 0));
  sheet.words(82.1, y - 1, `${L.sub} - 4999 XXXX XXXX ${last4}`, 7);
  sheet.wordsRight(364, y - 0.6, money(debits), 7);
  return book.bytes();
}

export async function bmoChequing({ lang, to, from, number, opening, rows, unnamed, unsigned, plan }: Ledger): Promise<Uint8Array> {
  const isFr = lang === 'fr';
  const amount = isFr ? fr : en;
  const shown = (cents: number) => (cents < 0 && !unsigned ? '-' : '') + amount(cents);
  const book = await Book.start();
  const sheet = book.sheet();
  const [d, m, y0] = to;
  sheet.text(40, 750, isFr ? 'Votre relevé de services bancaires courants' : 'Your Everyday Banking statement', 14);
  sheet.text(40, 735, isFr ? `Pour la période terminée le ${d} ${MONTHS.frLong[m - 1]} ${y0}` : `For the period ending ${MONTHS.enLong[m - 1]} ${String(d).padStart(2, '0')}, ${y0}`);
  sheet.text(40, 700, 'ALEX EXEMPLE');
  if (!unnamed) sheet.text(380, 700, 'bmo.com');
  sheet.text(40, 640, `${plan ?? (isFr ? 'Compte de chèques principal' : 'Primary Chequing Account')} ${isFr ? 'no' : '#'} ${number}`, 11);
  let y = 600;
  if (isFr) {
    sheet.right(400, y + 10, 'Montants déduits', 8);
    sheet.right(480, y + 10, 'Montants ajoutés', 8);
    sheet.right(400, y, 'de votre compte ($)', 8);
    sheet.right(480, y, 'à votre compte ($)', 8);
    sheet.right(560, y, 'Solde ($)', 8);
  } else {
    sheet.right(400, y + 10, 'Amounts deducted', 8);
    sheet.right(480, y + 10, 'Amounts added', 8);
    sheet.right(400, y, 'from your account ($)', 8);
    sheet.right(480, y, 'to your account ($)', 8);
    sheet.right(560, y, 'Balance ($)', 8);
  }
  sheet.text(40, y, 'Date', 8);
  sheet.text(90, y, 'Description', 8);
  const short = ([dd, mm]: [number, number]) => (isFr ? `${String(dd).padStart(2, '0')} ${MONTHS.frShort[mm - 1]}` : `${MONTHS.enShort[mm - 1]} ${String(dd).padStart(2, '0')}`);
  let balance = opening;
  y -= 18;
  sheet.text(40, y, short([from[0], from[1]]));
  sheet.text(90, y, isFr ? "Solde d'ouverture" : 'Opening balance');
  sheet.right(560, y, shown(balance));
  for (const row of rows) {
    balance += row.cents;
    y -= 16;
    sheet.text(40, y, short(row.date));
    sheet.text(90, y, row.text ?? '');
    sheet.right(row.cents < 0 ? 400 : 480, y, amount(row.cents));
    sheet.right(560, y, shown(balance));
  }
  y -= 16;
  sheet.text(40, y, short([d, m]));
  sheet.text(90, y, isFr ? 'Totaux de clôture' : 'Closing totals');
  sheet.right(400, y, amount(total(rows.filter((r) => r.cents < 0))));
  sheet.right(480, y, amount(total(rows.filter((r) => r.cents > 0))));
  sheet.right(560, y, shown(balance));
  return book.bytes();
}

export async function bmoCard({ from, to, last4, opening, rows, due, minimum, limit, rate, unnamed }: Card): Promise<Uint8Array> {
  const book = await Book.start();
  const sheet = book.sheet();
  const dot = (m: number) => (m === 5 ? 'May' : `${MONTHS.enShort[m - 1]}.`);
  const day = ([d, m, y]: [number, number, number]) => `${dot(m)} ${d}, ${y}`;
  const owing = (cents: number) => `$${en(cents)}${cents < 0 ? ' CR' : ''}`;
  const closing = opening + total(rows);
  sheet.text(40, 750, unnamed ? 'CashBack Mastercard' : 'BMO CashBack Mastercard', 14);
  const facts: [string, string][] = [
    ['Card number', `XXXX XXXX XXXX ${last4}`],
    ['Statement date', day(to)],
    ['Statement period', `${day(from)} - ${day(to)}`],
    [`Previous total balance, ${day(from)}`, owing(opening)],
    ['Total balance', owing(closing)],
    ['Minimum payment due', `$${en(minimum)}`],
    ['Payment due date', day(due)],
    ['Credit limit', `$${en(limit)}`],
    ['Purchases', `${rate}%`],
  ];
  facts.forEach(([label, value], i) => {
    sheet.text(40, 700 - i * 14, label);
    sheet.right(560, 700 - i * 14, value);
  });
  let y = 520;
  sheet.text(40, y + 9, 'TRANS', 7);
  sheet.text(90, y + 9, 'POSTING', 7);
  sheet.text(40, y, 'DATE', 7);
  sheet.text(90, y, 'DATE', 7);
  sheet.text(140, y, 'DESCRIPTION', 7);
  sheet.right(560, y, 'AMOUNT ($)', 7);
  for (const row of rows) {
    y -= 14;
    const [pd, pm] = row.posted ?? row.date;
    sheet.text(40, y, `${dot(row.date[1])} ${row.date[0]}`);
    sheet.text(90, y, `${dot(pm)} ${pd}`);
    sheet.text(140, y, row.text ?? '');
    sheet.right(560, y, en(row.cents) + (row.cents < 0 ? ' CR' : ''));
  }
  sheet.text(140, y - 20, `Subtotal for ALEX EXEMPLE`);
  sheet.right(560, y - 20, `$${en(total(rows))}`);
  return book.bytes();
}

/** A letter from a bank: text, but no transactions. */
export async function letter(text: string): Promise<Uint8Array> {
  const book = await Book.start();
  book.sheet().text(73, 700, text);
  return book.bytes();
}

/** A scan: a page with no text at all. */
export async function scan(): Promise<Uint8Array> {
  const book = await Book.start();
  book.sheet();
  return book.bytes();
}
