import { describe, expect, test } from 'vitest';
import { DownloadProblem, readDownload } from '../../src/sources/download';

/** Files as a bank's website could give them. Every name, number and amount is made up. */

const TODAY = '2030-11-22';
const bytes = (text: string) => new TextEncoder().encode(text);
const read = (text: string) => readDownload(bytes(text), TODAY);
const one = (text: string) => {
  const found = read(text);
  expect(found).toHaveLength(1);
  return found[0]!;
};
const short = (text: string) => one(text).lines.map(({ date, cents, text: words }) => `${date} ${cents} ${words}`);
const reason = (text: string | Uint8Array) => {
  try {
    readDownload(typeof text === 'string' ? bytes(text) : text, TODAY);
  } catch (error) {
    return error instanceof DownloadProblem ? error.reason : String(error);
  }
  return null;
};

const sgml = (inside: string) => `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nENCODING:USASCII\r\n\r\n<OFX><SIGNONMSGSRSV1><SONRS><LANGUAGE>ENG<FI><ORG>Scotiabank<FID>1</FI></SONRS></SIGNONMSGSRSV1>${inside}</OFX>`;
/** Days in these files come with a time. */
const [MIDNIGHT, NOON] = ['000000', '120000[-5:EST]'];
const BANK = `<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>000200001<ACCTID>10001 0002233<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20301108${MIDNIGHT}<DTEND>20301122${MIDNIGHT}
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20301119${NOON}<TRNAMT>-24.10<FITID>a1<NAME>RESTO BIDULE<MEMO>MAGOG &amp; CIE</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20301115<TRNAMT>+1,250.00<FITID>a2<NAME>PAIE BIDULE INC</STMTTRN>
<STMTTRN><TRNTYPE>ATM<DTPOSTED>20301112<TRNAMT>-60.00<FITID>a3<NAME>SCOTIA 0001</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>842.15<DTASOF>20301122</LEDGERBAL><AVAILBAL><BALAMT>800.00<DTASOF>20301122</AVAILBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1>`;
const card = (rows: string, balance = '-310.40') => `<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CCACCTFROM><ACCTID>XXXXXXXXXXXX1234</CCACCTFROM>
<BANKTRANLIST><DTSTART>20301101<DTEND>20301122${rows}</BANKTRANLIST><LEDGERBAL><BALAMT>${balance}<DTASOF>20301122</LEDGERBAL></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>`;
const row = (type: string, day: string, amount: string, name: string) => `<STMTTRN><TRNTYPE>${type}<DTPOSTED>${day}<TRNAMT>${amount}<NAME>${name}</STMTTRN>`;

