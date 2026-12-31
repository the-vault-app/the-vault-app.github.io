import { CalendarDays, ChartPie, House, List, type LucideIcon, Plus } from 'lucide-react';
import { type ComponentType, useEffect, useLayoutEffect } from 'react';
import { AccountSheet, LoanSheet } from '../features/accounts';
import { Activity, LinesSheet } from '../features/activity';
import { BackupSheet } from '../features/backup';
import { BalancesSheet } from '../features/balances';
import { Bills, BillSheet } from '../features/bills';
import { Budgets, BudgetSheet } from '../features/budgets';
import { CategoriesSheet } from '../features/categories';
import { EraseSheet } from '../features/erase';
import { GoalBuySheet, GoalMoveSheet, GoalPlaceSheet, GoalSheet } from '../features/goal';
import { Home } from '../features/home';
import { FreeSheet } from '../features/free';
import { AlertsSheet } from '../features/habits';
import { FetchSheet, HistorySheet, ImportSheet } from '../features/import';
import { LastsSheet, WhySheet } from '../features/numbers';
import { ChangePinSheet, FingerprintSheet } from '../features/pin';
import { PlanSheet } from '../features/plan';
import { QuickSheet } from '../features/quick';
import { DebtSheet } from '../features/debts';
import { RepeatSheet } from '../features/repeats';
import { RestoreSheet } from '../features/restore';
import { Settings } from '../features/settings';
import { SplitSheet } from '../features/split';
import { StartSheet } from '../features/start';
import { TxSheet } from '../features/tx';
import { WishSheet } from '../features/wishes';
import { WorthSheet } from '../features/worth';
import { cx } from '../ui/bits';
import { type OpenSheet, useApp } from './context';
import { takeWaiting } from './files';
import { keepData } from './install';
import { useLang } from './lang';
import { buzz } from './prefs';
import { go, type Route, useRoute } from './router';

const SCREENS: Record<Route, ComponentType> = { home: Home, activity: Activity, budgets: Budgets, bills: Bills, settings: Settings };

export function Shell() {
  const route = useRoute();
  const { sheets, open, close } = useApp();
  const Screen = SCREENS[route];
  useLayoutEffect(() => void scrollTo(0, 0), [route]);
  useEffect(() => void keepData(), []);
  useEffect(() => {
    const files = takeWaiting();
    if (files.length) open({ sheet: 'import', files });
  }, [open]);
  return (
    <>
      <main key={route} className="screen">
        <Screen />
      </main>
      <Tabs route={route} />
      {sheets.map((sheet) => (
        <AnySheet key={sheet.key} request={sheet} onClose={() => close(sheet.key)} />
      ))}
    </>
  );
}

function Tabs({ route }: { route: Route }) {
  const { open } = useApp();
  const { t } = useLang();
  const tab = (to: Route, Icon: LucideIcon, label: string) => (
    <button
      type="button"
      className={cx('tab', route === to && 'on')}
      aria-current={route === to ? 'page' : undefined}
      onClick={() => {
        buzz();
        if (route === to) scrollTo({ top: 0, behavior: 'smooth' });
        else go(to);
      }}
    >
      <Icon size={23} strokeWidth={1.9} aria-hidden />
      {label}
    </button>
  );
  return (
    <nav className="tabs" aria-label={t.tabs.main}>
      {tab('home', House, t.tabs.home)}
      {tab('activity', List, t.tabs.activity)}
      <button
        type="button"
        className="plus"
        aria-label={t.tabs.add}
        onClick={() => {
          buzz(12);
          open({ sheet: 'quick' });
        }}
      >
        <Plus size={30} strokeWidth={2.1} aria-hidden />
      </button>
      {tab('budgets', ChartPie, t.tabs.budgets)}
      {tab('bills', CalendarDays, t.tabs.bills)}
    </nav>
  );
}

function AnySheet({ request, onClose }: { request: OpenSheet; onClose: () => void }) {
  switch (request.sheet) {
    case 'quick':
      return <QuickSheet wish={request.wish} onClose={onClose} />;
    case 'import':
      return <ImportSheet files={request.files} onClose={onClose} />;
    case 'fetch':
      return <FetchSheet onClose={onClose} />;
    case 'history':
      return <HistorySheet onClose={onClose} />;
    case 'balances':
      return <BalancesSheet onClose={onClose} />;
    case 'start':
      return <StartSheet onClose={onClose} />;
    case 'why':
      return <WhySheet onClose={onClose} />;
    case 'lasts':
      return <LastsSheet onClose={onClose} />;
    case 'split':
      return <SplitSheet onClose={onClose} />;
    case 'goal':
      return <GoalSheet id={request.id} wish={request.wish} onClose={onClose} />;
    case 'goal-move':
      return <GoalMoveSheet id={request.id} way={request.way} onClose={onClose} />;
    case 'goal-place':
      return <GoalPlaceSheet id={request.id} place={request.place} onClose={onClose} />;
    case 'goal-buy':
      return <GoalBuySheet id={request.id} onClose={onClose} />;
    case 'plan':
      return <PlanSheet mode={request.mode} onClose={onClose} />;
    case 'tx':
      return <TxSheet id={request.id} onClose={onClose} />;
    case 'lines':
      return <LinesSheet title={request.title} ids={request.ids} onClose={onClose} />;
    case 'wish':
      return <WishSheet id={request.id} draft={request.draft} onClose={onClose} />;
    case 'worth':
      return <WorthSheet onClose={onClose} />;
    case 'free':
      return <FreeSheet onClose={onClose} />;
    case 'alerts':
      return <AlertsSheet onClose={onClose} />;
    case 'budget':
      return <BudgetSheet categoryId={request.categoryId} onClose={onClose} />;
    case 'bill':
      return <BillSheet id={request.id} due={request.due} paid={request.paid} onClose={onClose} />;
    case 'repeat':
      return <RepeatSheet id={request.id} found={request.found} draft={request.draft} onClose={onClose} />;
    case 'debt':
      return <DebtSheet id={request.id} onClose={onClose} />;
    case 'account':
      return <AccountSheet id={request.id} onClose={onClose} />;
    case 'loan':
      return <LoanSheet onClose={onClose} />;
    case 'categories':
      return <CategoriesSheet onClose={onClose} />;
    case 'pin':
      return <ChangePinSheet onClose={onClose} />;
    case 'fingerprint':
      return <FingerprintSheet onClose={onClose} />;
    case 'backup':
      return <BackupSheet onClose={onClose} />;
    case 'restore':
      return <RestoreSheet onClose={onClose} />;
    case 'erase':
      return <EraseSheet onClose={onClose} />;
  }
}
