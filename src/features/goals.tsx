import { ChevronRight, Goal as Target } from 'lucide-react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, goalName } from '../app/names';
import { go } from '../app/router';
import type { GoalView } from '../core/goals';
import { type Cents, sum } from '../core/money';
import type { Split } from '../core/summary';
import type { Id } from '../data/model';
import { Button, CountUp, cx, Disc, Empty, Meter, Section, Tile } from '../ui/bits';
import { goalIcon } from '../ui/icons';
import { useMonth, useShort } from './effect';

/** What it gets in a normal week: the amount you chose, or what its date asks for. */
export const paceOf = ({ goal, put, wants, left, bought }: GoalView): Cents => (bought || left === 0 ? 0 : goal.by ? put + wants : (goal.weekly ?? 0));

/** The name of the account a goal is kept in. */
export function usePlace() {
  const { data } = useApp();
  const { t } = useLang();
  return (id: Id | undefined): string => {
    const account = id && data.account.get(id);
    return account ? accountName(account, t) : t.goals.mine;
  };
}

/** The other half of the Budgets tab. */
export function Goals() {
  const { summary, open } = useApp();
  const { t, dollars } = useLang();
  const { goals } = summary;
  if (!goals.length) {
    return (
      <>
        <Empty icon={Target} title={t.goals.empty} text={t.goals.emptyText}>
          <Button onClick={() => open({ sheet: 'goal' })}>{t.goals.add}</Button>
        </Empty>
        <WhereItGoes />
      </>
    );
  }
  const list = [...goals].sort((a, b) => Number(a.bought) - Number(b.bought));
  return (
    <>
      <Tile className="stat">
        <p className="mute small">{t.goals.aside}</p>
        <p className="mid wide">
          <CountUp value={sum(goals.map(({ holds }) => holds))} format={dollars} />
        </p>
        <p className="mute small">{goals.every(({ inside }) => inside) ? t.goals.asideText : t.goals.asideAway}</p>
      </Tile>
      <Tile className="rows">
        {list.map((view) => (
          <GoalRow key={view.goal.id} view={view} />
        ))}
      </Tile>
      <Button kind="glass" onClick={() => open({ sheet: 'goal' })}>
        {t.goals.add}
      </Button>
      <WhereItGoes />
    </>
  );
}

function GoalRow({ view }: { view: GoalView }) {
  const { today, open } = useApp();
  const { t, dollars, near } = useLang();
  const month = useMonth();
  const short = useShort();
  const { goal, holds, left, bought, overdue, ready } = view;
  const name = goalName(goal, t);
  const pace = paceOf(view);
  const state = bought
    ? t.goals.boughtOn(near(goal.bought!, today, 'on'))
    : overdue
      ? t.goals.passed
      : left === 0
        ? t.goals.full
        : pace
          ? [t.goals.weekly(short(pace)), left !== null && (ready ? t.goals.readyRow(month(ready, 'shortMonth')) : t.goals.waits)].filter(Boolean).join(' · ')
          : t.goals.whenever;
  return (
    <button type="button" className="goal" onClick={() => open({ sheet: 'goal', id: goal.id })}>
      <Disc icon={goalIcon(goal)} tone={bought ? 'quiet' : 'gold'} />
      <span className="between">
        <b>{name}</b>
        <span className="mute small num">{goal.target && !bought ? t.budgets.of(dollars(holds), dollars(goal.target)) : dollars(bought ? view.used : holds)}</span>
      </span>
      {goal.target && !bought ? <Meter good used={holds} limit={goal.target} label={name} /> : null}
      <span className={cx('small', overdue ? 'warn' : 'mute')}>{state}</span>
    </button>
  );
}

/** What your goals hold, right on Home. */
export function GoalsTile() {
  const { summary } = useApp();
  const { t, dollars } = useLang();
  const top = summary.goals.filter(({ bought }) => !bought).slice(0, 3);
  if (!top.length) return null;
  return (
    <button type="button" className="tile budgets" style={{ '--i': 3 }} onClick={() => go('budgets', 'goals')}>
      <span className="between mute small">
        {t.goals.goals}
        <ChevronRight size={17} aria-hidden />
      </span>
      {top.map(({ goal, holds }) => {
        const name = goalName(goal, t);
        return (
          <span key={goal.id} className="budget">
            <span className="between">
              <span>{name}</span>
              <span className="small mute num">{goal.target ? t.budgets.of(dollars(holds), dollars(goal.target)) : dollars(holds)}</span>
            </span>
            {goal.target ? <Meter good used={holds} limit={goal.target} label={name} /> : null}
          </span>
        );
      })}
    </button>
  );
}

/** Bills, goals and you, side by side. The amounts are always written next to it. */
export function SplitBar({ split: { bills, goals, you, stays } }: { split: Split }) {
  const parts = [['bills', bills], ['goals', goals], ['you', you], ['stays', stays]] as const;
  return (
    <span className="split" aria-hidden>
      {parts.map(([name, cents]) => cents > 0 && <i key={name} className={`c-${name}`} style={{ flexGrow: cents }} />)}
    </span>
  );
}

function WhereItGoes() {
  const { summary, open } = useApp();
  const { t, dollars } = useLang();
  const { split, settings } = summary;
  if (split.total <= 0 || !summary.accounts.some(({ account }) => account.spendable)) return null;
  const parts = [['bills', t.goals.bills, split.bills], ['goals', t.goals.goals, split.goals], ['you', t.goals.you, split.you]] as const;
  return (
    <Section title={settings.mode === 'pay' ? t.goals.wherePay : t.goals.where}>
      <button type="button" className="tile where" onClick={() => open({ sheet: 'split' })}>
        <SplitBar split={split} />
        <span className="keys-line small">
          {parts.map(([name, label, cents]) => (
            <span key={name} className={`part k-${name}`}>
              {label} <b className="num">{dollars(cents)}</b>
            </span>
          ))}
        </span>
      </button>
    </Section>
  );
}
