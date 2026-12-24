import { Landmark } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName } from '../app/names';
import { buzz } from '../app/prefs';
import { addDays, diffDays, type ISODate } from '../core/dates';
import type { Payoff } from '../core/debt';
import { type Cents, sum } from '../core/money';
import type { Lasts } from '../core/pace';
import { payerIn } from '../core/payments';
import type { Cadence } from '../core/schedule';
import { type DebtView, summarize, type Summary } from '../core/summary';
import { stopRepeat } from '../data/actions';
import { type Account, applyChanges, type Id } from '../data/model';
import { type DebtDraft, paymentRange, paymentStops, planDebt } from '../data/planner';
import { Button, CountUp, cx, Disc, Empty, Row, Tile } from '../ui/bits';
import { DateField, Fields, MoneyField, NumberField, SelectField } from '../ui/fields';
import { ACCOUNT_ICONS } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';
import { lastsText } from './home';
import { usePayers } from './repeats';

/** Months in the middle of a sentence: "May 2031", "mai 2031". */
function useMonth() {
  const { lang, date } = useLang();
  return (day: ISODate, style: 'monthYear' | 'shortMonth' = 'monthYear') => (lang === 'fr' ? date(day, style).toLowerCase() : date(day, style));
}

/** Without cents when there are none. */
function useShort() {
  const { money, dollars } = useLang();
  return (cents: Cents) => (cents % 100 ? money(cents) : dollars(cents));
}

/** "$90 a month", never cut in two lines. */
function usePace() {
  const { t } = useLang();
  const short = useShort();
  return (cents: Cents, cadence: Cadence) => `${short(cents)} ${t.debts.per[cadence]}`.replaceAll(' ', '\u00a0');
}

/** "19.99%", "19,99 %" */
const useRate = () => {
  const { lang } = useLang();
  return (apr: number) => (apr / 100).toLocaleString(`${lang}-CA`, { style: 'percent', maximumFractionDigits: 3 });
};

/** Every debt, the dearest one first, with the month it ends. */
export function Debts() {
  const { summary, open } = useApp();
  const { t, dollars } = useLang();
  const month = useMonth();
  const { debts } = summary;
  if (!debts.length) {
    return (
      <Empty icon={Landmark} title={t.debts.none} text={t.debts.noneText}>
        <Button onClick={() => open({ sheet: 'loan' })}>{t.settings.addLoan}</Button>
      </Empty>
    );
  }
  const ends = debts.map(({ payoff }) => payoff?.ends ?? '');
  const last = [...ends].sort().at(-1)!;
  const text = debts.some(({ needsRate }) => needsRate) ? t.debts.needsRate : debts.some(({ plan }) => !plan) ? t.debts.needsPlan : ends.includes('') ? t.debts.never : t.debts.free(month(last));
  return (
    <>
      <Tile className="stat">
        <p className="mute small">{t.debts.owe}</p>
        <p className="mid wide">
          <CountUp value={sum(debts.map(({ whole }) => whole))} format={dollars} />
        </p>
        <p className="mute small">{text}</p>
      </Tile>
      <Tile className="rows">
        {debts.map((debt) => (
          <DebtRow key={debt.account.id} debt={debt} />
        ))}
      </Tile>
      <Button kind="glass" onClick={() => open({ sheet: 'loan' })}>
        {t.settings.addLoan}
      </Button>
    </>
  );
}

function DebtRow({ debt: { account, whole, plan, payoff, repeat, needsRate } }: { debt: DebtView }) {
  const { open } = useApp();
  const { t, money } = useLang();
  const month = useMonth();
  const pace = usePace();
  const rate = useRate();
  const pays = plan && repeat && (plan.minimum ? t.debts.minimum : pace(plan.cents, repeat.cadence));
  const state = needsRate ? t.debts.noRate : !plan ? t.debts.noPlan : payoff?.ends ? null : t.debts.neverOne;
  return (
    <Row
      icon={<Disc icon={ACCOUNT_ICONS[account.type]} tone={account.type === 'card' ? 'gold' : undefined} />}
      title={accountName(account, t)}
      sub={
        <>
          {[account.apr !== undefined && rate(account.apr), pays].filter(Boolean).join(' · ')}
          {(account.apr !== undefined || pays) && <br />}
          {state ? <span className="warn">{state}</span> : t.debts.endsRow(month(payoff!.ends!, 'shortMonth'))}
        </>
      }
      value={money(whole)}
      chevron
      onClick={() => (account.type === 'loan' && !repeat ? open({ sheet: 'repeat', draft: { name: accountName(account, t), categoryId: 'debt', debtId: account.id } }) : open({ sheet: 'debt', id: account.id }))}
    />
  );
}

