import { CalendarDays, Delete, Landmark, PenLine } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, categoryName } from '../app/names';
import { buzz } from '../app/prefs';
import { type Cents, parseAmount } from '../core/money';
import { quickAdd, quickCash } from '../data/actions';
import type { Id, IncomeType } from '../data/model';
import { cx, Segmented } from '../ui/bits';
import { CategoryGrid } from '../ui/CategoryGrid';
import { Sheet, useClose } from '../ui/Sheet';

/** Cash without a wallet in the app yet. */
const CASH = 'cash';

/** At most 6 digits and 2 decimals. */
const FITS = /^\d{0,6}(?:\.\d{0,2})?$/;

export function QuickSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.quick.title} onClose={onClose}>
      <QuickAdd />
    </Sheet>
  );
}

function QuickAdd() {
  const { data, summary, today, act, now } = useApp();
  const { t, lang, money, near } = useLang();
  const close = useClose();
  const choices = summary.accounts.filter(({ account }) => account.spendable || account.type === 'card').map(({ account }) => account);
  const wallet = choices.find(({ type }) => type === 'cash');
  const last = choices.find(({ id }) => id === summary.settings.quickAccountId) ?? choices.find(({ type }) => type !== 'cash');

  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [text, setText] = useState('');
  const [accountId, setAccountId] = useState<Id>(last?.id ?? CASH);
  const [day, setDay] = useState(today);
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);
  const [missing, setMissing] = useState(0);
  const saving = useRef(false);

  const cents: Cents = parseAmount(text) ?? 0;
  const press = (key: string) => {
    if (key === 'back') return setText((before) => before.slice(0, -1));
    setText((before) => {
      const next = (before === '0' && key !== '.' ? '' : before) + key;
      return FITS.test(next) ? next : before;
    });
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement) return;
    const key = /^\d$/.test(event.key) ? event.key : event.key === '.' || event.key === ',' ? '.' : event.key === 'Backspace' ? 'back' : null;
    if (key) press(key);
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event);
    addEventListener('keydown', listen);
    return () => removeEventListener('keydown', listen);
  }, []);

  const save = async (what: { categoryId: Id } | { incomeType: IncomeType }) => {
    if (cents <= 0) {
      buzz([30, 40, 30]);
      setMissing((times) => times + 1);
      return;
    }
    if (saving.current) return;
    saving.current = true;
    buzz(14);
    const entry = { cents, date: day, note: note.trim() || undefined, ...what };
    const name = 'categoryId' in what ? categoryName(data, what.categoryId, t) : t.income[what.incomeType];
    const said = t.quick.saved(money(cents), entry.note ?? name);
    const saved = await act((current) => (accountId === CASH ? quickCash(current, entry, now()) : quickAdd(current, { ...entry, accountId }, Date.now())), said);
    saving.current = false;
    if (saved) close();
  };

  const [whole = '', part] = text.split('.');
  const shownWhole = Number(whole || 0).toLocaleString(`${lang}-CA`);
  const shown = part === undefined ? shownWhole : `${shownWhole}${lang === 'fr' ? ',' : '.'}${part}`;
  const account = choices.find(({ id }) => id === accountId);

  return (
    <>
      <Segmented
        label={t.quick.title}
        value={direction}
        options={[
          { value: 'out', label: t.quick.spent },
          { value: 'in', label: t.quick.moneyIn },
        ]}
        onChange={setDirection}
      />
      <div key={missing} className={cx('amount', !text && 'empty-amount', missing > 0 && !cents && 'shake')} role="status" aria-label={t.quick.amount}>
        {lang === 'en' && <span>$</span>}
        {shown}
        {lang === 'fr' && <span>$</span>}
      </div>
      <p className={cx('hint small', missing > 0 && !cents ? 'alert' : 'mute')}>{direction === 'out' ? t.quick.first : t.quick.firstIn}</p>
      <div className="chips center">
        <span className="chip pick">
          <Landmark size={15} aria-hidden />
          <span className="cut">{account ? accountName(account, t) : t.types.cash}</span>
          <select aria-label={t.quick.from} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {accountName(choice, t)}
              </option>
            ))}
            {!wallet && <option value={CASH}>{t.types.cash}</option>}
          </select>
        </span>
        <span className="chip pick">
          <CalendarDays size={15} aria-hidden />
          <span>{day === today ? t.activity.today : near(day, today)}</span>
          <input type="date" aria-label={t.quick.day} value={day} max={today} onClick={(event) => event.currentTarget.showPicker?.()} onChange={(event) => event.target.value && setDay(event.target.value)} />
        </span>
        {!noting && (
          <button type="button" className="chip" aria-label={t.quick.note} onClick={() => setNoting(true)}>
            <PenLine size={16} aria-hidden />
          </button>
        )}
      </div>
      {noting && <input className="bare-input" aria-label={t.quick.note} placeholder={t.quick.notePlaceholder} value={note} maxLength={80} autoFocus enterKeyHint="done" onChange={(event) => setNote(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />}
      {direction === 'out' ? (
        <CategoryGrid onPick={(categoryId) => void save({ categoryId })} />
      ) : (
        <div className="incomes">
          {(Object.keys(t.income) as IncomeType[]).map((incomeType) => (
            <button key={incomeType} type="button" className="btn glass" onClick={() => void save({ incomeType })}>
              {t.income[incomeType]}
            </button>
          ))}
        </div>
      )}
      <div className="keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              buzz();
              press(key);
            }}
          >
            {key === '.' && lang === 'fr' ? ',' : key}
          </button>
        ))}
        <button type="button" aria-label={t.go.erase} onClick={() => press('back')}>
          <Delete size={23} strokeWidth={1.7} aria-hidden />
        </button>
      </div>
    </>
  );
}
