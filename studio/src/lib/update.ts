// A phone can keep the app open for days, still running the old version. Each
// time she comes back to it, this looks for a new version and moves to it, but
// only on the first screen with no conversation showing, so nothing is lost.

export const safeToReload = (path: string, busy: boolean) => path === '/' && !busy;

export function keepUpToDate() {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  // On the very first visit there is no old version to move on from.
  let old = Boolean(sw.controller);
  let waiting = false;
  const move = () => {
    if (waiting && safeToReload(location.pathname, Boolean(document.querySelector('.ask-chat, .ask-plan')))) { waiting = false; location.reload(); }
  };
  sw.addEventListener('controllerchange', () => {
    if (!old) { old = true; return; }
    if (waiting) return;
    waiting = true;
    move();
    setInterval(move, 3000);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void sw.getRegistration().then((r) => r?.update()).catch(() => { /* offline: next time */ });
  });
}
