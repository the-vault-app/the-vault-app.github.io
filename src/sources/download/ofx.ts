import { type ISODate, minDate, toISO } from '../../core/dates';
import { type Cents, parseAmount } from '../../core/money';
import { fold } from '../../core/text';
import type { BankId } from '../../data/model';
import type { Download, ParsedLine } from '../types';

/** The part between a tag and its end. The older kind only closes tags that hold other tags. */
const part = (text: string, tag: string): string | undefined => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(text)?.[1];
const parts = (text: string, tag: string): string[] => [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi'))].map((match) => match[1]!);

const LETTERS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** One value, up to the next tag or the end of its line. */
function value(text: string, tag: string): string {
  const found = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(text)?.[1] ?? '';
  return found
    .replace(/&(#\d+|[a-z]+);/gi, (whole, name: string) => (name.startsWith('#') ? String.fromCharCode(Number(name.slice(1))) : (LETTERS[name.toLowerCase()] ?? whole)))
    .replace(/\s+/g, ' ')
    .trim();
}

function dayOf(text: string, tag: string): ISODate | null {
  const found = /^(\d{4})(\d{2})(\d{2})/.exec(value(text, tag));
  return found && toISO(Number(found[1]), Number(found[2]), Number(found[3]));
}
const amountOf = (text: string, tag: string): Cents | null => parseAmount(value(text, tag).replace(/^\+/, ''));

const OUT = new Set(['DEBIT', 'ATM', 'POS', 'CHECK', 'PAYMENT', 'CASH', 'DIRECTDEBIT', 'REPEATPMT', 'FEE', 'SRVCHG']);
const IN = new Set(['CREDIT', 'DEP', 'DIRECTDEP']);
/** The kinds that say what a line without a shop is. */
const SAID: Record<string, string> = { ATM: 'ATM', FEE: 'Service charge', SRVCHG: 'Service charge', INT: 'Interest', CHECK: 'Cheque' };

function bankOf(header: string, account: string): BankId | undefined {
  if (/scotia/.test(header)) return 'scotia';
  if (/\bbmo\b|bank of montreal|banque de montreal/.test(header)) return 'bmo';
  // A Canadian branch number holds the bank's own: 0, the bank on three digits, then the branch.
  const bank = /^0(\d{3})\d{5}$/.exec(value(account, 'BANKID'))?.[1];
  return bank === '002' ? 'scotia' : bank === '001' ? 'bmo' : undefined;
}

export const isOfx = (text: string): boolean => /<OFX>/i.test(text.slice(0, 4000));

/** Reads the file banks make for money programs. It names the account and gives every line a sign. */
export function readOfx(text: string, today: ISODate): Download[] {
  const header = fold(part(text, 'SIGNONMSGSRSV1') ?? '');
  return [...parts(text, 'STMTRS'), ...parts(text, 'CCSTMTRS')].flatMap((account): Download[] => {
    const card = part(account, 'CCACCTFROM');
    const owner = card ?? part(account, 'BANKACCTFROM') ?? '';
    const digits = value(owner, 'ACCTID').replace(/\D/g, '');
    const kinds: string[] = [];
    const lines = parts(account, 'STMTTRN').flatMap((row): ParsedLine[] => {
      const date = dayOf(row, 'DTPOSTED');
      const cents = amountOf(row, 'TRNAMT');
      if (!date || !cents) return [];
      const kind = value(row, 'TRNTYPE').toUpperCase();
      kinds.push(kind);
      const [name, memo] = [value(row, 'NAME') || value(row, 'PAYEE'), value(row, 'MEMO')];
      return [{ date, type: SAID[kind] ?? '', text: memo && !name.includes(memo) ? `${name} ${memo}`.trim() : name, cents }];
    });

    // Out is below zero in this kind of file. Some cards do it the other way around, and then the kind of each line tells.
    // "Payment" on a card is money it got, or a bill it paid. It only counts when nothing else tells.
    const paid = (i: number) => card !== undefined && kinds[i] === 'PAYMENT';
    const said = lines.map(({ cents }, i) => (paid(i) ? 0 : OUT.has(kinds[i]!) ? -Math.sign(cents) : IN.has(kinds[i]!) ? Math.sign(cents) : 0));
    const against = said.filter((way) => way < 0).length;
    const unclear = !said.some(Boolean) && lines.some(({ cents }, i) => paid(i) && cents < 0);
    const turned = against > 0 && !said.some((way) => way > 0);
    if (turned) for (const line of lines) line.cents = -line.cents;

    const days = lines.map(({ date }) => date).sort();
    const asOf = dayOf(part(account, 'LEDGERBAL') ?? '', 'DTASOF');
    const printed = amountOf(part(account, 'LEDGERBAL') ?? '', 'BALAMT');
    const to = minDate(dayOf(account, 'DTEND') ?? days.at(-1) ?? asOf ?? today, today);
    // Owing on a card should be below zero. Above it, some banks mean the same and others that you paid too much.
    const closing = printed === null || !asOf || asOf > today || (card !== undefined && printed > 0) ? null : printed;
    return [
      {
        ...(bankOf(header, owner) && { bank: bankOf(header, owner)! }),
        type: card !== undefined ? 'card' : /sav/i.test(value(owner, 'ACCTTYPE')) ? 'savings' : 'chequing',
        ...(digits && { last4: digits.slice(-4) }),
        from: minDate(dayOf(account, 'DTSTART') ?? days[0] ?? to, days[0] ?? to),
        to: days.at(-1) && days.at(-1)! > to ? days.at(-1)! : to,
        opening: null,
        closing,
        ...(closing !== null && { asOf: asOf! }),
        lines,
        signed: turned || (!against && !unclear),
        layout: `ofx ${header.includes('scotia') ? 'scotia' : ''}`.trim(),
      },
    ];
  });
}
