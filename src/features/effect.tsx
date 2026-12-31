import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import type { ISODate } from '../core/dates';
import type { Cents } from '../core/money';
import type { Lasts } from '../core/pace';
import type { Summary } from '../core/summary';
import { cx, Tile } from '../ui/bits';
import { lastsText } from './home';

/** Months in the middle of a sentence: "May 2031", "mai 2031". */
export function useMonth() {
  const { lang, date } = useLang();
  return (day: ISODate, style: 'monthYear' | 'shortMonth' = 'monthYear') => (lang === 'fr' ? date(day, style).toLowerCase() : date(day, style));
}

/** Without cents when there are none. */
export function useShort() {
  const { money, dollars } = useLang();
  return (cents: Cents) => (cents % 100 ? money(cents) : dollars(cents));
}

/** What the plan does to your week, and to how long your money lasts. */
export function Effect({ before, after }: { before: Summary; after: Summary }) {
  const { today } = useApp();
  const { t, dollars, near } = useLang();
  const { short, safe, allowance } = after.week;
  const lasts = (time: Lasts | null) => {
    const text = time && lastsText(time, today, t);
    return text && `${text.value} ${text.unit}`;
  };
  // A bigger number would look like good news, when it only means the pay no longer covers the bills.
  const fromSavings = after.payTooLow && !before.payTooLow;
  const empty = safe <= 0 && allowance <= 0;
  const text = short ? t.nudge.shortAny(near(short.date, today, 'on')) : empty ? t.planner.nothing : fromSavings ? t.planner.savings : null;
  const [lastsBefore, lastsAfter] = [lasts(before.lasts), lasts(after.lasts)];
  return (
    <Tile className="effect">
      <Change label={t.planner.week} before={fromSavings ? null : dollars(before.week.safe)} after={dollars(safe)} tone={short || empty ? 'alert' : fromSavings ? 'warn' : undefined} />
      {lastsAfter && <Change label={t.planner.lasts} before={lastsBefore} after={lastsAfter} />}
      {text && <p className={cx('small', short || empty ? 'alert' : 'warn')}>{text}</p>}
    </Tile>
  );
}

/** One thing, before and after. */
export function Change({ label, before, after, tone }: { label: string; before: string | null; after: string; tone?: 'alert' | 'warn' | undefined }) {
  const { t } = useLang();
  const moved = before !== null && before !== after;
  return (
    <p className="between">
      <span className="mute">{label}</span>
      <span className="num">
        {moved && <span className="sr">{t.planner.becomes(before, after)}</span>}
        {moved && (
          <span className="mute" aria-hidden>
            {before} →{' '}
          </span>
        )}
        <b className={tone} aria-hidden={moved || undefined}>
          {after}
        </b>
      </span>
    </p>
  );
}
