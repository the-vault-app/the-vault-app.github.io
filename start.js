// Runs before the app. When an update comes in while the page is loading, the files it asks for are gone and nothing would show up.
// Starting over brings the new version. Only once a minute, so a real problem never makes it go round in circles.
addEventListener(
  'error',
  ({ target }) => {
    if (!(target instanceof HTMLScriptElement) && !(target instanceof HTMLLinkElement && target.rel === 'stylesheet')) return;
    if (Date.now() - Number(sessionStorage.getItem('vault-restart')) < 60_000) return;
    sessionStorage.setItem('vault-restart', String(Date.now()));
    location.reload();
  },
  true,
);