/** Try out a payment and see what it does, before anything is saved. */
export function DebtSheet({ id, onClose }: { id: Id; onClose: () => void }) {
  const { data, summary } = useApp();
  const { t } = useLang();
  // Kept on screen while the sheet slides away.
  const [account] = useState(() => data.account.get(id));
  const [first] = useState(() => summary.debts.find((debt) => debt.account.id === id));
  if (!account) return null;
  if (first && (account.type === 'card' || first.plan)) return <Planner account={account} debt={first} onClose={onClose} />;
  return (
    <Sheet title={accountName(account, t)} onClose={onClose}>
      <p className="mute">{t.planner.clear}</p>
      <StopButton debtId={id} />
    </Sheet>
  );
}

type Pick = { by: 'least' | 'all' } | { by: 'you'; cents: Cents | null };

function Planner({ account, debt, onClose }: { account: Account; debt: DebtView; onClose: () => void }) {
  const { data, summary, now } = useApp();
  const { t, money, dollars } = useLang();
  const short = useShort();
  const pace = usePace();
  const month = useMonth();
  const rateText = useRate();
  const { id } = account;
  const isCard = account.type === 'card';
  const payers = usePayers().filter(({ value }) => value && value !== id);

  const [pick, setPick] = useState<Pick>(() => (debt.plan && !debt.plan.minimum ? { by: 'you', cents: debt.plan.cents } : { by: 'least' }));
  // A card without a plan starts on the date its statement gives.
  const [next, setNext] = useState<ISODate | undefined>(() => (debt.repeat || !isCard ? undefined : firstDate(account, summary.today)));
  const [payFrom, setPayFrom] = useState<Id>();
  const [apr, setApr] = useState<number | null>(null);

  const terms = useMemo(() => ({ next, payFrom, apr: apr ?? undefined }), [next, payFrom, apr]);
  const range = useMemo(() => paymentRange(data, id, terms, now()), [data, id, terms, now]);
  const cents = pick.by === 'you' ? pick.cents : range && (pick.by === 'least' ? range.least : range.all);
  const minimum = isCard && pick.by === 'least';
  const draft: DebtDraft | null = cents && cents > 0 ? { ...terms, cents, minimum } : null;

  // The same changes as Save makes, so the preview can't be wrong about them.
  const try_ = (what: DebtDraft | null): Summary => summarize(applyChanges(data, what ? planDebt(data, id, what, now()) : []), summary.today);
  const after = useMemo(() => try_(draft), [data, id, terms, cents, minimum]);
  const least = useMemo(() => (isCard ? try_({ ...terms, cents: 0, minimum: true }) : null), [data, id, terms]);
  const debtOf = (from: Summary | null) => from?.debts.find((one) => one.account.id === id);
  const shown = debtOf(after);
  const other = isCard ? (minimum ? undefined : debtOf(least)) : debt.plan?.cents === cents ? undefined : debt;
  const payer = payerIn(summary.accounts.map((view) => view.account))((shown ?? debt).repeat ?? {});
  const knowsRate = !debt.needsRate || apr !== null;
  const rate = account.apr ?? apr ?? 0;

  return (
    <Sheet title={isCard ? t.planner.card : accountName(account, t)} onClose={onClose} tall footer={<SaveButton id={id} draft={draft} />}>
      <div className="owes">
        <div>
          <p className="mute small">{isCard ? t.planner.old : t.planner.owe}</p>
          <p className="mid num">{money(debt.owed)}</p>
        </div>
        {knowsRate && (
          <p className="mute small">
            {t.planner.rate(rateText(rate))}
            <br />
            {t.planner.cost(dollars((debt.owed * rate) / 1200))}
          </p>
        )}
        {debt.whole > debt.owed && <p className="mute small whole">{t.planner.fresh(dollars(debt.whole - debt.owed))}</p>}
      </div>
      {debt.needsRate && (
        <Fields>
          <NumberField label={t.planner.apr} hint={t.planner.aprHint} unit="%" value={apr} onChange={setApr} />
        </Fields>
      )}
      <Tile className="pay">
        <MoneyField
          label={isCard ? t.planner.amount : t.cadence[debt.repeat!.cadence]}
          error={isCard && range && cents !== null && cents < range.least ? t.planner.below(short(range.least)) : null}
          value={cents}
          onChange={(typed) => setPick({ by: 'you', cents: typed })}
        />
        {range && <Slider range={range} cents={cents ?? 0} keep={debt.plan?.cents} isCard={isCard} onPick={setPick} />}
      </Tile>
      {draft && shown && (
        <Tile className="payoff">
          <Outcome payoff={shown.payoff} knowsRate={knowsRate} monthly={(debt.owed * rate) / 1200} />
          {knowsRate && shown.payoff?.ends && (
            <PayoffChart
              owed={debt.owed}
              today={summary.today}
              own={{ payoff: shown.payoff, label: minimum ? t.debts.minimum : shown.payoff.payments.length === 1 ? t.planner.once : pace(draft.cents, shown.repeat!.cadence) }}
              other={other?.payoff ? { payoff: other.payoff, label: isCard ? t.debts.minimum : t.planner.now } : undefined}
            />
          )}
        </Tile>
      )}
      {/* All of it today: nothing is left to follow. */}
      {draft && !shown && (
        <Tile className="payoff">
          <h3 role="status">{t.debts.ends(month(summary.today))}</h3>
          <p className="mute small">{t.planner.once}</p>
        </Tile>
      )}
      {draft && <Effect before={summary} after={after} />}
      {isCard ? (
        <Fields>
          <DateField label={t.planner.next} value={next ?? shown?.next?.date ?? summary.today} min={summary.today} onChange={setNext} />
          <SelectField label={t.repeats.from} value={payFrom ?? payer?.id ?? ''} options={payers} onChange={setPayFrom} />
        </Fields>
      ) : (
        <DatesButton billId={debt.repeat!.id} />
      )}
      {isCard && <p className="note">{t.planner.note}</p>}
      {isCard && <StopButton debtId={id} />}
    </Sheet>
  );
}

