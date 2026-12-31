import { ArrowDownLeft, CalendarClock, CreditCard, FileUp, Hourglass, Landmark, type LucideIcon, PiggyBank, Repeat2, ShieldCheck, TriangleAlert, Wallet } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useApp } from '../app/context';
import { pickBankFiles } from '../app/files';
import { useLang } from '../app/lang';
import { accountName, goalName, repeatName, txName } from '../app/names';
import { go } from '../app/router';
import { addDays, type ISODate } from '../core/dates';
import { sum } from '../core/money';
import { type Habit, isHabit, type Nudge, nudges } from '../core/nudges';
import { alwaysFor, gotPaid, snooze, stopRepeat } from '../data/actions';
import { coverFromGoal, linkMove, movedBack } from '../data/goals';
import type { IncomeType } from '../data/model';
import { Button, Chip } from '../ui/bits';
import { goalIcon } from '../ui/icons';
import { NudgeCard } from '../ui/NudgeCard';
import { useShort } from './effect';
import { usePlace } from './goals';
import { HabitCard } from './habits';
import { useGoalAnswer } from './split';

/** At most this many at once, so Home stays calm. */
const SHOWN = 2;

/** What the app needs from you. Your habits have their own answers. */
type Need = Exclude<Nudge, Habit>;

/** Days until it may come back. */
const LATER: Record<Exclude<Need['id'], 'minimum' | 'goals' | 'fetch'>, number> = { short: 1, payday: 1, check: 1, found: 14, 'goal-back': 3, 'goal-date': 7, 'card-bill': 3, repeats: 3, sort: 3, import: 7, backup: 7, stretch: 7, 'start-pay': 7, 'stop-pay': 7, gone: 14 };

/** The bank's minimum is said once, only for that date. Its file is asked for once a week, from the first day on. */
const untilOf = (nudge: Exclude<Need, { id: 'goals' }>, today: ISODate, week: { end: ISODate }): ISODate =>
  nudge.id === 'minimum' ? addDays(nudge.due, 1) : nudge.id === 'fetch' ? addDays(week.end, 1) : addDays(today, LATER[nudge.id]);

/** These are about the number itself, so they sit right under it. The others wait below. */
const PRESSING: readonly Nudge['id'][] = ['short', 'payday', 'fetch', 'check', 'goals', 'found', 'goal-back', 'alert', 'wish'];

export function Nudges({ pressing = false }: { pressing?: boolean }) {
  const { data, summary } = useApp();
  return nudges(data, summary, Date.now())
    .slice(0, SHOWN)
    .filter(({ id }) => PRESSING.includes(id) === pressing)
    .map((nudge) => (isHabit(nudge) ? <HabitCard key={nudge.id} habit={nudge} i={pressing ? 1 : 3} /> : <NudgeTile key={nudge.id} nudge={nudge} i={pressing ? 1 : 3} />));
}

interface Look {
  icon: LucideIcon;
  tone?: 'gold' | 'amber' | 'red';
  title: string;
  text?: string | undefined;
  buttons: ReactNode;
  /** What "Later" says, or null when there's no putting it off. */
  later?: string | null;
  /** Instead of coming back in a few days. */
  onLater?: () => void;
}

function NudgeTile({ nudge, i }: { nudge: Need; i: number }) {
  const { act, today, summary } = useApp();
  const { t } = useLang();
  const { icon, tone, title, text, buttons, later = t.nudge.later, onLater } = useLook(nudge);
  const putOff = () => {
    if (nudge.id === 'goals') return;
    // A bank line you said no to stays a no, for that line only.
    const id = nudge.id === 'found' ? `goal:${nudge.tx.id}` : nudge.id;
    void act((data) => snooze(data, id, untilOf(nudge, today, summary.week), today));
  };
  return (
    <NudgeCard i={i} icon={icon} tone={tone} title={title} text={text}>
      {buttons}
      {later && (
        <Button kind="plain" small onClick={onLater ?? putOff}>
          {later}
        </Button>
      )}
    </NudgeCard>
  );
}