describe('a file for money programs (OFX, QFX)', () => {
  test('says everything: account, days, lines and balance', () => {
    const file = one(sgml(BANK));
    expect(file).toMatchObject({ bank: 'scotia', type: 'chequing', last4: '2233', from: '2030-11-08', to: '2030-11-22', opening: null, closing: 84215, asOf: '2030-11-22', signed: true });
    expect(file.lines).toEqual([
      { date: '2030-11-19', type: '', text: 'RESTO BIDULE MAGOG & CIE', cents: -2410 },
      { date: '2030-11-15', type: '', text: 'PAIE BIDULE INC', cents: 125000 },
      { date: '2030-11-12', type: 'ATM', text: 'SCOTIA 0001', cents: -6000 },
    ]);
  });

  test('the newer kind with closing tags reads the same', () => {
    const closed = sgml(BANK).replace(/^OFXHEADER[\s\S]*?<OFX>/, '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX>').replace(/<(ORG|FID|BANKID|ACCTID|ACCTTYPE|DTSTART|DTEND|TRNTYPE|DTPOSTED|TRNAMT|FITID|NAME|MEMO|BALAMT|DTASOF|LANGUAGE|TRNUID|CURDEF)>([^<\r\n]*)/g, '<$1>$2</$1>');
    expect(one(closed)).toEqual(one(sgml(BANK)));
  });

  test('a file can hold more than one account', () => {
    expect(read(sgml(BANK + card(row('DEBIT', '20301119', '-81.40', 'EPICERIE ZED')))).map(({ type, last4 }) => [type, last4])).toEqual([['chequing', '2233'], ['card', '1234']]);
  });

  test('a card that prints purchases above zero is turned around, when the file says they are purchases', () => {
    const rows = row('DEBIT', '20301119', '81.40', 'EPICERIE ZED') + row('CREDIT', '20301120', '-50.00', 'PAYMENT');
    expect(one(sgml(card(rows))).lines.map(({ cents }) => cents)).toEqual([-8140, 5000]);
    expect(one(sgml(card(rows)))).toMatchObject({ signed: true });
  });

  test('a payment to a card comes in, also when it is alone in the file', () => {
    expect(one(sgml(card(row('PAYMENT', '20301105', '300.00', 'PAYMENT THANK YOU'))))).toMatchObject({ signed: true, lines: [{ cents: 30000 }] });
    const both = row('DEBIT', '20301119', '-81.40', 'EPICERIE ZED') + row('PAYMENT', '20301120', '300.00', 'PAYMENT THANK YOU');
    expect(one(sgml(card(both)))).toMatchObject({ signed: true, lines: [{ cents: -8140 }, { cents: 30000 }] });
    const upside = row('DEBIT', '20301119', '81.40', 'EPICERIE ZED') + row('PAYMENT', '20301120', '-300.00', 'PAYMENT THANK YOU');
    expect(one(sgml(card(upside)))).toMatchObject({ signed: true, lines: [{ cents: -8140 }, { cents: 30000 }] });
    // Below zero and alone, it could be a file that turns everything around, or a bill the card paid.
    expect(one(sgml(card(row('PAYMENT', '20301105', '-300.00', 'PAYMENT THANK YOU'))))).toMatchObject({ signed: false });
    // From a bank account, a payment goes out.
    const paid = BANK.replace(/<BANKTRANLIST>[\s\S]*<\/BANKTRANLIST>/, `<BANKTRANLIST>${row('PAYMENT', '20301105', '-300.00', 'HYDRO ZED')}</BANKTRANLIST>`);
    expect(one(sgml(paid))).toMatchObject({ signed: true, lines: [{ cents: -30000 }] });
  });

  test('when its own words disagree with each other, it isn\'t sure which way the money went', () => {
    expect(one(sgml(card(row('DEBIT', '20301119', '81.40', 'A') + row('DEBIT', '20301120', '-12.00', 'B'))))).toMatchObject({ signed: false });
  });

  test('what a card owes is below zero. Above zero could mean both, so it isn\'t used', () => {
    const rows = row('DEBIT', '20301119', '-81.40', 'EPICERIE ZED');
    expect(one(sgml(card(rows)))).toMatchObject({ closing: -31040 });
    expect(one(sgml(card(rows, '310.40'))).closing).toBeNull();
  });

  test('without any line it still tells the balance and how far it goes', () => {
    expect(one(sgml(card('')))).toMatchObject({ lines: [], closing: -31040, to: '2030-11-22' });
  });

  test('a period that goes on after today stops today', () => {
    expect(one(sgml(BANK.replace('<DTEND>20301122', '<DTEND>20301231'))).to).toBe(TODAY);
  });
});

