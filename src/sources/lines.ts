import { diffDays, type ISODate } from '../core/dates';
import { fold } from '../core/text';
import type { Id, ImportBatch, Transaction } from '../data/model';
import type { ParsedLine } from './types';

export const bankKey = (line: ParsedLine): string => `${line.date}|${line.cents}|${fold(`${line.type} ${line.text}`)}`;
export const dayOf = (key: string): ISODate => key.slice(0, 10);

/** A file that has a line, and the words it has for it. */
export interface Origin {
  batch: ImportBatch;
  key: string;
}

/** Which files have each line. The one that brought it comes first. */
export function originsOf(txs: readonly Transaction[], batches: readonly ImportBatch[]): Map<Id, Origin[]> {
  const byId = new Map(batches.map((batch) => [batch.id, batch]));
  const origins = new Map<Id, Origin[]>();
  for (const { id, importId, bankKey: key } of txs) {
    const batch = importId && byId.get(importId);
    if (batch && key) origins.set(id, [{ batch, key }]);
  }
  for (const batch of [...batches].sort((a, b) => a.at - b.at)) for (const { id, key } of batch.also ?? []) origins.get(id)?.push({ batch, key });
  return origins;
}

/** A download and a statement can print another day for the same purchase, this far apart. */
export const DAYS_APART = 4;

/** How far a download's day is from the days on the statement. A card statement prints both days, and the website shows one of them. */
export function apart(day: ISODate, days: readonly ISODate[], postingKnown = true): number {
  const off = Math.min(...days.map((other) => Math.abs(diffDays(day, other))));
  if (off > DAYS_APART) return Infinity;
  if (!postingKnown) return off / 2;
  // The website doesn't show a later day than the statement.
  return off && days.every((other) => day > other) ? off + DAYS_APART : off;
}