function useLook(nudge: Need): Look {
  const { data, summary, today, open, act, now } = useApp();
  const { t, lang, money, dollars, date, near } = useLang();
  const short = useShort();
  const place = usePlace();
  const [asking, setAsking] = useState(false);
  const answer = useGoalAnswer(nudge.id === 'goals' ? nudge : undefined);
  const button = (label: string, onClick: () => void) => (
    <Button small onClick={onClick}>
      {label}
    </Button>
  );
  /** Is it in the balance you typed? */
  const inOrOut = (into: boolean, onPick: (inBalance: boolean) => void) => (
    <>
      {button(into ? t.nudge.paydayInYes : t.bills.inBalanceYes, () => onPick(true))}
      <Button kind="glass" small onClick={() => onPick(false)}>
        {into ? t.nudge.paydayInNo : t.bills.inBalanceNo}
      </Button>
    </>
  );
  const on = (day: string) => near(day, today, 'on');
  const after = (day: string) => near(day, today, 'after');

  switch (nudge.id) {
    case 'short':
      return {
        icon: TriangleAlert,
        tone: 'red',
        title: nudge.bill ? t.nudge.shortBill(repeatName(nudge.bill.repeat, data, t), on(nudge.date)) : t.nudge.shortAny(on(nudge.date)),
        text: t.nudge.shortText(dollars(nudge.cents + 99)),
        buttons: nudge.cover ? (
          <>
            {button(t.nudge.cover(short(nudge.cover.cents), goalName(nudge.cover.view.goal, t)), () => {
              const { view, cents } = nudge.cover!;
              void act((d) => coverFromGoal(d, now()), t.nudge.covered(short(cents), goalName(view.goal, t)));
            })}
            <Button kind="glass" small onClick={() => open({ sheet: 'balances' })}>
              {t.nudge.shortButton}
            </Button>
          </>
        ) : (
          button(t.nudge.shortButton, () => open({ sheet: 'balances' }))
        ),
        later: null,
      };
    case 'payday': {
      const paid = (inBalance: boolean) => void act((d) => gotPaid(d, { date: nudge.date, cents: nudge.cents, inBalance }, Date.now()), t.tx.saved).then((saved) => saved && open({ sheet: 'split' }));
      return asking
        ? {
            icon: CalendarClock,
            title: t.nudge.paydayIn,
            buttons: inOrOut(true, paid),
            later: null,
          }
        : {
            icon: CalendarClock,
            title: t.nudge.payday,
            text: t.nudge.paydayText(money(nudge.cents), on(nudge.date)),
            buttons: button(t.nudge.paydayYes, () => (nudge.typedAfter ? setAsking(true) : paid(false))),
            later: t.nudge.paydayNo,
          };
    }
    case 'fetch':
      return {
        icon: Landmark,
        title: t.nudge.fetch,
        text: t.nudge.fetchText(nudge.age),
        buttons: (
          <>
            {button(t.nudge.fetchButton, () => void pickBankFiles(open))}
            <Button kind="plain" small onClick={() => open({ sheet: 'fetch' })}>
              {t.nudge.fetchHow}
            </Button>
          </>
        ),
      };
    case 'check':
      return {
        icon: Wallet,
        title: nudge.why === 'week' ? t.nudge.check : t.nudge.checkOld,
        text: nudge.why === 'week' ? t.nudge.checkText : t.nudge.checkOldText,
        buttons: button(t.nudge.checkButton, () => open({ sheet: 'balances' })),
      };
    case 'goals': {
      const { goals, cents } = nudge;
      const away = [...new Set(goals.filter(({ inside }) => !inside).map(({ goal }) => goal.accountId!))];
      const moves = away.map((id) => t.nudge.goalPlace(short(sum(goals.filter(({ goal }) => goal.accountId === id).map(({ week }) => week))), place(id)));
      const [only] = goals;
      const look = { icon: goals.length === 1 ? goalIcon(only!.goal) : PiggyBank };
      if (answer.asking) return { ...look, title: t.bills.inBalance, buttons: inOrOut(false, (inBalance) => void answer.yes(inBalance)), later: null };
      return {
        ...look,
        title: goals.length === 1 ? t.nudge.goal(short(cents), goalName(only!.goal, t)) : t.nudge.goals(short(cents)),
        text: away.length ? t.nudge.goalMove(new Intl.ListFormat(`${lang}-CA`).format(moves)) : summary.week.safe > 0 ? t.nudge.goalText(dollars(summary.week.safe)) : undefined,
        buttons: button(away.length ? t.nudge.goalMoved : t.nudge.goalYes, () => void answer.put()),
        later: t.nudge.goalNo,
        onLater: () => void answer.skip(),
      };
    }
    case 'found': {
      const { tx, goals } = nudge;
      const cents = short(-tx.cents);
      return {
        icon: goalIcon(goals[0]?.goal ?? {}),
        title: goals.length === 1 ? t.nudge.found(cents, goalName(goals[0]!.goal, t)) : t.nudge.foundAll(cents),
        text: t.nudge.foundText(txName(tx, data, t), near(tx.date, today)),
        buttons: button(t.nudge.foundYes, () => void act((d) => linkMove(d, tx.id, now()), t.goals.didPut(cents))),
        later: t.nudge.foundNo,
      };
    }
    case 'goal-back': {
      const { view, unsure } = nudge;
      const back = (inBalance: boolean) => void act((d) => movedBack(d, view.goal.id, now(), { inBalance }), t.tx.saved);
      if (asking) return { icon: goalIcon(view.goal), title: t.nudge.paydayIn, buttons: inOrOut(true, back), later: null };
      return {
        icon: goalIcon(view.goal),
        title: t.nudge.goalBack(money(view.toMove), place(view.toMoveFrom)),
        text: t.nudge.goalBackText(goalName(view.goal, t)),
        buttons: button(t.nudge.goalBackYes, () => (unsure ? setAsking(true) : back(false))),
      };
    }
    case 'goal-date': {
      const { goal, left } = nudge.view;
      return { icon: goalIcon(goal), tone: 'amber', title: t.nudge.goalDate(goalName(goal, t)), text: t.nudge.goalDateText(money(left ?? 0)), buttons: button(t.nudge.goalDateButton, () => open({ sheet: 'goal', id: goal.id })) };
    }
    case 'card-bill':
      return {
        icon: CreditCard,
        title: t.nudge.card(accountName(nudge.card, t)),
        text: t.nudge.cardText,
        buttons: button(t.nudge.cardButton, () => open({ sheet: 'debt', id: nudge.card.id })),
      };
    case 'minimum':
      return {
        icon: CreditCard,
        tone: 'amber',
        title: t.nudge.minimum(accountName(nudge.card, t), money(nudge.asked), date(nudge.due)),
        text: t.nudge.minimumText,
        buttons: button(t.nudge.minimumButton, () => open({ sheet: 'debt', id: nudge.card.id })),
        later: t.nudge.minimumOk,
      };
    case 'start-pay':
      return { icon: ArrowDownLeft, title: t.nudge.startPay, text: t.nudge.startPayText, buttons: button(t.nudge.switch, () => open({ sheet: 'plan', mode: 'pay' })) };
    case 'stop-pay':
      return { icon: Hourglass, tone: 'amber', title: t.nudge.stopPay(after(nudge.since)), text: t.nudge.stopPayText, buttons: button(t.nudge.switch, () => open({ sheet: 'plan', mode: 'savings' })) };
    case 'stretch':
      return { icon: Hourglass, tone: 'amber', title: t.nudge.stretch(date(nudge.target)), text: t.nudge.stretchText, buttons: button(t.nudge.stretchButton, () => open({ sheet: 'plan' })) };
    case 'sort': {
      const { tx } = nudge;
      const was = (patch: Parameters<typeof alwaysFor>[2], said: string) => void act((d) => alwaysFor(d, tx.id, patch, Date.now()), said);
      return {
        icon: ArrowDownLeft,
        title: t.nudge.sort(money(tx.cents), on(tx.date)),
        text: tx.note,
        buttons: (
          <>
            {(Object.keys(t.income) as IncomeType[]).map((incomeType) => (
              <Chip key={incomeType} onClick={() => was({ kind: 'income', incomeType }, t.income[incomeType])}>
                {t.income[incomeType]}
              </Chip>
            ))}
            <Chip onClick={() => was({ kind: 'transfer' }, t.nudge.sortMoved)}>{t.nudge.sortMoved}</Chip>
          </>
        ),
      };
    }
    case 'repeats':
      return { icon: Repeat2, title: t.nudge.repeats(nudge.count), text: t.nudge.repeatsText, buttons: button(t.nudge.repeatsButton, () => go('bills', 'list')) };
    case 'gone': {
      const name = repeatName(nudge.repeat, data, t);
      return {
        icon: Repeat2,
        title: t.nudge.gone(name, after(nudge.since)),
        text: t.nudge.goneText,
        buttons: button(t.nudge.goneYes, () => void act((d) => stopRepeat(d, nudge.repeat.id, now()), t.repeats.stopped)),
        later: t.nudge.goneNo,
      };
    }
    case 'import':
      return { icon: FileUp, title: t.nudge.import, text: t.nudge.importText, buttons: button(t.nudge.importButton, () => void pickBankFiles(open)) };
    case 'backup':
      return { icon: ShieldCheck, title: t.nudge.backup, text: nudge.before ? t.nudge.backupAgain : t.nudge.backupText, buttons: button(t.nudge.backupButton, () => open({ sheet: 'backup' })) };
  }
}
