import type { ISODate } from '../core/dates';
import type { Cents } from '../core/money';
import type { BankId } from '../data/model';

/** One line as the bank printed it. */
export interface ParsedLine {
  date: ISODate;
  posted?: ISODate;
  /** What kind of operation it was, when the bank says so ("Achat point de vente"). */
  type: string;
  /** The merchant line, word for word. */
  text: string;
  /** Out is negative, also for cards: a purchase adds debt. */
  cents: Cents;
}

export interface ParsedStatement {
  /** Taken from the bank's website any day, instead of a monthly statement. */
  download?: true;
  /** Downloads: what the file looks like, and whether its amounts had to be turned around. Remembered for the next one. */
  layout?: string;
  flipped?: true;
  bank: BankId;
  type: 'chequing' | 'savings' | 'card';
  last4?: string;
  from: ISODate;
  to: ISODate;
  /** Balances as the account sees them: card debt is negative. Null when a download doesn't print one. */
  opening: Cents | null;
  closing: Cents | null;
  /** The day of the closing balance, when it isn't `to`. */
  asOf?: ISODate;
  lines: ParsedLine[];
  /** Zero when opening + lines = closing. Null when the statement doesn't print both totals. */
  offBy: Cents | null;
  minPayment?: Cents;
  dueDate?: ISODate;
  apr?: number;
  creditLimit?: Cents;
}

/** A file from the bank's website, taken any day. It can leave out whose account it is, and which way the money went. */
export interface Download extends Pick<ParsedStatement, 'last4' | 'from' | 'to' | 'opening' | 'closing' | 'asOf' | 'lines'> {
  bank?: BankId;
  type?: ParsedStatement['type'];
  /** False when nothing in the file says whether an amount went out or came in. The lines then have it as printed. */
  signed: boolean;
  /** Looks the same every time, so what you said about one file goes for the next. */
  layout: string;
}

/**
 * Where transactions come from. Statements and downloads are two sources; a bank sync could be another.
 * A source only reads. Everything it returns goes through the same review before being saved.
 */
export interface Source<Input, Found = ParsedStatement> {
  readonly id: string;
  read(input: Input): Promise<Found[]>;
}
