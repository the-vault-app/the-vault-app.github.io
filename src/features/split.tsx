import { ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { goalName, repeatName } from '../app/names';
import { addDays, weekEndOf } from '../core/dates';
import { type Nudge, nudges } from '../core/nudges';
import { putAway, skipWeek } from '../data/goals';
import { Button, cx, Tile } from '../ui/bits';
import { Sheet, useClose } from '../ui/Sheet';
import { useShort } from './effect';
import { SplitBar } from './goals';

export type GoalsNudge = Extract<Nudge, { id: 'goals' }>;

/** This week's question about your goals: yes, no, and whether the balance you typed already felt it. */
export function useGoalAnswer(asked: GoalsNudge | undefined) {
  const { act, now } = useApp();
  const { t } = useLang();
  const short = useShort();
  const [asking, setAsking] = useState(false);
  const yes = (inBalance: boolean) => act((data) => putAway(data, now(), { inBalance }), t.goals.didPut(short(asked?.cents ?? 0)));
  return {
    asking,
    /** For money you moved yourself. */
    away: !!asked?.goals.some(({ inside }) => !inside),
    /** Null when there's one more thing to ask first. */
    put: (): Promise<boolean> | null => {
      if (!asked?.unsure) return yes(false);
      setAsking(true);
      return null;
    },
    yes,
    skip: () => act((data) => skipWeek(data, now()), t.nudge.goalSkipped),
  };
}

/** Where a pay goes, or a week without one. It adds up to the cent. */
export function SplitSheet({ onClose }: { onClose: () => void }) {
  const { data, summary, today } = useApp();
  const { t, money, date, near } = useLang();
  const [showBills, setShowBills] = useState(false);
  const { split, settings, goals, until } = summary;
  const withPay = settings.mode === 'pay';
  const asked = nudges(data, summary, Date.now()).find((nudge): nudge is GoalsNudge => nudge.id === 'goals');
  // The last pay, unless it was long ago.
  const last = withPay && summary.txs.find((tx) => tx.kind === 'income' && tx.incomeType === 'pay' && tx.date >= addDays(today, -6));
  const next = summary.paydays.find((pay) => pay.date > today)?.date ?? addDays(weekEndOf(today, settings.weekStartsOn), 1);
  const due = summary.bills.filter((bill) => (bill.status === 'due' || bill.status === 'late') && bill.due < next);
  const named = goals.filter(({ week, put }) => week + put > 0).map(({ goal }) => goalName(goal, t));
  const weeks = Math.floor(split.weeks);
  return (
    <Sheet title={withPay ? t.split.pay : t.split.week} onClose={onClose} footer={asked && <Answer asked={asked} />}>
      <div className="split-head">
        <p className="big num">{money(split.total)}</p>
        <p className="mute">{withPay ? (last ? t.split.cameIn(near(last.date, today, 'on')) : t.cadence[settings.pay!.cadence]) : t.split.until(date(until))}</p>
        <SplitBar split={split} />
      </div>
      <Tile className="steps">
        <button type="button" className="step" aria-expanded={showBills} onClick={() => setShowBills(!showBills)}>
          <Part name="bills" sub={t.split.spread}>
            {t.goals.bills} <ChevronDown className={cx('turn', showBills && 'up')} size={16} aria-hidden />
          </Part>
          <b className="num">{money(split.bills)}</b>
        </button>
        {showBills && (
          <ul className="nested small">
            <li className="mute">{due.length ? t.split.dueFirst(due.length, date(next)) : t.split.noneDue(date(next))}</li>
            {due.map(({ repeat, due: day, cents }) => (
              <li key={`${repeat.id}${day}`} className="between mute">
                <span>{t.home.billOn(repeatName(repeat, data, t), date(day))}</span>
                <span className="num">{money(cents)}</span>
              </li>
            ))}
          </ul>
        )}
        {split.goals > 0 && (
          <div className="step">
            <Part name="goals" sub={named.join(', ')}>
              {t.goals.goals}
            </Part>
            <b className="num">{money(split.goals)}</b>
          </div>
        )}
        <div className="step strong">
          <Part name="you" sub={weeks > 1 && t.split.weeks(weeks)}>
            {t.split.yours}
          </Part>
          <b className="num gold">{money(split.you)}</b>
        </div>
        {split.stays > 0 && (
          <div className="step">
            <Part name="stays" sub={t.split.staysText}>
              {t.split.stays}
            </Part>
            <b className="num">{money(split.stays)}</b>
          </div>
        )}
      </Tile>
      <div className="notes">
        <p>{split.short ? t.split.short : t.split.order}</p>
        {asked?.goals.some(({ inside }) => inside) && <p>{t.split.bank}</p>}
      </div>
    </Sheet>
  );
}

function Part({ name, sub, children }: { name: 'bills' | 'goals' | 'you' | 'stays'; sub: ReactNode; children: ReactNode }) {
  return (
    <span className={`part k-${name}`}>
      <span>
        {children}
        {sub && <small>{sub}</small>}
      </span>
    </span>
  );
}

function Answer({ asked }: { asked: GoalsNudge }) {
  const { t } = useLang();
  const short = useShort();
  const close = useClose();
  const { asking, away, put, yes, skip } = useGoalAnswer(asked);
  const done = (saved: boolean) => saved && close();
  if (asking) return <InBalance onPick={(inBalance) => void yes(inBalance).then(done)} />;
  const cents = short(asked.cents);
  return (
    <>
      <Button onClick={() => void put()?.then(done)}>{away ? t.split.moved(cents) : t.split.put(cents)}</Button>
      <Button kind="plain" onClick={() => void skip().then(done)}>
        {t.nudge.goalNo}
      </Button>
    </>
  );
}

/** You typed your balance and moved money in the same days: which came first? */
export function InBalance({ into = false, disabled = false, onPick }: { into?: boolean; disabled?: boolean; onPick: (inBalance: boolean) => void }) {
  const { t } = useLang();
  return (
    <>
      <p className="center">{into ? t.nudge.paydayIn : t.bills.inBalance}</p>
      <div className="choice bare">
        <Button kind="glass" disabled={disabled} onClick={() => onPick(false)}>
          {into ? t.nudge.paydayInNo : t.bills.inBalanceNo}
        </Button>
        <Button disabled={disabled} onClick={() => onPick(true)}>
          {into ? t.nudge.paydayInYes : t.bills.inBalanceYes}
        </Button>
      </div>
    </>
  );
}
