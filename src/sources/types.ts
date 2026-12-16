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
  bank: BankId;
  type: 'chequing' | 'savings' | 'card';
  last4?: string;
  from: ISODate;
  to: ISODate;
  /** Balances as the account sees them: card debt is negative. */
  opening: Cents;
  closing: Cents;
  lines: ParsedLine[];
  /** Zero when opening + lines = closing. Null when the statement doesn't print both totals. */
  offBy: Cents | null;
  minPayment?: Cents;
  dueDate?: ISODate;
  apr?: number;
  creditLimit?: Cents;
}

/**
 * Where transactions come from. PDF files are one source; a bank sync could be another.
 * A source only reads. Everything it returns goes through the same review before being saved.
 */
export interface Source<Input> {
  readonly id: string;
  read(input: Input): Promise<ParsedStatement[]>;
}
