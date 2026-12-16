import { Download, Share2 } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { toast } from '../app/toast';
import { holdLock, vault } from '../app/vault';
import { changeSettings } from '../data/actions';
import { Button, Disc, Spinner, Tile } from '../ui/bits';
import { Fields, PasswordField } from '../ui/fields';
import { Sheet } from '../ui/Sheet';

const SHORTEST = 8;

const sizeText = (bytes: number, lang: 'en' | 'fr') => {
  const unit = lang === 'fr' ? ['Ko', 'Mo'] : ['KB', 'MB'];
  const big = bytes >= 1024 * 1024;
  return `${(bytes / (big ? 1024 * 1024 : 1024)).toLocaleString(`${lang}-CA`, { maximumFractionDigits: 1 })} ${unit[Number(big)]}`;
};

export function BackupSheet({ onClose }: { onClose: () => void }) {
  const { act, today } = useApp();
  const { t, lang } = useLang();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState<'short' | 'mismatch' | null>(null);
  const [file, setFile] = useState<File | 'making' | null>(null);

  const make = async () => {
    if (password.length < SHORTEST) return setProblem('short');
    if (password !== again) return setProblem('mismatch');
    setProblem(null);
    setFile('making');
    try {
      setFile(new File([await vault.exportBackup(password)], `vault-backup-${today}.txt`, { type: 'text/plain' }));
    } catch {
      setFile(null);
      toast(t.go.saveFailed);
    }
  };
  const kept = () => act((data) => changeSettings(data, { lastBackupAt: Date.now() }, today));

  const save = (ready: File) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(ready);
    link.download = ready.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    toast(t.backup.saved);
    void kept();
  };
  const share = async (ready: File) => {
    const release = holdLock();
    try {
      await navigator.share({ files: [ready], title: ready.name });
      void kept();
    } catch {
      // You closed the share window: the file is still here to try again.
    } finally {
      release();
    }
  };

  if (file instanceof File) {
    return (
      <Sheet
        title={t.backup.ready}
        onClose={onClose}
        footer={
          <>
            <Button onClick={() => save(file)}>
              <Download size={19} aria-hidden />
              {t.backup.save}
            </Button>
            {navigator.canShare?.({ files: [file] }) && (
              <Button kind="glass" onClick={() => void share(file)}>
                <Share2 size={18} aria-hidden />
                {t.backup.share}
              </Button>
            )}
          </>
        }
      >
        <Tile className="ready">
          <Disc icon={Download} tone="gold" />
          <p>{t.backup.readyText(file.name, sizeText(file.size, lang))}</p>
        </Tile>
        <p className="note">{t.backup.text}</p>
      </Sheet>
    );
  }
  return (
    <Sheet
      title={t.backup.title}
      onClose={onClose}
      footer={
        <Button disabled={file === 'making' || !password} onClick={() => void make()}>
          {file === 'making' ? <Spinner label={t.backup.making} /> : t.backup.make}
        </Button>
      }
    >
      <p className="mute">{t.backup.text}</p>
      <Fields>
        <PasswordField label={t.backup.password} value={password} onChange={setPassword} error={problem === 'short' && t.backup.short} fresh focus />
        <PasswordField label={t.backup.again} value={again} onChange={setAgain} error={problem === 'mismatch' && t.backup.mismatch} fresh />
      </Fields>
      <p className="note">{t.backup.rule}</p>
    </Sheet>
  );
}
