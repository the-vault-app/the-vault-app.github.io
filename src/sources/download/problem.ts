export class DownloadProblem extends Error {
  /** days: they can be read two ways. empty: there is nothing in it. */
  constructor(readonly reason: 'unknown' | 'days' | 'empty') {
    super(reason);
  }
}
