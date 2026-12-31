import { ArrowDownUp, ChevronDown, CircleCheck, FileText, TriangleAlert } from 'lucide-react';
import { Suspense, use, useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, categoryName, txName } from '../app/names';
import { pickBankFiles } from '../app/files';
import { useHoldLock } from '../app/vault';
import { todayISO } from '../core/dates';
import { identify } from '../core/merchants';
import { sum } from '../core/money';
import { bankDays } from '../core/nudges';
import { sha256 } from '../crypto/bytes';
import { newId } from '../data/model';
import type { Words } from '../i18n/en';
import { DownloadProblem, readDownload } from '../sources/download';
import { type BankFile, type FileReview, reviewFiles, type Said, saveReview, type StatementReview, undoImport } from '../sources/ingest';
import type { PdfProblem } from '../sources/pdf';
import type { Choice } from '../sources/place';
import type { ParsedLine } from '../sources/types';
import { Button, Chip, cx, Disc, Row, Section, Spinner, SwitchRow, Tile } from '../ui/bits';
import { ACCOUNT_ICONS } from '../ui/icons';
import { txIcon } from './activity';
import { Sheet, useClose } from '../ui/Sheet';

interface Problem {
  name: string;
  reason: PdfProblem['reason'] | 'failed' | 'gone' | 'file' | 'days' | 'empty';
}

interface Read {
  files: (BankFile & { name: string })[];
  problems: Problem[];
}

const isPdf = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-');

