import { ChevronDown, CircleCheck, FileText, TriangleAlert } from 'lucide-react';
import { Suspense, use, useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, categoryName, txName } from '../app/names';
import { useHoldLock } from '../app/vault';
import { todayISO } from '../core/dates';
import { sum } from '../core/money';
import { sha256 } from '../crypto/bytes';
import { reviewAll, saveReview, type StatementFile, type StatementReview, undoImport } from '../sources/ingest';
import type { PdfProblem } from '../sources/pdf';
import { Button, cx, Disc, Row, Section, Spinner, SwitchRow, Tile } from '../ui/bits';
import { ACCOUNT_ICONS } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';

interface Problem {
  name: string;
  reason: PdfProblem['reason'] | 'failed';
}

interface Read {
  files: StatementFile[];
  problems: Problem[];
}

/** The PDF reader is big, so it only loads when there's something to read. */
async function readAll(files: readonly File[]): Promise<Read> {
  const read: Read = { files: [], problems: [] };
  try {
    const [pdf, worker] = await Promise.all([import('../sources/pdf'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
    pdf.setPdfWorker(worker.default);
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hash = await sha256(bytes);
      try {
        read.files.push(...(await pdf.pdfSource.read(bytes)).map((statement) => ({ hash, statement })));
      } catch (error) {
        read.problems.push({ name: file.name, reason: error instanceof pdf.PdfProblem ? error.reason : 'unknown' });
      }
    }
  } catch {
    read.problems.push(...files.slice(read.files.length + read.problems.length).map(({ name }) => ({ name, reason: 'failed' as const })));
  }
  return read;
}

export function ImportSheet({ files, onClose }: { files: readonly File[]; onClose: () => void }) {
  const { t } = useLang();
  const [reading] = useState(() => readAll(files));
  useHoldLock();
  return (
    <Sheet title={t.import.title} onClose={onClose} tall>
      <Suspense
        fallback={
          <div className="reading">
            <Spinner label={t.import.reading(files.length)} />
            <h3>{t.import.reading(files.length)}</h3>
            <p className="mute small">{t.import.onPhone}</p>
          </div>
        }
      >
        <Review reading={reading} />
      </Suspense>
    </Sheet>
  );
}

const worthSaving = (review: StatementReview) => !(review.alreadyImported && review.added + review.matched === 0);

function Review({ reading }: { reading: Promise<Read> }) {
  const { data, act } = useApp();
  const { t, money, date } = useLang();
  const close = useClose();
  const { files, problems } = use(reading);
  const [at] = useState(() => Date.now());
  const [withBill, setWithBill] = useState(true);
  // What it would do is worked out once, so it doesn't change under your eyes while it saves.
  const [before] = useState(data);
  const reviews = useMemo(() => reviewAll(files, before, { at, withBill }), [files, before, at, withBill]);
  const useful = reviews.filter(worthSaving);
  const added = sum(useful.map((review) => review.added));
  const planned = useful.filter((review) => review.bill && review.billIsNew).at(-1);

  const save = async () => {
    const work = (current: typeof data) => reviewAll(files, current, { at, withBill }).filter(worthSaving).flatMap((review) => saveReview(review, { withBill }));
    if (await act(work, added ? t.import.added(added) : t.tx.saved)) close();
  };

  return (
    <>
      {useful.length > 0 && <p className="mute">{t.import.check}</p>}
      {reviews.map((review) => (
        <StatementTile key={review.batch.id} review={review} />
      ))}
      {problems.map(({ name, reason }, i) => (
        <Tile key={i} className="nudge">
          <Disc icon={TriangleAlert} tone="red" />
          <div>
            <h3 className="cut">{name}</h3>
            <p className="mute small">{t.import.problems[reason]}</p>
          </div>
        </Tile>
      ))}
      {planned?.bill && (
        <Tile className="rows">
          <SwitchRow title={t.import.planCard} sub={t.import.planCardText(money(planned.bill.cents), date(planned.bill.anchor))} on={withBill} onChange={setWithBill} />
        </Tile>
      )}
      {useful.length > 0 ? (
        <div className="stick">
          <Button onClick={() => void save()}>{added ? t.import.add(added) : t.go.save}</Button>
        </div>
      ) : (
        <>
          {reviews.length > 0 && <p className="note center">{t.import.nothing}</p>}
          <Button kind="glass" onClick={close}>
            {t.go.done}
          </Button>
        </>
      )}
    </>
  );
}

function StatementTile({ review }: { review: StatementReview }) {
  const { data, today } = useApp();
  const { t, money, date, near } = useLang();
  const [open, setOpen] = useState(false);
  const { statement, account, accountIsNew, alreadyImported, lines, added, known, matched } = review;
  const counts = [accountIsNew && t.import.newAccount, t.import.fresh(added), known > 0 && t.import.known(known), matched > 0 && t.import.matched(matched)].filter(Boolean).join(' · ');
  const addedDay = alreadyImported && near(todayISO(new Date(alreadyImported.at)), today, 'on');
  return (
    <Tile className="statement">
      <div className="statement-head">
        <Disc icon={ACCOUNT_ICONS[account.type]} tone="gold" />
        <div>
          <h3>{accountName(account, t)}</h3>
          <p className="mute small">{t.import.period(date(statement.from), date(statement.to, 'year'))}</p>
          {account.last4 && <p className="mute small">{t.account.last4(account.last4)}</p>}
        </div>
        <b className="num">{money(statement.type === 'card' ? -statement.closing : statement.closing)}</b>
      </div>
      {addedDay ? (
        <p className="check mute">
          <FileText size={17} aria-hidden />
          {t.import.already(addedDay)}
        </p>
      ) : (
        <p className={cx('check', statement.offBy === 0 ? 'good' : 'warn')}>
          {statement.offBy === 0 ? <CircleCheck size={17} aria-hidden /> : <TriangleAlert size={17} aria-hidden />}
          {statement.offBy === 0 ? t.import.matches : statement.offBy === null ? t.import.noTotals : t.import.offBy(money(Math.abs(statement.offBy)))}
        </p>
      )}
      <p className="mute small">{counts}</p>
      <button type="button" className="expand" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t.import.lines}
        <ChevronDown className={cx('turn', open && 'up')} size={16} aria-hidden />
      </button>
      {open && (
        <ul className="lines small">
          {lines.map(({ tx, status, typed }, i) => (
            <li key={i} className={cx(status !== 'new' && 'mute')}>
              <span className="num mute">{date(tx.date)}</span>
              <span>
                {txName(tx, data, t)}
                <small className="mute">
                  {tx.kind === 'expense' ? categoryName(data, tx.categoryId, t) : t.kinds[tx.kind]}
                  {typed !== undefined && ` · ${t.import.youTyped(money(typed, { sign: 'never' }))}`}
                </small>
              </span>
              <span className="num">{money(tx.cents, { sign: tx.cents > 0 ? 'always' : 'never' })}</span>
            </li>
          ))}
        </ul>
      )}
    </Tile>
  );
}

/** Statements added so far, each with a way back. */
export function HistorySheet({ onClose }: { onClose: () => void }) {
  const { data, act } = useApp();
  const { t, date } = useLang();
  const batches = [...data.import.values()].sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : b.at - a.at));
  return (
    <Sheet title={t.import.history} onClose={onClose}>
      {batches.length ? (
        <Section>
          <p className="note">{t.import.historyText}</p>
          <Tile className="rows">
            {batches.map((batch) => {
              const account = data.account.get(batch.accountId);
              return (
                <Row
                  key={batch.id}
                  title={account ? accountName(account, t) : t.banks[batch.bank]}
                  sub={
                    <>
                      {t.import.period(date(batch.from), date(batch.to, 'year'))}
                      <br />
                      {t.import.lineCount(batch.added + batch.matched)}
                    </>
                  }
                  value={
                    <Button kind="glass" small onClick={() => void act((current) => undoImport(batch, current), t.import.undone)}>
                      {t.go.remove}
                    </Button>
                  }
                />
              );
            })}
          </Tile>
        </Section>
      ) : (
        <p className="mute">{t.import.none}</p>
      )}
    </Sheet>
  );
}
