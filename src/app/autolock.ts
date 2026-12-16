/** Long enough to find a PDF or look up a balance in a bank app. */
const HOLD = 5 * 60_000;

interface Deps {
  lock: () => void;
  /** Minutes away before it locks. 0 is right away. */
  minutes: () => number;
}

/** Locks when the app has been in the background for a while. */
export function createAutoLock({ lock, minutes }: Deps) {
  let holds = 0;
  let leftAt = 0;
  let limit = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return {
    left() {
      if (leftAt) return;
      leftAt = Date.now();
      limit = minutes() * 60_000;
      if (holds) limit = Math.max(limit, HOLD);
      if (limit) timer = setTimeout(lock, limit);
      else lock();
    },
    back() {
      clearTimeout(timer);
      // Phones pause timers in the background, so the clock has the last word. Also when it only opened once you were gone.
      if (leftAt && Date.now() - leftAt >= limit) lock();
      leftAt = 0;
    },
    /** Leaving for a moment is part of what you're doing. Call the result when that's over. */
    hold() {
      holds += 1;
      let held = true;
      return () => {
        if (held) holds -= 1;
        held = false;
      };
    },
  };
}