describe('a table (CSV)', () => {
  test('columns are found by their name, in either language and any order', () => {
    const english = 'Description,Date,Withdrawals,Deposits,Balance\r\nRESTO BIDULE,2030-11-19,24.10,,842.15\r\nPAIE BIDULE INC,2030-11-15,,"1,250.00",866.25\r\n';
    const french = 'Date;Description;Retraits;Dépôts;Solde\n2030-11-19;RESTO BIDULE;24,10;;842,15\n2030-11-15;PAIE BIDULE INC;;1 250,00;866,25\n';
    for (const text of [english, french, `\uFEFF${english}`]) {
      expect(one(text)).toMatchObject({ from: '2030-11-15', to: '2030-11-19', opening: -38375, closing: 84215, signed: true });
      expect(short(text)).toEqual(['2030-11-19 -2410 RESTO BIDULE', '2030-11-15 125000 PAIE BIDULE INC']);
    }
  });

  test('accents from an older kind of file are read right', () => {
    const latin = Uint8Array.from([...'Date;Description;D\u00e9bit;Cr\u00e9dit\n2030-11-19;\u00c9picerie Zed;24,10;\n'].map((letter) => letter.charCodeAt(0)));
    expect(readDownload(latin, TODAY)[0]!.lines).toEqual([{ date: '2030-11-19', type: '', text: 'Épicerie Zed', cents: -2410 }]);
  });

  test('a word such as "Debit" next to each amount says which way it went', () => {
    const text = 'First Bank Card,Transaction Type,Date Posted,Transaction Amount,Description\n\n\'0000\',DEBIT,20301119,24.10,RESTO BIDULE\n\'0000\',CREDIT,20301115,1250.00,PAIE BIDULE\n';
    expect(one(text).signed).toBe(true);
    expect(short(text)).toEqual(['2030-11-19 -2410 RESTO BIDULE', '2030-11-15 125000 PAIE BIDULE']);
    expect(short(text.replace(',24.10,', ',-24.10,'))).toEqual(['2030-11-19 -2410 RESTO BIDULE', '2030-11-15 125000 PAIE BIDULE']);
  });

  describe('when only some lines have such a word', () => {
    const table = (...rows: string[]) => ['Date,Type,Description,Amount', ...rows].join('\n');
    const [bought, paid, fee] = ['2030-11-18,Debit,Livres Zed,24.10', '2030-11-19,Credit,Payroll,1000.00', '2030-11-20,Fee,Service charge,5.00'];

    test('a fee went out like the rest', () => {
      const file = one(table(bought, paid, fee));
      expect(file.lines.map(({ cents }) => cents)).toEqual([-2410, 100000, -500]);
      expect(file.signed).toBe(true);
    });

    test('the amounts themselves can say it for the others', () => {
      const other = '2030-11-20,Autre,Boutique Zed,-13.70';
      expect(one(table(bought.replace('24.10', '-24.10'), paid, other))).toMatchObject({ signed: true, lines: [{ cents: -2410 }, { cents: 100000 }, { cents: -1370 }] });
      const upside = [bought, paid.replace('1000', '-1000'), other.replace('-13', '13')];
      expect(one(table(...upside))).toMatchObject({ signed: true, lines: [{ cents: -2410 }, { cents: 100000 }, { cents: -1370 }] });
    });

    test('a line nothing says it for is never guessed', () => {
      expect(reason(table(bought, paid, '2030-11-20,Autre,Boutique Zed,13.70'))).toBe('unknown');
    });
  });

  test('one column of amounts and nothing else doesn\'t say which way the money went', () => {
    const file = one('Date,Description,Amount\n2030-11-19,RESTO BIDULE,24.10\n2030-11-15,PAIEMENT,-50.00\n');
    expect(file.signed).toBe(false);
    expect(file.lines.map(({ cents }) => cents)).toEqual([2410, -5000]);
  });

  test('works without any column names', () => {
    const file = one('11/19/2030,-24.10,-,"POS Purchase","RESTO BIDULE MAGOG"\n11/15/2030,1250.00,-,"Payroll dep.","PAIE BIDULE"\n');
    expect(file.lines.map(({ date, cents }) => [date, cents])).toEqual([['2030-11-19', -2410], ['2030-11-15', 125000]]);
    expect(file.lines[0]!.text).toContain('RESTO BIDULE');
  });

  test('lines above the table are skipped', () => {
    expect(short('Following data is valid as of 20301122\nAccount 0001\n\nDate,Description,Debit,Credit\n2030-11-19,RESTO BIDULE,24.10,\n')).toEqual(['2030-11-19 -2410 RESTO BIDULE']);
  });

  test('a card that shows both days keeps both', () => {
    const file = one('Item #,Card #,Transaction Date,Posting Date,Transaction Amount,Description\n1,\'0000\',20301117,20301119,24.10,RESTO BIDULE\n');
    expect(file.lines).toEqual([{ date: '2030-11-17', posted: '2030-11-19', type: '', text: 'RESTO BIDULE', cents: 2410 }]);
  });

  test('what isn\'t final yet waits for the next file', () => {
    expect(short('Date,Description,Status,Debit,Credit\n2030-11-20,STATION ZED,Pending,100.00,\n2030-11-19,RESTO BIDULE,Posted,24.10,\n')).toEqual(['2030-11-19 -2410 RESTO BIDULE']);
  });

  test('a balance that doesn\'t follow from the lines isn\'t used', () => {
    expect(one('Date,Description,Debit,Credit,Balance\n2030-11-19,A,24.10,,900.00\n2030-11-15,B,10.00,,900.00\n')).toMatchObject({ opening: null, closing: null });
  });

  test('a balance that follows both ways is read in the order of the days', () => {
    const table = (...rows: string[]) => one(['Date,Description,Debit,Credit,Balance', ...rows].join('\n'));
    const [bought, paid] = ['2030-11-13,Purchase,400.00,,600.00', '2030-11-12,Deposit,,400.00,1000.00'];
    expect(table(bought, paid)).toMatchObject({ opening: 60000, closing: 60000 });
    // Oldest first, the same two lines end higher.
    expect(table(paid.replace('1000', '600').replace('-12', '-11'), bought.replace('600', '200'))).toMatchObject({ opening: 20000, closing: 20000 });
    // On one day the order says nothing.
    expect(table(bought, paid.replace('-12', '-13'))).toMatchObject({ opening: null, closing: null });
  });

  test('a card\'s balance counts what you owe, whichever way it is written', () => {
    const owed = 'Date,Description,Debit,Credit,Balance\n2030-11-15,A,10.00,,110.00\n2030-11-19,B,24.10,,134.10\n';
    expect(one(owed)).toMatchObject({ opening: -10000, closing: -13410 });
  });

  describe('days', () => {
    const days = (...cells: string[]) => one(`Date,Description,Debit,Credit\n${cells.map((cell) => `"${cell}",A,1.00,\n`).join('')}`).lines.map(({ date }) => date);
    test.each([
      [['2030-11-19', '2030-11-05'], ['2030-11-19', '2030-11-05']],
      [['2030/11/19 00:00:00'], ['2030-11-19']],
      [['20301119'], ['2030-11-19']],
      [['19/11/2030', '05/11/2030'], ['2030-11-19', '2030-11-05']],
      [['11/19/2030', '11/05/2030'], ['2030-11-19', '2030-11-05']],
      [['11/19/30'], ['2030-11-19']],
      [['19 nov. 2030', '5 nov. 2030'], ['2030-11-19', '2030-11-05']],
      [['Nov 19, 2030'], ['2030-11-19']],
    ])('%j', (cells, expected) => expect(days(...cells)).toEqual(expected));

    test('that can be read two ways are taken the way that isn\'t in the future', () => {
      expect(days('12/11/2030', '10/11/2030')).toEqual(['2030-11-12', '2030-11-10']);
    });

    test('that could still be both are never guessed', () => {
      expect(reason('Date,Description,Debit,Credit\n03/04/2030,A,1.00,\n04/05/2030,B,1.00,\n')).toBe('days');
    });
  });

  test('quotes, commas and line breaks inside a cell stay in it', () => {
    expect(short('Date,Description,Debit,Credit\n2030-11-19,"RESTO ""BIDULE"", MAGOG\nQC",24.10,\n')).toEqual(['2030-11-19 -2410 RESTO "BIDULE", MAGOG QC']);
  });

  test('the same kind of file looks the same every week, another kind doesn\'t', () => {
    const layout = (head: string, row: string) => one(`${head}\n${row}\n`).layout;
    const a = layout('Date,Description,Amount', '2030-11-19,A,1.00');
    expect(layout('Date,Description,Amount', '2030-11-12,B,-7.00')).toBe(a);
    expect(layout('Date,Description,Debit,Credit', '2030-11-12,B,7.00,')).not.toBe(a);
  });
});

