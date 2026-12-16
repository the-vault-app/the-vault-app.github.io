import { Fingerprint } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLang } from '../app/lang';
import { holdLock, useVault, vault, wasLockedOnPurpose } from '../app/vault';
import { Button, IconButton } from '../ui/bits';
import { Logo } from '../ui/Logo';
import { PinPad } from '../ui/PinPad';
import { Sheet, useClose } from '../ui/Sheet';
import { EraseSheet } from './erase';
import { clock, useRefusal } from './pin';
import { RestoreSheet } from './restore';

function useSecondsLeft(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= until) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function Lock() {
  const { t } = useLang();
  const { fingerprint } = useVault();
  const refusal = useRefusal();
  const [until, setUntil] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'forgot' | 'restore' | 'erase' | null>(null);
  const seconds = useSecondsLeft(until);
  useEffect(() => void vault.waitUntil().then(setUntil), []);

  const asking = useRef(false);
  const openWithFingerprint = async (asked: boolean) => {
    if (asking.current) return;
    asking.current = true;
    const release = holdLock();
    const opened = await vault.unlockWithFingerprint().catch(() => false);
    release();
    asking.current = false;
    // You closed the window that opened by itself: you want to type your PIN. Nothing to explain.
    if (!opened && asked) setNotice(t.pin.fingerprintFailed);
  };

  // Asks by itself, once each time you come back to the app.
  const asked = useRef(wasLockedOnPurpose());
  const ask = useEffectEvent(() => {
    if (document.visibilityState === 'hidden') asked.current = false;
    else if (fingerprint && !asked.current && !sheet) {
      asked.current = true;
      void openWithFingerprint(false);
    }
  });
  useEffect(() => {
    const listen = () => ask();
    listen();
    document.addEventListener('visibilitychange', listen);
    return () => document.removeEventListener('visibilitychange', listen);
  }, []);

  return (
    <main className="gate">
      <Logo size={64} />
      <PinPad
        title={t.pin.enter}
        notice={seconds ? t.pin.wait(clock(seconds)) : notice}
        disabled={seconds > 0 || sheet !== null}
        corner={fingerprint && <IconButton className="key bare" icon={Fingerprint} size={32} label={t.pin.fingerprint} onClick={() => void openWithFingerprint(true)} />}
        onDone={async (pin) => {
          setNotice(null);
          const result = await vault.unlockWithPin(pin);
          if (!result.ok && result.reason === 'wait') setUntil(result.until);
          return refusal(result);
        }}
      />
      <Button kind="plain" small onClick={() => setSheet('forgot')}>
        {t.pin.forgot}
      </Button>
      {sheet === 'forgot' && <Forgot onClose={(next) => setSheet(next)} />}
      {sheet === 'restore' && <RestoreSheet onClose={() => setSheet(null)} />}
      {sheet === 'erase' && <EraseSheet onClose={() => setSheet(null)} />}
    </main>
  );
}

function Forgot({ onClose }: { onClose: (next: 'restore' | 'erase' | null) => void }) {
  const { t } = useLang();
  const { fingerprint } = useVault();
  const next = useRef<'restore' | 'erase' | null>(null);
  return (
    <Sheet title={t.pin.forgotTitle} onClose={() => onClose(next.current)}>
      <p className="mute">{t.pin.forgotText}</p>
      {fingerprint && <p className="mute">{t.pin.forgotFingerprint}</p>}
      <ForgotChoices onPick={(choice) => (next.current = choice)} />
    </Sheet>
  );
}

function ForgotChoices({ onPick }: { onPick: (choice: 'restore' | 'erase') => void }) {
  const { t } = useLang();
  const close = useClose();
  const pick = (choice: 'restore' | 'erase') => () => {
    onPick(choice);
    close();
  };
  return (
    <div className="stack">
      <Button onClick={pick('restore')}>{t.pin.forgotRestore}</Button>
      <Button kind="danger" onClick={pick('erase')}>
        {t.pin.forgotErase}
      </Button>
    </div>
  );
}
