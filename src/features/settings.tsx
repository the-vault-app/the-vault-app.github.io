import { BellRing, CalendarHeart, Download, FileUp, Fingerprint, FolderClock, HandCoins, Hourglass, KeyRound, Languages, Lock, Moon, Plus, RefreshCw, RotateCcw, ShieldCheck, Sun, Tags, Target, Trash2, Vibrate, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { version } from '../../package.json';
import { useApp } from '../app/context';
import { pickBankFiles } from '../app/files';
import { useInstall } from '../app/install';
import { useLang } from '../app/lang';
import { accountName, categoryName } from '../app/names';
import { setPrefs, usePrefs } from '../app/prefs';
import { toast } from '../app/toast';
import { updateNow, useUpdateReady } from '../app/update';
import { lockNow, useVault, vault } from '../app/vault';
import { ALERT_KINDS } from '../core/alerts';
import { todayISO } from '../core/dates';
import { perHour } from '../core/worth';
import { Disc, Row, Section, Segmented, SwitchRow, Tile } from '../ui/bits';
import { ACCOUNT_ICONS } from '../ui/icons';

export function Settings() {
  const { t } = useLang();
  const update = useUpdateReady();
  return (
    <>
      <header className="top">
        <h1>{t.settings.title}</h1>
      </header>
      {update && (
        <Tile className="rows">
          <Row icon={<Disc icon={RefreshCw} tone="gold" />} title={t.go.update} value={<span className="in">{t.go.updateNow}</span>} onClick={updateNow} />
        </Tile>
      )}
      <Money />
      <Habits />
      <Accounts />
      <Statements />
      <Backups />
      <Security />
      <Look />
      <About />
    </>
  );
}

function Money() {
  const { summary, open } = useApp();
  const { t, dollars, date } = useLang();
  const { mode, pay, target } = summary.settings;
  return (
    <Section title={t.settings.money}>
      <Tile className="rows">
        <Row icon={<Disc icon={Target} />} title={t.settings.plan} sub={mode === 'pay' && pay ? t.settings.planPay(dollars(pay.cents)) : t.settings.planSavings(date(target, 'year'))} chevron onClick={() => open({ sheet: 'plan' })} />
        <Row icon={<Disc icon={Wallet} />} title={t.settings.checkBalances} chevron onClick={() => open({ sheet: summary.accounts.length ? 'balances' : 'start' })} />
        <Row icon={<Disc icon={Tags} />} title={t.settings.categories} chevron onClick={() => open({ sheet: 'categories' })} />
      </Tile>
    </Section>
  );
}

function Habits() {
  const { data, summary, open } = useApp();
  const { t, money } = useLang();
  const { settings } = summary;
  const hour = perHour(settings);
  return (
    <Section title={t.settings.habits}>
      <Tile className="rows">
        <Row icon={<Disc icon={Hourglass} />} title={t.worth.title} sub={settings.worthOff ? t.worth.off : hour ? t.worth.byHour(money(Math.round(hour))) : t.worth.byShare} chevron onClick={() => open({ sheet: 'worth' })} />
        <Row icon={<Disc icon={CalendarHeart} />} title={t.free.title} sub={settings.noSpend ? settings.noSpend.categories.map((id) => categoryName(data, id, t)).join(', ') : t.free.off} chevron onClick={() => open({ sheet: 'free' })} />
        <Row icon={<Disc icon={BellRing} />} title={t.alerts.title} sub={t.alerts.on(ALERT_KINDS.length - (settings.alertsOff?.length ?? 0))} chevron onClick={() => open({ sheet: 'alerts' })} />
      </Tile>
    </Section>
  );
}

function Accounts() {
  const { summary, open } = useApp();
  const { t, money } = useLang();
  return (
    <Section title={t.settings.accounts}>
      <Tile className="rows">
        {summary.accounts.map(({ account, balance }) => {
          const debt = account.type === 'card' || account.type === 'loan';
          return (
            <Row
              key={account.id}
              icon={<Disc icon={ACCOUNT_ICONS[account.type]} />}
              title={accountName(account, t)}
              value={money(debt ? -balance : balance)}
              valueSub={debt && t.balances.owe}
              chevron
              onClick={() => open({ sheet: 'account', id: account.id })}
            />
          );
        })}
        <Row icon={<Disc icon={Plus} tone="gold" />} title={t.settings.addAccount} onClick={() => open({ sheet: 'account' })} />
        <Row icon={<Disc icon={HandCoins} tone="gold" />} title={t.settings.addLoan} onClick={() => open({ sheet: 'loan' })} />
      </Tile>
    </Section>
  );
}

function Statements() {
  const { data, open } = useApp();
  const { t } = useLang();
  return (
    <Section title={t.settings.statements}>
      <Tile className="rows">
        <Row icon={<Disc icon={FileUp} />} title={t.settings.addStatement} chevron onClick={() => void pickBankFiles(open)} />
        <Row icon={<Disc icon={FolderClock} />} title={t.settings.history} value={<span className="soft">{data.import.size}</span>} chevron onClick={() => open({ sheet: 'history' })} />
      </Tile>
    </Section>
  );
}

function Backups() {
  const { summary, today, open } = useApp();
  const { t, near } = useLang();
  const { lastBackupAt } = summary.settings;
  return (
    <Section title={t.settings.backup}>
      <Tile className="rows">
        <Row
          icon={<Disc icon={ShieldCheck} />}
          title={t.settings.makeBackup}
          sub={lastBackupAt ? t.settings.lastBackup(near(todayISO(new Date(lastBackupAt)), today, 'on')) : t.settings.noBackup}
          chevron
          onClick={() => open({ sheet: 'backup' })}
        />
        <Row icon={<Disc icon={RotateCcw} />} title={t.settings.restore} chevron onClick={() => open({ sheet: 'restore' })} />
      </Tile>
    </Section>
  );
}

function Security() {
  const { open } = useApp();
  const { t } = useLang();
  const { lockAfter } = usePrefs();
  const { fingerprint } = useVault();
  const [supported, setSupported] = useState(true);
  useEffect(() => void vault.fingerprintSupported().then(setSupported), []);
  const impossible = !supported && !fingerprint;
  return (
    <Section title={t.settings.security}>
      <Tile className="rows">
        <SwitchRow
          icon={<Disc icon={Fingerprint} />}
          title={t.settings.fingerprint}
          sub={impossible && t.settings.fingerprintNo}
          on={fingerprint}
          disabled={impossible}
          onChange={(on) => (on ? open({ sheet: 'fingerprint' }) : void vault.removeFingerprint().then(() => toast(t.fingerprint.removed), () => toast(t.go.failed)))}
        />
        <Row icon={<Disc icon={KeyRound} />} title={t.settings.changePin} chevron onClick={() => open({ sheet: 'pin' })} />
        <Row icon={<Disc icon={Lock} />} title={t.settings.lockNow} onClick={lockNow} />
        <div className="choose">
          <p>{t.settings.lockAfter}</p>
          <Segmented
            label={t.settings.lockAfter}
            value={lockAfter}
            options={[
              { value: 0, label: t.settings.lock0 },
              { value: 1, label: t.settings.lock1 },
              { value: 5, label: t.settings.lock5 },
            ]}
            onChange={(minutes) => setPrefs({ lockAfter: minutes })}
          />
        </div>
      </Tile>
    </Section>
  );
}

function Look() {
  const { t } = useLang();
  const { theme, lang, haptics } = usePrefs();
  const install = useInstall();
  return (
    <Section title={t.settings.look}>
      <Tile className="rows">
        <div className="choose side">
          <Disc icon={theme === 'dark' ? Moon : Sun} />
          <Segmented
            label={t.settings.theme}
            value={theme}
            options={[
              { value: 'dark', label: t.settings.dark },
              { value: 'light', label: t.settings.light },
            ]}
            onChange={(value) => setPrefs({ theme: value })}
          />
        </div>
        <div className="choose side">
          <Disc icon={Languages} />
          <Segmented
            label={t.settings.language}
            value={lang}
            options={[
              { value: 'fr', label: 'Français' },
              { value: 'en', label: 'English' },
            ]}
            onChange={(value) => setPrefs({ lang: value })}
          />
        </div>
        <SwitchRow icon={<Disc icon={Vibrate} />} title={t.settings.haptics} on={haptics} onChange={(on) => setPrefs({ haptics: on })} />
        {install && <Row icon={<Disc icon={Download} tone="gold" />} title={t.settings.install} chevron onClick={install} />}
      </Tile>
    </Section>
  );
}

function About() {
  const { open } = useApp();
  const { t } = useLang();
  return (
    <Section title={t.settings.about}>
      <Tile className="rows">
        <p className="about mute small">
          {t.settings.privacy}
          <br />
          {t.settings.version(version)}
        </p>
        <Row icon={<Disc icon={Trash2} tone="red" />} title={<span className="alert">{t.settings.erase}</span>} onClick={() => open({ sheet: 'erase' })} />
      </Tile>
    </Section>
  );
}
