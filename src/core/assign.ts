/** To leave a row alone only when there's no other way: more than any real cost. */
export const LAST_RESORT = 1e6;
const NEVER = 1e12;

/**
 * Pairs rows with columns as cheaply as possible, all of them weighed together.
 * `costs[row][column]` is Infinity when the two can't go together, `leave[row]` is what it costs to leave a row alone.
 * Gives the column of each row, or null. (The Hungarian method.)
 */
export function assign(costs: readonly (readonly number[])[], leave: readonly number[]): (number | null)[] {
  const rows = costs.length;
  if (!rows) return [];
  const real = costs[0]!.length;
  // Every row has a column of its own to be alone in.
  const columns = real + rows;
  const cost = (row: number, column: number): number =>
    column < real ? Math.min(costs[row]![column]!, NEVER) : column - real === row ? leave[row]! : NEVER;

  // Counted from 1. Column 0 holds the row that is looking for a place.
  const ofRow = new Array<number>(rows + 1).fill(0);
  const ofColumn = new Array<number>(columns + 1).fill(0);
  const holder = new Array<number>(columns + 1).fill(0);
  for (let row = 1; row <= rows; row++) {
    const cheapest = new Array<number>(columns + 1).fill(Infinity);
    const from = new Array<number>(columns + 1).fill(0);
    const seen = new Array<boolean>(columns + 1).fill(false);
    holder[0] = row;
    let at = 0;
    do {
      seen[at] = true;
      const current = holder[at]!;
      let step = Infinity;
      let next = 0;
      for (let column = 1; column <= columns; column++) {
        if (seen[column]) continue;
        const reduced = cost(current - 1, column - 1) - ofRow[current]! - ofColumn[column]!;
        if (reduced < cheapest[column]!) {
          cheapest[column] = reduced;
          from[column] = at;
        }
        if (cheapest[column]! < step) {
          step = cheapest[column]!;
          next = column;
        }
      }
      for (let column = 0; column <= columns; column++) {
        if (seen[column]) {
          ofRow[holder[column]!]! += step;
          ofColumn[column]! -= step;
        } else cheapest[column]! -= step;
      }
      at = next;
    } while (holder[at]);
    // Everybody on the way moves over one place.
    while (at) {
      holder[at] = holder[from[at]!]!;
      at = from[at]!;
    }
  }

  const found = new Array<number | null>(rows).fill(null);
  for (let column = 1; column <= real; column++) if (holder[column]) found[holder[column]! - 1] = column - 1;
  return found;
}
