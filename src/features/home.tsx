import { ChevronRight, Info, SlidersHorizontal } from 'lucide-react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { categoryName, repeatName } from '../app/names';
import { go } from '../app/router';
import { type BudgetStatus, toneOf } from '../core/budgets';
import { diffDays, type ISODate } from '../core/dates';
import { bankDays } from '../core/nudges';
import type { Lasts } from '../core/pace';
import type { Words } from '../i18n/en';
import { Button, CountUp, cx, IconButton, Meter, Tile } from '../ui/bits';
import { Logo } from '../ui/Logo';
import { FreeTile } from './free';
import { GoalsTile } from './goals';
import { Nudges } from './nudges';

/** "14 weeks", "9 days" or "2+ years". */
export function lastsText(lasts: Lasts, today: ISODate, t: Words): { value: string; unit: string } {
  if (lasts.steady) return { value: '2+', unit: t.home.years };
  if (lasts.weeks >= 2) return { value: String(lasts.weeks), unit: t.home.weeks(lasts.weeks) };
  const days = diffDays(today, lasts.until);
  return { value: String(days), unit: t.home.days(days) };
}

export function Home() {
  const { summary, today } = useApp();
  const { t, date } = useLang();
  const started = summary.accounts.some(({ account }) => account.spendable);
  return (
    <>
      <header className="top">
        <div>
          <p className="mute small">{date(today, 'full')}</p>
          <h1>{t.home.title}</h1>
        </div>
        <IconButton icon={SlidersHorizontal} label={t.home.settings} onClick={() => go('settings')} />
      </header>
      {started ? (
        <>
          <Hero />
          <Freshness />
          <Nudges pressing />
          <div className="pair" style={{ '--i': 2 }}>
            <LastsTile />
            <NextBill />
          </div>
          <Nudges />
          <FreeTile />
          <GoalsTile />
          <TopBudgets />
        </>
      ) : (
        <Start />
      )}
    </>
  );
}

function Start() {
  const { open } = useApp();
  const { t } = useLang();
  return (
    <Tile className="empty">
      <Logo size={76} />
      <h2>{t.home.startTitle}</h2>
      <p className="mute">{t.home.startText}</p>
      <Button onClick={() => open({ sheet: 'start' })}>{t.home.startButton}</Button>
    </Tile>
  );
}

function Hero() {
  const { summary, open } = useApp();
  const { t, dollars } = useLang();
  const { week } = summary;
  const tone = week.over > 0 || week.allowance === 0 ? 'red' : toneOf(week.spent, week.allowance);
  const long = dollars(week.safe).length > 6;
  return (
    <button type="button" className={cx('tile hero', tone)} style={{ '--i': 0 }} onClick={() => open({ sheet: 'why' })}>
      <span className="between mute small">
        {t.home.safe}
        <Info size={17} aria-hidden />
      </span>
      <span className={cx('hero-number', long && 'long')}>
        <CountUp value={week.safe} format={dollars} />
      </span>
      <Meter used={week.spent} limit={week.allowance} label={t.why.spent} />
      <span className="between mute small">
        <span className={cx(week.over > 0 && 'alert')}>{week.over > 0 ? t.home.over(dollars(week.over)) : t.home.spent(dollars(week.spent))}</span>
        <span>{week.over > 0 && week.next !== null ? t.home.nextWeek(dollars(week.next)) : t.home.daysLeft(week.daysLeft)}</span>
      </span>
      {week.squeezed && <span className="small alert">{t.home.squeezed}</span>}
      <span className="sr">{t.home.how}</span>
    </button>
  );
}

/** After a week, this week's spending isn't in there yet. */
const OLD = 7;

/** How far your bank's files go. The number above can't know what came later. */
function Freshness() {
  const { data, today, open } = useApp();
  const { t, date } = useLang();
  const [behind] = bankDays(data);
  if (!behind) return null;
  return (
    <button type="button" className={cx('fresh-line small', diffDays(behind.to, today) >= OLD && 'old')} onClick={() => open({ sheet: 'fetch' })}>
      <i aria-hidden />
      {t.home.bankUpTo(date(behind.to))}
    </button>
  );
}

function LastsTile() {
  const { summary, today, open } = useApp();
  const { t, date } = useLang();
  const { lasts, lastsWithTfsa } = summary;
  const shown = lasts && lastsText(lasts, today, t);
  const more = lastsWithTfsa && lasts && lastsWithTfsa.until > lasts.until ? lastsText(lastsWithTfsa, today, t) : null;
  return (
    <button type="button" className="tile stat" onClick={() => open({ sheet: 'lasts' })}>
      <span className="mute small">{t.home.lasts}</span>
      <span className="mid">
        {shown?.value ?? '–'} {shown && <small>{shown.unit}</small>}
      </span>
      <span className="mute small">{!lasts ? t.home.lastsUnknown : more ? t.home.withTfsa(more.unit === shown!.unit ? more.value : `${more.value} ${more.unit}`) : t.home.until(date(lasts.until))}</span>
    </button>
  );
}

function NextBill() {
  const { data, summary, today, open } = useApp();
  const { t, money, dollars, near } = useLang();
  const due = summary.bills.find(({ status }) => status === 'due' || status === 'late');
  const later = summary.repeats[0];
  const bill = due ?? (later?.next ? { repeat: later.repeat, cents: later.cents, due: later.next } : undefined);
  const amount = bill && (bill.cents % 100 ? money(bill.cents) : dollars(bill.cents));
  return (
    <button type="button" className="tile stat" onClick={() => (bill ? go('bills') : open({ sheet: 'repeat' }))}>
      <span className="mute small">{t.home.nextBill}</span>
      <span className={cx('mid', amount && amount.length > 7 && 'long')}>{amount ?? '–'}</span>
      <span className={cx('mute small', bill && 'cut')}>{bill ? t.home.billOn(repeatName(bill.repeat, data, t), near(bill.due, today)) : t.home.addBill}</span>
    </button>
  );
}

/** Closest to their limit first. */
export const byPressure = (a: BudgetStatus, b: BudgetStatus) => b.spent / b.budget.cents - a.spent / a.budget.cents;

export function BudgetLine({ status }: { status: BudgetStatus }) {
  const { data } = useApp();
  const { t, dollars } = useLang();
  const { budget, spent, left } = status;
  const name = categoryName(data, budget.categoryId, t);
  return (
    <span className="budget">
      <span className="between">
        <span>{name}</span>
        <span className={cx('small', left < 0 ? 'alert' : 'mute')}>{left < 0 ? t.budgets.over(dollars(-left)) : t.budgets.left(dollars(left))}</span>
      </span>
      <Meter used={spent} limit={budget.cents} label={name} />
    </span>
  );
}

function TopBudgets() {
  const { summary, open } = useApp();
  const { t } = useLang();
  const top = [...summary.budgets].sort(byPressure).slice(0, 4);
  if (!top.length) {
    return (
      <Tile i={3} className="stack">
        <h2 className="mute small">{t.budgets.title}</h2>
        <p>{t.home.noBudgets}</p>
        <Button kind="glass" small onClick={() => open({ sheet: 'budget' })}>
          {t.budgets.add}
        </Button>
      </Tile>
    );
  }
  return (
    <button type="button" className="tile budgets" style={{ '--i': 3 }} onClick={() => go('budgets')}>
      <span className="between mute small">
        {t.budgets.title}
        <ChevronRight size={17} aria-hidden />
      </span>
      {top.map((status) => (
        <BudgetLine key={status.budget.id} status={status} />
      ))}
    </button>
  );
}
