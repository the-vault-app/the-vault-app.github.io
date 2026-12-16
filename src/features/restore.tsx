import { FileText } from 'lucide-react';
import { useState } from 'react';
import { pickBackup } from '../app/files';
import { useLang } from '../app/lang';
import { toast } from '../app/toast';
import { useVault, vault } from '../app/vault';
import { todayISO } from '../core/dates';
import { BackupError } from '../crypto/backup';
import type { Backup } from '../data/vault';
import { Button, Disc, Spinner, Tile } from '../ui/bits';
import { Fields, PasswordField } from '../ui/fields';
import { Sheet, useClose } from '../ui/Sheet';
import { ChoosePin } from './pin';

/** From Settings, the lock screen or the first start. Nothing is touched until the very last step. */
export function RestoreSheet({ onClose, onDone }: { onClose: () => void; onDone?: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.restore.title} onClose={onClose}>
      <Restore onDone={onDone} />
    </Sheet>
  );
}

function Restore({ onDone }: { onDone: (() => void) | undefined }) {
  const { t, date } = useLang();
  const close = useClose();
  const { status } = useVault();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<BackupError['reason'] | null>(null);
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState<Backup | null>(null);
  const [choosing, setChoosing] = useState(false);

  const choose = async () => {
    const picked = await pickBackup();
    if (!picked) return;
    setFile(picked);
    setProblem(null);
  };
  const open = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setBackup(await vault.readBackup(await file!.text(), password));
    } catch (error) {
      setProblem(error instanceof BackupError ? error.reason : 'damaged');
    }
    setBusy(false);
  };
  const replace = async (newPin?: string) => {
    setBusy(true);
    try {
      await vault.restore(backup!, newPin);
      toast(t.restore.done);
      onDone?.();
      close();
    } catch {
      setBusy(false);
      toast(t.go.saveFailed);
    }
  };

  if (backup && choosing) return <ChoosePin title={t.restore.newPin} onChosen={replace} />;
  if (backup) {
    return (
      <>
        <Tile className="ready">
          <Disc icon={FileText} tone="gold" />
          <p>{t.restore.found(backup.count, date(todayISO(new Date(backup.savedAt)), 'year'))}</p>
        </Tile>
        {status !== 'new' && <p className="note">{t.restore.replaces}</p>}
        <Button disabled={busy} onClick={() => (status === 'open' ? void replace() : setChoosing(true))}>
          {busy ? <Spinner label={t.restore.opening} /> : status === 'new' ? t.go.next : t.restore.confirm}
        </Button>
      </>
    );
  }
  if (!file) {
    return (
      <>
        {problem && <p className="note alert">{t.restore.problems[problem]}</p>}
        <Button onClick={() => void choose()}>{t.restore.choose}</Button>
      </>
    );
  }
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void open();
      }}
    >
      <Tile className="ready">
        <Disc icon={FileText} />
        <p>{file.name}</p>
        <Button kind="plain" small onClick={() => void choose()}>
          {t.restore.other}
        </Button>
      </Tile>
      <Fields>
        <PasswordField label={t.restore.password} value={password} onChange={setPassword} focus />
      </Fields>
      {problem && (
        <p className="note alert" role="alert">
          {t.restore.problems[problem]}
        </p>
      )}
      <Button type="submit" disabled={busy || !password}>
        {busy ? <Spinner label={t.restore.opening} /> : t.restore.open}
      </Button>
    </form>
  );
}
