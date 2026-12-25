import { ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { repeatName } from '../app/names';
import { sum } from '../core/money';
import { Button, cx, Tile } from '../ui/bits';
import { Sheet } from '../ui/Sheet';

function Step({ label, value, strong, children }: { label: ReactNode; value: string; strong?: boolean; children?: ReactNode }) {
  return (
    <div className={cx('step', strong && 'strong')}>
      <span>{label}</span>
      <b className="num">{value}</b>
      {children}
    </div>
  );
}

/** Every step from what you have to the weekly number. */
export function WhySheet({ onClose }: { onClose: () => void }) {
  const { data, summary, open } = useApp();
  const { t, money, dollars, date } = useLang();
  const [showBills, setShowBills] = useState(false);
  const { money: has, week, until, payTooLow } = summary;
  const { limit } = week;
  const off = (cents: number) => money(-cents, { sign: 'always' });
  const bills = summary.bills.filter(({ status, due }) => (status === 'due' || status === 'late') && due <= limit.date);
  const each = Math.max(0, Math.floor((week.base + limit.pay - limit.bills - limit.goals) / limit.weeks));
  const carried = sum(summary.accounts.map(({ card }) => card?.carried ?? 0));
  const day = date(limit.date);

  return (
    <Sheet title={t.why.title} onClose={onClose}>
      <Tile className="steps">
        <Step label={t.why.inAccounts} value={money(has.accounts)} />
        {has.newOnCards > 0 && <Step label={t.why.newOnCards} value={off(has.newOnCards)} />}
        {has.goals > 0 && <Step label={t.goals.aside} value={off(has.goals)} />}
        {has.cushion > 0 && <Step label={t.why.cushion} value={off(has.cushion)} />}
        {week.base !== has.available && <Step label={t.why.addBack} value={money(week.base - has.available, { sign: 'always' })} />}
        <Step strong label={t.why.base} value={money(week.base)} />
      </Tile>
      <Tile className="steps">
        {limit.pay > 0 && <Step label={t.why.pay(day)} value={money(limit.pay, { sign: 'always' })} />}
        {bills.length ? (
          <button type="button" className="step" aria-expanded={showBills} onClick={() => setShowBills(!showBills)}>
            <span>
              {t.why.bills(day)} <ChevronDown className={cx('turn', showBills && 'up')} size={16} aria-hidden />
            </span>
            <b className="num">{off(limit.bills)}</b>
          </button>
        ) : (
          <p className="step mute">{t.why.noBills}</p>
        )}
        {showBills && (
          <ul className="nested small">
            {bills.map(({ repeat, due, cents }) => (
              <li key={`${repeat.id}${due}`} className="between mute">
                <span>{t.home.billOn(repeatName(repeat, data, t), date(due))}</span>
                <span className="num">{money(cents)}</span>
              </li>
            ))}
          </ul>
        )}
        {limit.goals > 0 && <Step label={t.why.goals(day)} value={off(limit.goals)} />}
        <Step strong={!week.capped} label={t.why.split(limit.weeks)} value={money(week.capped ? each : week.allowance)} />
        {week.capped && <Step strong label={t.why.capped} value={money(week.allowance)} />}
        <Step label={t.why.spent} value={off(week.spent)} />
        <div className="step strong total">
          <span>{week.over > 0 ? t.why.over : t.why.safe}</span>
          <b className={cx('num', week.over > 0 ? 'alert' : 'gold')}>{money(week.over > 0 ? week.over : week.safe)}</b>
        </div>
      </Tile>
      <div className="notes">
        <p>{payTooLow ? t.why.tooLow : week.capped ? t.why.payCovers : limit.date < until ? t.why.tight(day) : t.why.untilTarget(date(until))}</p>
        {week.next !== null && <p>{t.why.next(dollars(week.next))}</p>}
        <p>{t.why.adapts}</p>
        {carried > 0 && <p>{t.why.oldDebt(dollars(carried))}</p>}
      </div>
      <Button kind="glass" onClick={() => open({ sheet: 'plan' })}>
        {t.why.change}
      </Button>
    </Sheet>
  );
}

/** How far the money goes at your real pace. */
export function LastsSheet({ onClose }: { onClose: () => void }) {
  const { summary } = useApp();
  const { t, money, dollars, date } = useLang();
  const { pace, lasts, lastsWithTfsa, settings, week } = summary;
  const end = (found: NonNullable<typeof lasts>) => (found.steady ? t.lasts.never : date(found.until, 'year'));
  return (
    <Sheet title={t.lasts.title} onClose={onClose}>
      {pace && lasts ? (
        <>
          <Tile className="steps">
            <Step label={t.lasts.available} value={money(summary.money.available)} />
            <Step label={t.lasts.pace} value={t.lasts.aWeek(dollars(pace.weekly))} />
            <p className="step mute small">{t.lasts.plusBills}</p>
            <Step strong label={lasts.steady ? t.home.lasts : t.lasts.end} value={end(lasts)} />
            {lastsWithTfsa && !lasts.steady && <Step label={t.lasts.withTfsa} value={end(lastsWithTfsa)} />}
          </Tile>
          <div className="notes">
            <p>{t.lasts.learned(pace.days)}</p>
            {settings.mode === 'savings' && week.allowance > 0 && <p>{t.lasts.goal(dollars(week.allowance))}</p>}
          </div>
        </>
      ) : (
        <p className="mute">{t.lasts.none}</p>
      )}
    </Sheet>
  );
}
