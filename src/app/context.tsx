import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { ISODate } from '../core/dates';
import type { RepeatSuggestion } from '../core/repeats';
import { summarize, type Summary } from '../core/summary';
import type { RepeatDraft } from '../data/actions';
import { type Change, type Id, inverse, type VaultData } from '../data/model';
import type { WishDraft } from '../features/wishes';
import { useLang } from './lang';
import { toast } from './toast';
import { useToday } from './today';
import { vault } from './vault';

/** Everything that opens on top of a screen. */
export type SheetRequest =
  /** `wish`: buying that one. */
  | { sheet: 'quick'; wish?: Id }
  | { sheet: 'import'; files: File[] }
  | { sheet: 'fetch' }
  | { sheet: 'history' }
  | { sheet: 'balances' }
  | { sheet: 'start' }
  | { sheet: 'why' }
  | { sheet: 'lasts' }
  | { sheet: 'split' }
  /** `wish`: a new one, to save for it. */
  | { sheet: 'goal'; id?: Id; wish?: Id }
  | { sheet: 'goal-move'; id: Id; way: 'in' | 'out' }
  | { sheet: 'goal-place'; id: Id; place: Id | undefined }
  | { sheet: 'goal-buy'; id: Id }
  | { sheet: 'plan'; mode?: 'savings' | 'pay' }
  | { sheet: 'tx'; id: Id }
  /** A few purchases, side by side. */
  | { sheet: 'lines'; title: string; ids: readonly Id[] }
  | { sheet: 'wish'; id?: Id; draft?: WishDraft }
  | { sheet: 'worth' }
  | { sheet: 'free' }
  | { sheet: 'alerts' }
  | { sheet: 'budget'; categoryId?: Id }
  | { sheet: 'bill'; id: Id; due: ISODate; paid?: Id | undefined }
  | { sheet: 'repeat'; id?: Id; found?: RepeatSuggestion; draft?: Partial<RepeatDraft> }
  | { sheet: 'debt'; id: Id }
  | { sheet: 'account'; id?: Id }
  | { sheet: 'loan' }
  | { sheet: 'categories' }
  | { sheet: 'pin' }
  | { sheet: 'fingerprint' }
  | { sheet: 'backup' }
  | { sheet: 'restore' }
  | { sheet: 'erase' };

export type OpenSheet = SheetRequest & { key: number };

interface AppValue {
  data: VaultData;
  summary: Summary;
  today: ISODate;
  sheets: readonly OpenSheet[];
  open: (request: SheetRequest) => void;
  close: (key: number) => void;
  /** Saves, then says so with a way back. False when it couldn't be saved. */
  act: (work: (data: VaultData) => readonly Change[], said?: string) => Promise<boolean>;
  /** The moment, for actions that need it. */
  now: () => { today: ISODate; now: number };
}

const Context = createContext<AppValue | null>(null);

export function useApp(): AppValue {
  const value = useContext(Context);
  if (!value) throw new Error('useApp outside the app');
  return value;
}

export function AppProvider({ data, children }: { data: VaultData; children: ReactNode }) {
  const { t } = useLang();
  const today = useToday();
  const summary = useMemo(() => summarize(data, today), [data, today]);
  const [sheets, setSheets] = useState<readonly OpenSheet[]>([]);
  const keys = useRef(0);

  const open = useCallback((request: SheetRequest) => setSheets((list) => [...list, { ...request, key: ++keys.current }]), []);
  const close = useCallback((key: number) => setSheets((list) => list.filter((sheet) => sheet.key !== key)), []);

  const act = useCallback<AppValue['act']>(
    async (work, said) => {
      let before: VaultData | undefined;
      let changes: readonly Change[] = [];
      try {
        await vault.update((current) => {
          before = current;
          changes = work(current);
          return changes;
        });
      } catch {
        toast(t.go.saveFailed);
        return false;
      }
      if (said) {
        const back = before && changes.length ? inverse(before, changes) : null;
        toast(said, back ? { label: t.go.undo, run: () => void vault.commit(back).then(() => toast(t.go.undone), () => toast(t.go.saveFailed)) } : undefined);
      }
      return true;
    },
    [t],
  );
  const now = useCallback(() => ({ today, now: Date.now() }), [today]);

  const value = useMemo(() => ({ data, summary, today, sheets, open, close, act, now }), [data, summary, today, sheets, open, close, act, now]);
  return <Context value={value}>{children}</Context>;
}