const firstDate = ({ dueDate }: Account, today: ISODate): ISODate => (dueDate && dueDate > today ? dueDate : addDays(today, 14));

function SaveButton({ id, draft }: { id: Id; draft: DebtDraft | null }) {
  const { act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  return (
    <Button disabled={!draft} onClick={() => void act((data) => planDebt(data, id, draft!, now()), t.planner.saved).then((saved) => saved && close())}>
      {t.go.save}
    </Button>
  );
}

function DatesButton({ billId }: { billId: Id }) {
  const { open } = useApp();
  const { t } = useLang();
  const close = useClose();
  return (
    <Button
      kind="glass"
      onClick={() => {
        close();
        open({ sheet: 'repeat', id: billId });
      }}
    >
      {t.planner.dates}
    </Button>
  );
}

function StopButton({ debtId }: { debtId: Id }) {
  const { data, act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  const [bill] = useState(() => [...data.recurring.values()].find((repeat) => repeat.debtId === debtId && repeat.status === 'confirmed'));
  if (!bill) return null;
  return (
    <Button
      kind="danger"
      onClick={() => {
        void act((current) => stopRepeat(current, bill.id, now()), t.repeats.stopped);
        close();
      }}
    >
      {t.repeats.stop}
    </Button>
  );
}

function Slider({ range: { least, all }, cents, keep, isCard, onPick }: { range: { least: Cents; all: Cents }; cents: Cents; keep: Cents | undefined; isCard: boolean; onPick: (pick: Pick) => void }) {
  const { t, dollars } = useLang();
  const short = useShort();
  const stops = useMemo(() => paymentStops(least, all, keep), [least, all, keep]);
  const last = stops.length - 1;
  const over = stops.findIndex((stop) => stop >= cents);
  const at = over < 0 ? last : over;
  if (!last) return null;
  return (
    <>
      <input
        type="range"
        className="slider"
        aria-label={t.planner.slide}
        aria-valuetext={short(stops[at]!)}
        min={0}
        max={last}
        value={at}
        style={{ '--at': at / last }}
        onChange={(event) => {
          const to = Number(event.target.value);
          buzz(4);
          onPick(to === 0 ? (isCard ? { by: 'least' } : { by: 'you', cents: least }) : to === last ? { by: 'all' } : { by: 'you', cents: stops[to]! });
        }}
      />
      <p className="between mute small num">
        <span>{isCard ? t.planner.least(dollars(least)) : dollars(least)}</span>
        <span>{t.planner.all(dollars(all))}</span>
      </p>
    </>
  );
}

function Outcome({ payoff, knowsRate, monthly }: { payoff: Payoff | null; knowsRate: boolean; monthly: Cents }) {
  const { t, dollars } = useLang();
  const month = useMonth();
  if (!knowsRate || !payoff) return <h3>{t.planner.unknown}</h3>;
  return (
    <>
      <h3 role="status" className={cx(!payoff.ends && 'alert')}>{payoff.ends ? t.debts.ends(month(payoff.ends)) : t.planner.never}</h3>
      <p className="mute small">{payoff.ends ? t.planner.total(payoff.payments.length, dollars(payoff.interest)) : t.planner.neverText(dollars(monthly))}</p>
    </>
  );
}

interface Line {
  payoff: Payoff;
  label: string;
}

const WIDE = 316;
const HIGH = 104;

/** What is left of the debt over time, next to what it would be otherwise. */
function PayoffChart({ owed, today, own, other }: { owed: Cents; today: ISODate; own: Line; other: Line | undefined }) {
  const { t, dollars } = useLang();
  const month = useMonth();
  const ending = other?.payoff.ends ? other : undefined;
  const days = Math.max(1, ...[own, ending].map((line) => (line ? diffDays(today, line.payoff.ends!) : 0)));
  const x = (date: ISODate) => 5 + (Math.max(0, diffDays(today, date)) / days) * (WIDE - 10);
  const y = (left: Cents) => 6 + (1 - Math.min(1, left / owed)) * (HIGH - 12);
  const path = ({ payoff }: Line) => `M5 ${y(owed)}${payoff.payments.map(({ date, left }) => `L${x(date).toFixed(1)} ${y(left).toFixed(1)}`).join('')}`;
  const end = ({ payoff }: Line) => ({ cx: x(payoff.ends!), cy: y(0) });
  return (
    <>
      <svg className="chart" viewBox={`0 0 ${WIDE} ${HIGH}`} aria-hidden>
        <path className="floor" d={`M5 ${y(0)}H${WIDE - 5}`} />
        {ending && <path className="area" d={`${path(ending)}L5 ${y(0)}Z`} />}
        {ending && <path className="other" d={path(ending)} />}
        <path className="own" d={path(own)} />
        {ending && <circle className="other" {...end(ending)} r="4" />}
        <circle className="own" {...end(own)} r="4.5" />
      </svg>
      <div className="legend small">
        <span className="own">{own.label}</span>
        {other && (
          <span className="other">
            {other.label}, {ending ? month(ending.payoff.ends!, 'shortMonth') : t.planner.neverLine}
            {ending && (
              <>
                <br />
                {t.planner.interest(dollars(ending.payoff.interest))}
              </>
            )}
          </span>
        )}
      </div>
    </>
  );
}

/** What the plan does to your week, and to how long your money lasts. */
function Effect({ before, after }: { before: Summary; after: Summary }) {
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

function Change({ label, before, after, tone }: { label: string; before: string | null; after: string; tone?: 'alert' | 'warn' | undefined }) {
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
