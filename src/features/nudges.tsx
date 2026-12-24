import { ArrowDownLeft, CalendarClock, CreditCard, FileUp, Hourglass, type LucideIcon, Repeat2, ShieldCheck, TriangleAlert, Wallet } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useApp } from '../app/context';
import { pickPdfs } from '../app/files';
import { useLang } from '../app/lang';
import { accountName, repeatName } from '../app/names';
import { go } from '../app/router';
import { addDays, type ISODate } from '../core/dates';
import { type Nudge, nudges } from '../core/nudges';
import { alwaysFor, gotPaid, snooze, stopRepeat } from '../data/actions';
import type { IncomeType } from '../data/model';
import { Button, Chip, Disc, Tile } from '../ui/bits';

/** At most this many at once, so Home stays calm. */
const SHOWN = 2;

/** Days until it may come back. */
const LATER: Record<Exclude<Nudge['id'], 'minimum'>, number> = { short: 1, payday: 1, check: 1, 'card-bill': 3, repeats: 3, sort: 3, import: 7, backup: 7, stretch: 7, 'start-pay': 7, 'stop-pay': 7, gone: 14 };

/** Said once: the bank's minimum is only for that date. */
const untilOf = (nudge: Nudge, today: ISODate): ISODate => (nudge.id === 'minimum' ? addDays(nudge.due, 1) : addDays(today, LATER[nudge.id]));

/** These change the number itself, so they sit right under it. The others wait below. */
const PRESSING: readonly Nudge['id'][] = ['short', 'payday', 'check'];

export function Nudges({ pressing = false }: { pressing?: boolean }) {
  const { data, summary } = useApp();
  return nudges(data, summary, Date.now())
    .slice(0, SHOWN)
    .filter(({ id }) => PRESSING.includes(id) === pressing)
    .map((nudge) => <NudgeTile key={nudge.id} nudge={nudge} i={pressing ? 1 : 3} />);
}

interface Look {
  icon: LucideIcon;
  tone?: 'gold' | 'amber' | 'red';
  title: string;
  text?: string | undefined;
  buttons: ReactNode;
  /** What "Later" says, or null when there's no putting it off. */
  later?: string | null;
}

function NudgeTile({ nudge, i }: { nudge: Nudge; i: number }) {
  const { act, today } = useApp();
  const { t } = useLang();
  const { icon, tone = 'gold', title, text, buttons, later = t.nudge.later } = useLook(nudge);
  return (
    <Tile i={i} className="nudge">
      <Disc icon={icon} tone={tone} />
      <div>
        <h2>{title}</h2>
        {text && <p className="mute small">{text}</p>}
        <div className="chips">
          {buttons}
          {later && (
            <Button kind="plain" small onClick={() => void act((data) => snooze(data, nudge.id, untilOf(nudge, today), today))}>
              {later}
            </Button>
          )}
        </div>
      </div>
    </Tile>
  );
}

function useLook(nudge: Nudge): Look {
  const { data, today, open, act, now } = useApp();
  const { t, money, dollars, date, near } = useLang();
  const [asking, setAsking] = useState(false);
  const button = (label: string, onClick: () => void) => (
    <Button small onClick={onClick}>
      {label}
    </Button>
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
        buttons: button(t.nudge.shortButton, () => open({ sheet: 'balances' })),
        later: null,
      };
    case 'payday': {
      const paid = (inBalance: boolean) => void act((d) => gotPaid(d, { date: nudge.date, cents: nudge.cents, inBalance }, Date.now()), t.tx.saved);
      return asking
        ? {
            icon: CalendarClock,
            title: t.nudge.paydayIn,
            buttons: (
              <>
                {button(t.nudge.paydayInYes, () => paid(true))}
                <Button kind="glass" small onClick={() => paid(false)}>
                  {t.nudge.paydayInNo}
                </Button>
              </>
            ),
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
    case 'check':
      return {
        icon: Wallet,
        title: nudge.why === 'week' ? t.nudge.check : t.nudge.checkOld,
        text: nudge.why === 'week' ? t.nudge.checkText : t.nudge.checkOldText,
        buttons: button(t.nudge.checkButton, () => open({ sheet: 'balances' })),
      };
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
      return { icon: FileUp, title: t.nudge.import, text: t.nudge.importText, buttons: button(t.nudge.importButton, () => void pickPdfs(open)) };
    case 'backup':
      return { icon: ShieldCheck, title: t.nudge.backup, text: nudge.before ? t.nudge.backupAgain : t.nudge.backupText, buttons: button(t.nudge.backupButton, () => open({ sheet: 'backup' })) };
  }
}
