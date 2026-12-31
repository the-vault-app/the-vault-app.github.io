import { BellRing, Copy, Gauge, Hourglass, Landmark, Sparkles, TrendingUp } from 'lucide-react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { repeatName, txName } from '../app/names';
import { type Alert, ALERT_KINDS } from '../core/alerts';
import type { Habit } from '../core/nudges';
import { yearlyTotal } from '../core/schedule';
import { billChanged, bothMine, saidAlert, saidBest, switchAlert } from '../data/habits';
import { waitMore } from '../data/wishes';
import { Button, SwitchRow, Tile } from '../ui/bits';
import { NudgeCard } from '../ui/NudgeCard';
import { Sheet } from '../ui/Sheet';
import { useShort } from './effect';
import { useLeave } from './wishes';
import { useWorth } from './worth';

/** The one thing your habits bring up on Home. */
export function HabitCard({ habit, i }: { habit: Habit; i: number }) {
  if (habit.id === 'alert') return <AlertCard alert={habit.alert} i={i} />;
  if (habit.id === 'wish') return <WishCard view={habit.view} i={i} />;
  return <BestCard habit={habit} i={i} />;
}

function AlertCard({ alert, i }: { alert: Alert; i: number }) {
  const { data, today, act, now, open } = useApp();
  const { t, money, dollars, near } = useLang();
  const short = useShort();
  const said = () => void act((d) => saidAlert(d, alert, today));
  const gotIt = (label: string = t.nudge.minimumOk) => (
    <Button small onClick={said}>
      {label}
    </Button>
  );
  const on = (day: string) => near(day, today, 'on');
  const shop = 'tx' in alert ? txName(alert.tx, data, t) : '';

  switch (alert.kind) {
    case 'twice': {
      const n = alert.txs.length;
      return (
        <NudgeCard i={i} icon={Copy} title={t.nudge.twice} text={t.nudge.twiceText(n, money(-alert.tx.cents), shop, on(alert.tx.date))}>
          <Button small onClick={() => void act((d) => bothMine(d, alert.tx.merchant, today), t.nudge.twiceLearned(shop))}>
            {t.nudge.twiceMine(n)}
          </Button>
          <Button kind="glass" small onClick={() => open({ sheet: 'lines', title: shop, ids: alert.txs.map(({ id }) => id) })}>
            {t.nudge.twiceShow}
          </Button>
          <Button kind="plain" small onClick={said}>
            {t.nudge.minimumOk}
          </Button>
        </NudgeCard>
      );
    }
    case 'raised': {
      const { repeat, cents, was } = alert;
      const set = (stays: boolean) => void act((d) => billChanged(d, alert, stays, now()), t.repeats.saved);
      return (
        <NudgeCard i={i} icon={TrendingUp} tone="amber" title={t.nudge.raised(repeatName(repeat, data, t))} text={t.nudge.raisedText(short(cents), short(was), dollars(yearlyTotal(cents - was, repeat.cadence)))}>
          <Button small onClick={() => set(true)}>
            {t.nudge.raisedStays}
          </Button>
          <Button kind="glass" small onClick={() => set(false)}>
            {t.nudge.raisedOnce}
          </Button>
        </NudgeCard>
      );
    }
    case 'fast':
      return (
        <NudgeCard i={i} icon={Gauge} tone="amber" title={t.nudge.fast} text={t.nudge.fastText(Math.round(alert.share * 100), dollars(alert.left), alert.daysLeft)}>
          {gotIt()}
          <Button kind="glass" small onClick={() => open({ sheet: 'why' })}>
            {t.nudge.fastShow}
          </Button>
        </NudgeCard>
      );
    case 'fee':
      return (
        <NudgeCard i={i} icon={Landmark} title={t.nudge.fee(money(alert.cents))} text={t.nudge.feeText(on(alert.tx.date), short(alert.year))}>
          {gotIt()}
        </NudgeCard>
      );
    case 'big':
      return (
        <NudgeCard i={i} icon={BellRing} title={t.nudge.big(money(-alert.tx.cents), shop)} text={t.nudge.bigText(dollars(alert.usual), on(alert.tx.date))}>
          {gotIt(t.nudge.bigOk)}
          <Button kind="glass" small onClick={() => open({ sheet: 'tx', id: alert.tx.id })}>
            {t.nudge.bigShow}
          </Button>
        </NudgeCard>
      );
  }
}

function WishCard({ view: { wish, covers, after }, i }: { view: Extract<Habit, { id: 'wish' }>['view']; i: number }) {
  const { summary, act, open } = useApp();
  const { t, dollars } = useLang();
  const short = useShort();
  const worth = useWorth()(wish.cents);
  const leave = useLeave();
  const buy = (
    <Button key="buy" kind={covers ? 'main' : 'glass'} small onClick={() => open({ sheet: 'quick', wish: wish.id })}>
      {t.wishes.buy}
    </Button>
  );
  const save = (
    <Button key="save" small onClick={() => open({ sheet: 'goal', wish: wish.id })}>
      {t.wishes.goal}
    </Button>
  );
  return (
    <NudgeCard
      i={i}
      icon={Hourglass}
      title={t.nudge.wish(wish.name)}
      text={covers ? t.nudge.wishText(short(wish.cents), worth, dollars(summary.week.safe), dollars(after)) : t.nudge.wishShort(short(wish.cents), worth, dollars(summary.week.safe))}
    >
      {covers ? buy : save}
      {!covers && buy}
      <Button kind="glass" small onClick={() => leave(wish)}>
        {t.wishes.leave}
      </Button>
      {covers && (
        <Button kind="plain" small onClick={() => open({ sheet: 'goal', wish: wish.id })}>
          {t.wishes.goal}
        </Button>
      )}
      <Button kind="plain" small onClick={() => void act((d) => waitMore(d, wish.id, Date.now()), t.wishes.saved)}>
        {t.nudge.wishLater}
      </Button>
    </NudgeCard>
  );
}

function BestCard({ habit: { before, since }, i }: { habit: Extract<Habit, { id: 'best' }>; i: number }) {
  const { today, act } = useApp();
  const { t } = useLang();
  return (
    <NudgeCard i={i} icon={Sparkles} title={t.nudge.best} text={t.nudge.bestText(before)}>
      <Button small onClick={() => void act((d) => saidBest(d, since, today))}>
        {t.nudge.bestOk}
      </Button>
    </NudgeCard>
  );
}

export function AlertsSheet({ onClose }: { onClose: () => void }) {
  const { summary, today, act } = useApp();
  const { t } = useLang();
  const off = summary.settings.alertsOff ?? [];
  return (
    <Sheet title={t.alerts.title} onClose={onClose}>
      <p className="note">{t.alerts.text}</p>
      <Tile className="rows">
        {ALERT_KINDS.map((kind) => {
          const [title, sub] = t.alerts.kinds[kind];
          return <SwitchRow key={kind} title={title} sub={sub} on={!off.includes(kind)} onChange={(on) => void act((d) => switchAlert(d, kind, on, today))} />;
        })}
      </Tile>
    </Sheet>
  );
}
