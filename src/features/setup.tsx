import { Download, Fingerprint } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useInstall } from '../app/install';
import { useLang } from '../app/lang';
import { setPrefs } from '../app/prefs';
import { toast } from '../app/toast';
import { useToday } from '../app/today';
import { useHoldLock, useVault, vault } from '../app/vault';
import { freshSettings } from '../core/settings';
import { startWith } from '../data/actions';
import { emptyData, put } from '../data/model';
import { Button, Segmented, Spinner } from '../ui/bits';
import { Logo } from '../ui/Logo';
import { ChoosePin } from './pin';
import { usePlanForm } from './plan';
import { RestoreSheet } from './restore';
import { useMoneyForm } from './start';

type Step = 'welcome' | 'pin' | 'fingerprint' | 'money' | 'plan';

/** The first start: PIN, fingerprint, what you have, and whether pay is coming in. */
export function Setup({ onDone }: { onDone: () => void }) {
  const today = useToday();
  const [step, setStep] = useState<Step>('welcome');
  const [canFingerprint, setCanFingerprint] = useState(false);
  const pin = useRef('');
  useHoldLock();
  useEffect(() => void vault.fingerprintSupported().then(setCanFingerprint), []);
  useEffect(() => void scrollTo(0, 0), [step]);

  const steps: Step[] = ['pin', ...(canFingerprint ? (['fingerprint'] as const) : []), 'money', 'plan'];
  const place = { n: steps.indexOf(step) + 1, of: steps.length };
  const createWith = async (chosen: string) => {
    await vault.create(chosen, [put('settings', freshSettings(today, Date.now()))]);
    // The browser may clear websites it thinks nobody needs. This asks it to keep this one.
    void navigator.storage?.persist?.();
    pin.current = canFingerprint ? chosen : '';
    setStep(canFingerprint ? 'fingerprint' : 'money');
  };

  if (step === 'welcome') return <Welcome onBegin={() => setStep('pin')} onDone={onDone} />;
  if (step === 'pin') {
    return (
      <Page {...place} center>
        <ChoosePin onChosen={createWith} />
      </Page>
    );
  }
  if (step === 'fingerprint') {
    return (
      <AddFingerprint
        {...place}
        pin={pin.current}
        onNext={() => {
          pin.current = '';
          setStep('money');
        }}
      />
    );
  }
  if (step === 'money') return <Money {...place} onNext={() => setStep('plan')} />;
  return <Plan {...place} onDone={onDone} />;
}

interface Place {
  n: number;
  of: number;
}

function Page({ n, of, title, text, center, footer, children }: Place & { title?: string; text?: string; center?: boolean; footer?: ReactNode; children: ReactNode }) {
  const { t } = useLang();
  return (
    <main className={center ? 'gate' : 'setup'} key={n}>
      <p className="mute small">{t.setup.step(n, of)}</p>
      {title && <h1>{title}</h1>}
      {text && <p className="mute">{text}</p>}
      {children}
      {footer && <div className="setup-foot">{footer}</div>}
    </main>
  );
}

function Welcome({ onBegin, onDone }: { onBegin: () => void; onDone: () => void }) {
  const { t, lang } = useLang();
  const install = useInstall();
  const [restoring, setRestoring] = useState(false);
  return (
    <main className="gate welcome">
      <div className="brand">
        <Logo size={104} />
        <h1>The Vault</h1>
        <p className="mute">{t.setup.tagline}</p>
      </div>
      <div className="stack">
        <Segmented
          label={t.settings.language}
          value={lang}
          options={[
            { value: 'fr', label: 'Français' },
            { value: 'en', label: 'English' },
          ]}
          onChange={(value) => setPrefs({ lang: value })}
        />
        {install && (
          <Button kind="glass" onClick={install}>
            <Download size={18} aria-hidden />
            {t.setup.install}
          </Button>
        )}
        <Button onClick={onBegin}>{t.setup.begin}</Button>
        <Button kind="plain" onClick={() => setRestoring(true)}>
          {t.setup.haveBackup}
        </Button>
      </div>
      {restoring && <RestoreSheet onClose={() => setRestoring(false)} onDone={onDone} />}
    </main>
  );
}

function AddFingerprint({ pin, onNext, ...place }: Place & { pin: string; onNext: () => void }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    const result = await vault.addFingerprint(pin).catch(() => 'cancelled' as const);
    setBusy(false);
    if (result === 'added') toast(t.fingerprint.added);
    else toast(result === 'not-supported' ? t.fingerprint.notSupported : t.fingerprint.cancelled);
    onNext();
  };
  return (
    <Page {...place} center>
      <div className="brand">
        <span className="halo">
          <Fingerprint size={76} strokeWidth={1.15} aria-hidden />
        </span>
        <h1>{t.fingerprint.title}</h1>
        <p className="mute">{t.fingerprint.text}</p>
      </div>
      <div className="stack">
        <Button disabled={busy} onClick={() => void add()}>
          {busy ? <Spinner label={t.pin.checking} /> : t.fingerprint.on}
        </Button>
        <Button kind="plain" disabled={busy} onClick={onNext}>
          {t.go.notNow}
        </Button>
      </div>
    </Page>
  );
}

function Money({ onNext, ...place }: Place & { onNext: () => void }) {
  const { t } = useLang();
  const today = useToday();
  const { rows, fields } = useMoneyForm(today);
  const save = async () => {
    try {
      await vault.update((data) => startWith(data, rows, { today, now: Date.now() }));
      onNext();
    } catch {
      toast(t.go.saveFailed);
    }
  };
  return (
    <Page
      {...place}
      title={t.setup.moneyTitle}
      text={t.setup.moneyText}
      footer={
        rows.length ? (
          <Button onClick={() => void save()}>{t.go.next}</Button>
        ) : (
          <Button kind="glass" onClick={onNext}>
            {t.setup.skip}
          </Button>
        )
      }
    >
      {fields}
    </Page>
  );
}

function Plan({ onDone, ...place }: Place & { onDone: () => void }) {
  const { t } = useLang();
  const today = useToday();
  const { data } = useVault();
  const { fields, missing, changes } = usePlanForm(data ?? emptyData(), today);
  const save = async () => {
    try {
      await vault.update(changes);
      onDone();
    } catch {
      toast(t.go.saveFailed);
    }
  };
  return (
    <Page
      {...place}
      title={t.setup.planTitle}
      footer={
        <Button disabled={missing} onClick={() => void save()}>
          {t.setup.finish}
        </Button>
      }
    >
      {fields}
    </Page>
  );
}
