import { ArrowDownLeft, ArrowLeftRight, FileUp, ReceiptText, Scale, Search, SearchX, X } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { pickBankFiles } from '../app/files';
import { useLang } from '../app/lang';
import { accountName, categoryName, txName } from '../app/names';
import { type ISODate, monthOf } from '../core/dates';
import { sum } from '../core/money';
import { fold } from '../core/text';
import type { Id, Transaction, VaultData } from '../data/model';
import { Button, Chip, cx, Disc, Empty, IconButton, Row, Tile } from '../ui/bits';
import { iconOf } from '../ui/icons';
import { Sheet } from '../ui/Sheet';

const PAGE = 60;
type Filter = 'all' | 'spending' | 'in' | 'unsorted';

const keeps: Record<Filter, (tx: Transaction) => boolean> = {
  all: () => true,
  spending: (tx) => tx.kind === 'expense',
  in: (tx) => tx.kind === 'income',
  unsorted: (tx) => !!tx.unsure,
};

export function txIcon(tx: Transaction, data: VaultData) {
  if (tx.source === 'adjustment' && tx.kind !== 'transfer') return Scale;
  if (tx.kind === 'transfer') return ArrowLeftRight;
  return tx.kind === 'income' ? ArrowDownLeft : iconOf(data, tx.categoryId);
}

export function Activity() {
  const { data, summary, today, open } = useApp();
  const { t, money, dollars, date } = useLang();
  const [filter, setFilter] = useState<Filter>('all');
  const [typed, setTyped] = useState('');
  const search = fold(useDeferredValue(typed)).trim();
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [filter, search]);

  const { txs } = summary;
  const unsure = useMemo(() => txs.filter((tx) => tx.unsure).length, [txs]);
  const found = useMemo(() => {
    const kept = txs.filter(keeps[filter]);
    if (!search) return kept;
    const words = (tx: Transaction) =>
      fold([txName(tx, data, t), tx.name, tx.note, tx.raw, tx.kind === 'expense' ? categoryName(data, tx.categoryId, t) : '', money(tx.cents, { sign: 'never' }), (Math.abs(tx.cents) / 100).toFixed(2)].filter(Boolean).join(' '));
    return kept.filter((tx) => words(tx).includes(search));
  }, [txs, filter, search, data, t, money]);

  const spentIn = useMemo(() => {
    const months = new Map<string, number>();
    for (const tx of txs) if (tx.kind === 'expense') months.set(monthOf(tx.date), (months.get(monthOf(tx.date)) ?? 0) - tx.cents);
    return months;
  }, [txs]);
  const days = useMemo(() => {
    const groups: { date: ISODate; txs: Transaction[] }[] = [];
    for (const tx of found.slice(0, shown)) {
      if (groups.at(-1)?.date === tx.date) groups.at(-1)!.txs.push(tx);
      else groups.push({ date: tx.date, txs: [tx] });
    }
    return groups;
  }, [found, shown]);
  const severalAccounts = summary.accounts.length > 1;

  return (
    <>
      <header className="top">
        <h1>{t.activity.title}</h1>
        <IconButton icon={FileUp} label={t.activity.add} onClick={() => void pickBankFiles(open)} />
      </header>
      {txs.length === 0 ? (
        <Empty icon={ReceiptText} title={t.activity.empty} text={t.activity.emptyText}>
          <Button onClick={() => void pickBankFiles(open)}>{t.activity.add}</Button>
        </Empty>
      ) : (
        <>
          <div className="search">
            <Search size={18} aria-hidden />
            <input type="search" aria-label={t.activity.search} placeholder={t.activity.search} value={typed} enterKeyHint="search" onChange={(event) => setTyped(event.target.value)} />
            {typed && <IconButton className="bare" icon={X} size={17} label={t.go.close} onClick={() => setTyped('')} />}
          </div>
          <div className="chips slide" role="group" aria-label={t.activity.filter}>
            {([['all', t.activity.all], ['spending', t.activity.spending], ['in', t.activity.moneyIn], ...(unsure || filter === 'unsorted' ? [['unsorted', `${t.activity.unsorted} ${unsure}`]] : [])] as [Filter, string][]).map(([id, label]) => (
              <Chip key={id} on={filter === id} onClick={() => setFilter(id)}>
                {label}
              </Chip>
            ))}
          </div>
          {!found.length && (
            <div className="nothing mute">
              <SearchX size={22} aria-hidden />
              {t.activity.noMatch}
            </div>
          )}
          {days.map((day, i) => {
            const month = monthOf(day.date);
            const opens = i === 0 || monthOf(days[i - 1]!.date) !== month;
            return (
              <section key={day.date} className="day">
                {opens && (
                  <div className="month">
                    <h2>{date(day.date, 'monthYear')}</h2>
                    {filter !== 'in' && !search && <span className="mute small num">{t.activity.spentIn(dollars(spentIn.get(month) ?? 0))}</span>}
                  </div>
                )}
                <div className="between day-head mute small">
                  <h3>{day.date === today ? t.activity.today : date(day.date, 'full')}</h3>
                  {day.txs.filter((tx) => tx.kind === 'expense').length > 1 && <span className="num">{money(-sum(day.txs.filter((tx) => tx.kind === 'expense').map((tx) => tx.cents)))}</span>}
                </div>
                <Tile flat className="rows">
                  {day.txs.map((tx) => (
                    <Row
                      key={tx.id}
                      icon={<Disc icon={txIcon(tx, data)} tone={tx.unsure ? 'amber' : tx.kind === 'income' ? 'gold' : tx.kind === 'transfer' ? 'quiet' : undefined} />}
                      title={txName(tx, data, t)}
                      sub={[tx.unsure ? t.activity.unsorted : tx.kind === 'expense' ? categoryName(data, tx.categoryId, t) : tx.kind === 'income' ? t.income[tx.incomeType ?? 'other'] : t.kinds.transfer, severalAccounts && accountName(data.account.get(tx.accountId)!, t)].filter(Boolean).join(' · ')}
                      value={<span className={cx(tx.kind === 'transfer' ? 'soft' : tx.cents > 0 && 'in')}>{money(tx.cents, { sign: tx.cents > 0 ? 'always' : 'never' })}</span>}
                      onClick={() => open({ sheet: 'tx', id: tx.id })}
                    />
                  ))}
                </Tile>
              </section>
            );
          })}
          {found.length > shown && <More key={shown} label={t.go.more} onMore={() => setShown(shown + PAGE)} />}
        </>
      )}
    </>
  );
}

/** Loads the next page when you scroll near it. */
function More({ label, onMore }: { label: string; onMore: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => entry!.isIntersecting && button.current?.click(), { rootMargin: '600px' });
    watcher.observe(button.current!);
    return () => watcher.disconnect();
  }, []);
  return (
    <button ref={button} type="button" className="btn plain" onClick={onMore}>
      {label}
    </button>
  );
}

/** A few purchases next to each other, to compare them. */
export function LinesSheet({ title, ids, onClose }: { title: string; ids: readonly Id[]; onClose: () => void }) {
  const { data, summary, open } = useApp();
  const { t, money, date } = useLang();
  return (
    <Sheet title={title} onClose={onClose}>
      <Tile className="rows">
        {summary.txs
          .filter(({ id }) => ids.includes(id))
          .map((tx) => (
            <Row key={tx.id} icon={<Disc icon={txIcon(tx, data)} />} title={date(tx.date, 'full')} sub={accountName(data.account.get(tx.accountId)!, t)} value={money(tx.cents)} chevron onClick={() => open({ sheet: 'tx', id: tx.id })} />
          ))}
      </Tile>
    </Sheet>
  );
}
