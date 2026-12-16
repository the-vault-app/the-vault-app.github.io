import { Fingerprint } from 'lucide-react';
import { useState } from 'react';
import { useLang } from '../app/lang';
import { toast } from '../app/toast';
import { useHoldLock, vault } from '../app/vault';
import { isEasyPin } from '../core/pin';
import type { Unlock } from '../data/vault';
import { PinPad } from '../ui/PinPad';
import { Sheet, useClose } from '../ui/Sheet';

/** Asks for a new PIN twice. */
export function ChoosePin({ title, onChosen }: { title?: string; onChosen: (pin: string) => Promise<void> }) {
  const { t } = useLang();
  const [first, setFirst] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const choose = async (pin: string) => {
    setNotice(null);
    if (isEasyPin(pin)) return t.pin.easy;
    setFirst(pin);
    return null;
  };
  const repeat = async (pin: string) => {
    if (pin === first) {
      await onChosen(pin);
      return null;
    }
    setFirst(null);
    setNotice(t.pin.mismatch);
    return null;
  };
  return first ? (
    <PinPad key="again" title={t.pin.again} onDone={repeat} />
  ) : (
    <PinPad key="choose" title={title ?? t.pin.choose} text={t.pin.chooseText} notice={notice} onDone={choose} />
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** What to say when the PIN was refused. */
export function useRefusal() {
  const { t } = useLang();
  return (result: Unlock): string | null => {
    if (result.ok) return null;
    return result.reason === 'wrong' ? t.pin.wrong(result.left) : t.pin.wait(clock(Math.ceil((result.until - Date.now()) / 1000)));
  };
}
export { clock };

export function ChangePinSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.settings.changePin} onClose={onClose}>
      <ChangePin />
    </Sheet>
  );
}

function ChangePin() {
  const { t } = useLang();
  const close = useClose();
  const refusal = useRefusal();
  const [current, setCurrent] = useState<string | null>(null);
  if (current) {
    return (
      <ChoosePin
        onChosen={async (next) => {
          const result = await vault.changePin(current, next);
          toast(refusal(result) ?? t.pin.changed);
          close();
        }}
      />
    );
  }
  return (
    <PinPad
      title={t.pin.current}
      onDone={async (pin) => {
        const result = await vault.testPin(pin);
        if (result.ok) setCurrent(pin);
        return refusal(result);
      }}
    />
  );
}

export function FingerprintSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.settings.fingerprint} onClose={onClose}>
      <TurnOnFingerprint />
    </Sheet>
  );
}

function TurnOnFingerprint() {
  const { t } = useLang();
  const close = useClose();
  useHoldLock();
  return (
    <PinPad
      title={t.pin.confirm}
      text={t.fingerprint.text}
      corner={<Fingerprint className="mute" size={30} strokeWidth={1.5} aria-hidden />}
      onDone={async (pin) => {
        const result = await vault.addFingerprint(pin);
        if (result === 'wrong-pin') return t.pin.wrongPlain;
        toast({ added: t.fingerprint.added, cancelled: t.fingerprint.cancelled, 'not-supported': t.fingerprint.notSupported }[result]);
        close();
        return null;
      }}
    />
  );
}
