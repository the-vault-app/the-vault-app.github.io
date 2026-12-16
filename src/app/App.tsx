import { useEffect, useState } from 'react';
import { Lock } from '../features/lock';
import { Setup } from '../features/setup';
import { Logo } from '../ui/Logo';
import { Toaster } from '../ui/Toaster';
import { AppProvider } from './context';
import { useLang } from './lang';
import { Shell } from './Shell';
import { useVault, vault } from './vault';

export function App() {
  const [broken, setBroken] = useState(false);
  useEffect(() => void vault.init().catch(() => setBroken(true)), []);
  return (
    <>
      {broken ? <Broken /> : <Inside />}
      <Toaster />
    </>
  );
}

function Inside() {
  const { status, data } = useVault();
  // Choosing a PIN opens the vault, but the setup isn't over yet.
  const [settingUp, setSettingUp] = useState(false);
  if (status === 'new' && !settingUp) setSettingUp(true);
  if (status === 'locked' && settingUp) setSettingUp(false);

  if (status === 'loading') return null;
  if (settingUp || status === 'new') return <Setup onDone={() => setSettingUp(false)} />;
  if (!data) return <Lock />;
  return (
    <AppProvider data={data}>
      <Shell />
    </AppProvider>
  );
}

function Broken() {
  const { t } = useLang();
  return (
    <main className="gate">
      <Logo size={72} />
      <p className="mute">{t.go.noStorage}</p>
    </main>
  );
}
