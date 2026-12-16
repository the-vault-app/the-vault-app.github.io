import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** A piece of text and where it sits on the page. `y` counts up from the bottom. */
export interface Piece {
  text: string;
  x: number;
  /** Right edge. */
  end: number;
  y: number;
}

export type Page = Piece[];

/** Pieces printed at the same height, left to right. */
export interface Line {
  y: number;
  pieces: Piece[];
}

export class PdfProblem extends Error {
  constructor(readonly reason: 'not-a-pdf' | 'password' | 'scanned' | 'unknown') {
    super(reason);
  }
}

export const setPdfWorker = (url: string): void => {
  GlobalWorkerOptions.workerSrc = url;
};

const MAX_PAGES = 60;

/** Reads the text of every page. Sideways text (mail codes in the margin) is left out. */
export async function readPages(bytes: Uint8Array): Promise<Page[]> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0, disableFontFace: true });
  let doc;
  try {
    doc = await task.promise;
  } catch (error) {
    throw new PdfProblem((error as Error).name === 'PasswordException' ? 'password' : 'not-a-pdf');
  }
  try {
    const pages: Page[] = [];
    for (let number = 1; number <= Math.min(doc.numPages, MAX_PAGES); number++) {
      const page = await doc.getPage(number);
      const { items } = await page.getTextContent();
      const pieces: Piece[] = [];
      for (const item of items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [, b, c, , x, y] = item.transform as [number, number, number, number, number, number];
        if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) continue;
        pieces.push({ text: item.str.trim(), x, end: x + item.width, y });
      }
      pages.push(pieces);
      page.cleanup();
    }
    if (pages.every((page) => !page.length)) throw new PdfProblem('scanned');
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Groups pieces into lines, top to bottom. Heights less than `gap` apart belong together. */
export function toLines(pieces: readonly Piece[], gap = 1.5): Line[] {
  const lines: Line[] = [];
  let last = Infinity;
  for (const piece of [...pieces].sort((a, b) => b.y - a.y)) {
    if (last - piece.y > gap) lines.push({ y: piece.y, pieces: [] });
    lines[lines.length - 1]!.pieces.push(piece);
    last = piece.y;
  }
  for (const line of lines) line.pieces.sort((a, b) => a.x - b.x);
  return lines;
}

/** Joins words that are a normal space apart, so a column reads as one piece. */
export function phrases({ pieces }: Line, space = 6): Piece[] {
  const joined: Piece[] = [];
  for (const piece of pieces) {
    const before = joined[joined.length - 1];
    if (before && piece.x - before.end <= space) {
      before.text += ` ${piece.text}`;
      before.end = Math.max(before.end, piece.end);
    } else joined.push({ ...piece });
  }
  return joined;
}

export const textOf = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.text).join(' ').replace(/\s+/g, ' ').trim();