describe('the table Scotia\'s website gives', () => {
  /** The bank's own words: 20 letters for the shop, then the first five of the town. */
  const shop = (how: 'Opos' | 'Xpos', name: string, town: string) => `${how} ${name.padEnd(20).slice(0, 20)}${town.slice(0, 5)} `;
  const table = (head: string, rows: string[][]) => `\uFEFF${head}\r\n${rows.map((cells) => cells.map((cell) => `"${cell}"`).join(',')).join('\r\n')}\r\n`;
  const ACCOUNT = table('Filtre,Date,Description,Sous-description,Type d’opération,Montant,Solde', [
    ['Période de relevé en cours', '2030-11-20', 'achat pdv', shop('Opos', 'Librairie du Vieux Moulin', 'Magog'), 'Débit', '-24.10', '815.90'],
    ['', '2030-11-19', 'correction', shop('Opos', 'Resto Bidule', 'Magog'), 'Crédit', '13.70', '840.00'],
    ['', '2030-11-18', 'dt trnsfr cl', 'Bm-Pai. Carte Crd/Ldc ', 'Débit', '-60.00', '826.30'],
    ['', '2030-11-15', 'paiement  carte de cr.', ' ', 'Débit', '-35.00', '886.30'],
    ['', '2030-11-14', 'achat pdv', 'Xpos Garage Zed # 12 ', 'Débit', '-78.70', '921.30'],
  ]);
  const CARD = table('Filtre,Date,Description,Sous-description,État,Type d’opération,Montant,Numéro de carte associée', [
    ['Période de relevé actuelle et précédente', '2030-11-19', 'boutique bidule          ', 'Magog Qc (Samsung Pay)', 'Inscrites', 'Débit', '24.10', '************0077'],
    ['', '2030-11-17', 'paiement du - *****00*000', '8', 'Inscrites', 'Crédit', '-60.00', '************0077'],
    ['', '2030-11-16', 'station zed', 'Magog Qc', 'En attente', 'Débit', '50.00', '************0077'],
  ]);
  const named = (text: string, name: string) => readDownload(bytes(text), TODAY, name)[0]!;

  test('an account: the operation, then the shop without its town, and every balance', () => {
    expect(one(ACCOUNT)).toMatchObject({ bank: 'scotia', type: 'chequing', signed: true, opening: 100000, closing: 81590 });
    expect(one(ACCOUNT).lines).toEqual([
      { date: '2030-11-20', type: 'achat pdv', text: 'Opos Librairie du Vieux M', cents: -2410 },
      { date: '2030-11-19', type: 'correction', text: 'Opos Resto Bidule', cents: 1370 },
      { date: '2030-11-18', type: 'dt trnsfr cl', text: 'Bm-Pai. Carte Crd/Ldc', cents: -6000 },
      { date: '2030-11-15', type: 'paiement carte de cr.', text: '', cents: -3500 },
      { date: '2030-11-14', type: 'achat pdv', text: 'Xpos Garage Zed # 12', cents: -7870 },
    ]);
  });

  test('a card: what you owe is below zero, and its number is on every line', () => {
    expect(one(CARD)).toMatchObject({ bank: 'scotia', type: 'card', last4: '0077', signed: true, opening: null, closing: null });
    expect(one(CARD).lines).toEqual([
      { date: '2030-11-19', type: '', text: 'boutique bidule Magog Qc', cents: -2410 },
      { date: '2030-11-17', type: '', text: 'paiement du - *****00*000', cents: 6000 },
    ]);
    // Two people with a card on the same account: neither number is the account's.
    expect(one(CARD.replace('0077"\r\n', '0088"\r\n')).last4).toBeUndefined();
  });

  test('the name of the file says which account, and the day you took it', () => {
    expect(named(ACCOUNT, 'forfait_Zed_0066_112130.csv')).toMatchObject({ type: 'chequing', last4: '0066', from: '2030-11-14', to: '2030-11-21' });
    // The bank leaves letters with an accent out of the name.
    for (const name of ['compte_dpargne_Zed_0055_112130 (1).csv', 'Zed_Savings_0055_112130.csv']) expect(named(ACCOUNT, name)).toMatchObject({ type: 'savings', last4: '0055' });
    expect(named(CARD, 'carte_Zed_0077_112230.csv')).toMatchObject({ type: 'card', last4: '0077', to: '2030-11-22' });
    // A day that can't be, or a name you gave it.
    expect(named(ACCOUNT, 'forfait_Zed_0066_112530.csv').to).toBe('2030-11-20');
    expect(named(ACCOUNT, 'forfait_Zed_0066_111930.csv').to).toBe('2030-11-20');
    expect(named(ACCOUNT, 'november 2030.csv')).toMatchObject({ to: '2030-11-20', type: 'chequing' });
    expect(named(ACCOUNT, 'november 2030.csv').last4).toBeUndefined();
  });

  test('a name says nothing about another bank\'s table', () => {
    expect(named('Date,Description,Debit,Credit\n2030-11-19,RESTO BIDULE,24.10,\n', 'zed_0066_112130.csv')).toMatchObject({ to: '2030-11-19' });
    expect(named('Date,Description,Debit,Credit\n2030-11-19,RESTO BIDULE,24.10,\n', 'zed_0066_112130.csv').last4).toBeUndefined();
  });

  test('looks the same in English', () => {
    const english = ACCOUNT.replace(/Filtre.*Solde/, 'Filter,Date,Description,Sub-description,Type of Transaction,Amount,Balance').replaceAll('Débit', 'Debit').replaceAll('Crédit', 'Credit');
    expect(one(english)).toMatchObject({ ...one(ACCOUNT), layout: expect.any(String) });
  });
});

test('anything else is refused, not guessed', () => {
  expect(reason('')).toBe('unknown');
  expect(reason('Hello, this is a letter.\nWith a comma, or two.\n')).toBe('unknown');
  expect(reason('<!doctype html><html><body>Please sign in, 2030-11-19, 24.10</body></html>')).toBe('unknown');
  expect(reason(Uint8Array.from({ length: 400 }, (_, i) => (i * 37) % 256))).toBe('unknown');
  expect(reason('Date,Description,Debit,Credit\n')).toBe('empty');
});