/** The PDF reader is big, so it only loads when there's a PDF to read. */
async function loadPdf() {
  const [pdf, worker] = await Promise.all([import('../sources/pdf'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  pdf.setPdfWorker(worker.default);
  return pdf;
}

/** What a file is shows inside it. Its name and type are often wrong on a phone. */
async function readFile(file: File, pdf: () => ReturnType<typeof loadPdf>): Promise<BankFile[] | Problem['reason']> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return 'gone';
  }
  const hash = await sha256(bytes);
  const keyed = <T,>(found: readonly T[]) => found.map((one, i) => ({ ...one, hash, key: `${hash}:${i}`, newAccount: newId() }));
  if (!isPdf(bytes)) {
    if (/\.pdf$/i.test(file.name)) return 'not-a-pdf';
    try {
      return keyed(readDownload(bytes, undefined, file.name).map((download) => ({ download })));
    } catch (error) {
      return error instanceof DownloadProblem && error.reason !== 'unknown' ? error.reason : 'file';
    }
  }
  let reader: Awaited<ReturnType<typeof loadPdf>>;
  try {
    reader = await pdf();
  } catch {
    return 'failed';
  }
  try {
    return keyed((await reader.pdfSource.read(bytes)).map((statement) => ({ statement })));
  } catch (error) {
    return error instanceof reader.PdfProblem ? error.reason : 'unknown';
  }
}

async function readAll(files: readonly File[]): Promise<Read> {
  const read: Read = { files: [], problems: [] };
  let loading: ReturnType<typeof loadPdf> | undefined;
  for (const [i, file] of files.entries()) {
    const found = await readFile(file, () => (loading ??= loadPdf()));
    if (typeof found === 'string') read.problems.push({ name: file.name, reason: found });
    // The same file can be picked twice.
    else read.files.push(...found.map((one) => ({ ...one, key: `${i}:${one.key}`, name: file.name })));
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
  const [said, setSaid] = useState<Said>(new Map());
  // What it would do is worked out once, so it doesn't change under your eyes while it saves.
  const [before] = useState(data);
  const found = useMemo(() => reviewFiles(files, before, { at, withBill, said }), [files, before, at, withBill, said]);
  const useful = found.flatMap(({ review }) => (review && worthSaving(review) ? [review] : []));
  const asking = found.some(({ ask }) => ask === 'account' || ask === 'way');
  const added = sum(useful.map((review) => review.added));
  const planned = useful.filter((review) => review.bill && review.billIsNew).at(-1);

  const save = async () => {
    const work = (current: typeof data) =>
      reviewFiles(files, current, { at, withBill, said }).flatMap(({ review }) => (review && worthSaving(review) ? saveReview(review, { withBill }) : []));
    if (await act(work, added ? t.import.added(added) : t.tx.saved)) close();
  };

  return (
    <>
      {(useful.length > 0 || asking) && <p className="mute">{t.import.check}</p>}
      {found.map((one) => {
        const say = (choice: Choice) => setSaid(new Map(said).set(one.key, choice));
        const shared = { found: one, said: said.get(one.key) ?? {}, onSay: say };
        if (!one.review) return <QuestionTile key={one.key} {...shared} name={files.find(({ key }) => key === one.key)!.name} />;
        return 'download' in one.file ? <DownloadTile key={one.key} {...shared} review={one.review} /> : <StatementTile key={one.key} review={one.review} />;
      })}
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
      {useful.some(({ statement }) => statement.download) && <p className="note">{t.import.later}</p>}
      {useful.length > 0 || asking ? (
        <div className="stick">
          <Button disabled={asking} onClick={() => void save()}>
            {asking ? t.import.answer : added ? t.import.add(added) : t.go.save}
          </Button>
        </div>
      ) : (
        <>
          {found.some(({ review }) => review) && <p className="note center">{t.import.nothing}</p>}
          <Button kind="glass" onClick={close}>
            {t.go.done}
          </Button>
        </>
      )}
    </>
  );
}

const countsOf = ({ accountIsNew, added, known, matched }: StatementReview, t: Words): string[] =>
  [accountIsNew && t.import.newAccount, t.import.fresh(added), known > 0 && t.import.known(known), matched > 0 && t.import.matched(matched)].filter((text) => text !== false);

/** "You added this one on Nov 8", when it's the same file again. */
function Already({ review }: { review: StatementReview }) {
  const { today } = useApp();
  const { t, near } = useLang();
  return (
    <p className="check mute">
      <FileText size={17} aria-hidden />
      {t.import.already(near(todayISO(new Date(review.alreadyImported!.at)), today, 'on'))}
    </p>
  );
}

function AllLines({ review }: { review: StatementReview }) {
  const { data } = useApp();
  const { t, money, date } = useLang();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="expand" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t.import.lines}
        <ChevronDown className={cx('turn', open && 'up')} size={16} aria-hidden />
      </button>
      {open && (
        <ul className="lines small">
          {review.lines.map(({ tx, status, typed }, i) => (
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
    </>
  );
}

function StatementTile({ review }: { review: StatementReview }) {
  const { t, money, date } = useLang();
  const { statement, account, alreadyImported } = review;
  return (
    <Tile className="statement">
      <div className="statement-head">
        <Disc icon={ACCOUNT_ICONS[account.type]} tone="gold" />
        <div>
          <h3>{accountName(account, t)}</h3>
          <p className="mute small">{t.import.period(date(statement.from), date(statement.to, 'year'))}</p>
          {account.last4 && <p className="mute small">{t.account.last4(account.last4)}</p>}
        </div>
        {statement.closing !== null && <b className="num">{money(statement.type === 'card' ? -statement.closing : statement.closing)}</b>}
      </div>
      {alreadyImported ? (
        <Already review={review} />
      ) : (
        <p className={cx('check', statement.offBy === 0 ? 'good' : 'warn')}>
          {statement.offBy === 0 ? <CircleCheck size={17} aria-hidden /> : <TriangleAlert size={17} aria-hidden />}
          {statement.offBy === 0 ? t.import.matches : statement.offBy === null ? t.import.noTotals : t.import.offBy(money(Math.abs(statement.offBy)))}
        </p>
      )}
      <p className="mute small">{countsOf(review, t).join(' · ')}</p>
      <AllLines review={review} />
    </Tile>
  );
}

interface Asked {
  found: FileReview;
  said: Choice;
  onSay: (choice: Choice) => void;
}

/** The accounts a file can go to. */
function Accounts({ found, onSay, at }: Asked & { at?: string | undefined }) {
  const { t } = useLang();
  return (
    <div className="chips">
      {found.choices.map((account) => (
        <Chip key={account.id} on={at === account.id} onClick={() => onSay({ accountId: account.id })}>
          {accountName(account, t)}
        </Chip>
      ))}
      {found.canBeNew && (
        <Chip on={at === 'new'} onClick={() => onSay({ accountId: 'new' })}>
          {t.import.newAccount}
        </Chip>
      )}
    </div>
  );
}

/** Few enough to look over without scrolling far. */
const ROWS = 8;

/** The bank's own file, any day of the month: what's new comes first. */
function DownloadTile({ found, review, said, onSay }: Asked & { review: StatementReview }) {
  const { data } = useApp();
  const { t, money, date } = useLang();
  const [moving, setMoving] = useState(false);
  const { statement, account, accountIsNew, lines, added, known, matched, alreadyImported } = review;
  const fresh = lines.filter(({ status }) => status === 'new');
  const file = 'download' in found.file && found.file.download;
  const { closing, from, to } = statement;
  return (
    <section className="download">
      <header>
        <p className="mute small">{t.import.from(accountName(account, t), from === to ? date(to) : t.import.period(date(from), date(to)))}</p>
        <div className="between">
          <h3>{t.import.fresh(added)}</h3>
          <p className="mute small">
            {[accountIsNew && t.import.newAccount, known > 0 && t.import.known(known), matched > 0 && t.import.matched(matched)].filter(Boolean).map((text) => (
              <span key={String(text)}>{text}</span>
            ))}
          </p>
        </div>
        {closing !== null && <p className="mute small">{t.import.balance(money(account.type === 'card' ? -closing : closing), date(statement.asOf ?? statement.to))}</p>}
      </header>
      {found.stranger && (
        <p className="check warn">
          <TriangleAlert size={17} aria-hidden />
          {t.import.stranger}
        </p>
      )}
      {alreadyImported && <Already review={review} />}
      {fresh.length > 0 && (
        <Tile className="rows">
          {fresh.slice(0, ROWS).map(({ tx }, i) => (
            <Row
              key={i}
              icon={<Disc icon={txIcon(tx, data)} tone={tx.unsure ? 'amber' : tx.kind === 'income' ? 'gold' : tx.kind === 'transfer' ? 'quiet' : undefined} />}
              title={txName(tx, data, t)}
              sub={`${date(tx.date)} · ${tx.kind === 'expense' ? categoryName(data, tx.categoryId, t) : t.kinds[tx.kind]}`}
              value={<span className={cx(tx.kind === 'transfer' ? 'soft' : tx.cents > 0 && 'in')}>{money(tx.cents, { sign: tx.cents > 0 ? 'always' : 'never' })}</span>}
            />
          ))}
        </Tile>
      )}
      {(fresh.length > ROWS || known + matched > 0) && <AllLines review={review} />}
      {file && !file.signed && (
        <button type="button" className="expand" onClick={() => onSay({ ...said, flip: !statement.flipped })}>
          {t.import.swap}
          <ArrowDownUp size={16} aria-hidden />
        </button>
      )}
      {found.choices.length + (found.canBeNew ? 1 : 0) > 1 && (
        <button type="button" className="expand" aria-expanded={moving} onClick={() => setMoving(!moving)}>
          {t.import.move}
          <ChevronDown className={cx('turn', moving && 'up')} size={16} aria-hidden />
        </button>
      )}
      {moving && <Accounts found={found} said={said} onSay={onSay} at={accountIsNew ? 'new' : account.id} />}
    </section>
  );
}

/** What the file doesn't say, only you can. */
function QuestionTile({ found, name, said, onSay }: Asked & { name: string }) {
  const { t, money, date } = useLang();
  const { ask, sample, account, file } = found;
  const inside = 'download' in file ? file.download : file.statement;
  const nameOf = (line: ParsedLine) => identify({ ...line, card: account?.type === 'card' }).name || line.text;
  return (
    <Tile className="statement">
      <div className="statement-head">
        <Disc icon={FileText} tone="gold" />
        <div>
          <h3 className="cut">{account ? accountName(account, t) : name}</h3>
          <p className="mute small">{inside.from === inside.to ? date(inside.to, 'year') : t.import.period(date(inside.from), date(inside.to, 'year'))}</p>
        </div>
      </div>
      {ask === 'nowhere' ? (
        <p className="check warn">
          <TriangleAlert size={17} aria-hidden />
          {t.import.nowhere}
        </p>
      ) : ask === 'account' ? (
        <>
          <ul className="lines small">
            {inside.lines.slice(0, 3).map((line, i) => (
              <li key={i}>
                <span className="num mute">{date(line.date)}</span>
                <span>{nameOf(line)}</span>
                <span className="num">{money(line.cents, { sign: 'never' })}</span>
              </li>
            ))}
          </ul>
          <p>{t.import.which}</p>
          <Accounts found={found} said={said} onSay={onSay} />
        </>
      ) : (
        sample && (
          <>
            <p>{t.import.way(nameOf(sample), money(sample.cents, { sign: 'never' }), date(sample.date))}</p>
            <div className="chips">
              <Chip onClick={() => onSay({ ...said, flip: sample.cents > 0 })}>{t.import.paid}</Chip>
              <Chip onClick={() => onSay({ ...said, flip: sample.cents < 0 })}>{t.import.received}</Chip>
            </div>
          </>
        )
      )}
    </Tile>
  );
}

/** How to get the file, and how far each account goes. */
export function FetchSheet({ onClose }: { onClose: () => void }) {
  const { data, open } = useApp();
  const { t, date } = useLang();
  const days = bankDays(data);
  return (
    <Sheet title={t.fetch.title} onClose={onClose}>
      <ol className="steps">
        {t.fetch.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="note">{t.fetch.safe}</p>
      {days.length > 0 && (
        <Tile className="rows">
          {days.map(({ account, to }) => (
            <Row key={account.id} icon={<Disc icon={ACCOUNT_ICONS[account.type]} />} title={accountName(account, t)} value={<span className="soft">{t.fetch.upTo(date(to))}</span>} />
          ))}
        </Tile>
      )}
      <Button
        onClick={() => {
          onClose();
          void pickBankFiles(open);
        }}
      >
        {t.fetch.choose}
      </Button>
    </Sheet>
  );
}

/** Files added so far, each with a way back. */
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
                      {`${batch.download ? t.import.download : t.import.statement} · ${t.import.lineCount(batch.added + batch.matched)}`}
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
