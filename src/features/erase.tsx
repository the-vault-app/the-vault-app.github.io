import { useState } from 'react';
import { useLang } from '../app/lang';
import { toast } from '../app/toast';
import { vault } from '../app/vault';
import { Button } from '../ui/bits';
import { Fields, TextField } from '../ui/fields';
import { Sheet } from '../ui/Sheet';

export function EraseSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  const [typed, setTyped] = useState('');
  const sure = typed.trim().toUpperCase() === t.erase.word;
  return (
    <Sheet
      title={t.erase.title}
      onClose={onClose}
      footer={
        <Button kind="danger" disabled={!sure} onClick={() => void vault.erase().catch(() => toast(t.go.failed))}>
          {t.erase.button}
        </Button>
      }
    >
      <p className="mute">{t.erase.text}</p>
      <Fields>
        <TextField label={t.erase.type(t.erase.word)} value={typed} onChange={setTyped} autoCapitalize="characters" focus />
      </Fields>
    </Sheet>
  );
}
