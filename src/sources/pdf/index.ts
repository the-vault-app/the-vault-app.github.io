import type { ParsedStatement, Source } from '../types';
import { PdfProblem, readPages } from './extract';
import { readCard, readLedger } from './readers';

export { PdfProblem, setPdfWorker } from './extract';

/** Reads Scotia and BMO statements, in French or English, without leaving the phone. */
export async function readPdf(bytes: Uint8Array): Promise<ParsedStatement[]> {
  const pages = await readPages(bytes);
  const found = [...readLedger(pages), ...readCard(pages)];
  if (!found.length) throw new PdfProblem('unknown');
  return found;
}

export const pdfSource: Source<Uint8Array> = { id: 'pdf', read: readPdf };
