import { useSyncExternalStore } from 'react';

// Chrome says once, early, that the app can be installed. Keep that offer so the
// Install button can use it whenever it is tapped.
interface InstallOffer extends Event { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let offer: InstallOffer | null = null;
let installed = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e as InstallOffer; changed(); });
  window.addEventListener('appinstalled', () => { offer = null; installed = true; changed(); });
}

/** Hidden once it is installed or open as an app; otherwise shown on Android, or wherever Chrome offers to install. */
export const showInstall = (s: { asApp: boolean; installed: boolean; offered: boolean; userAgent: string }) =>
  !s.asApp && !s.installed && (s.offered || /android/i.test(s.userAgent));

const visible = () => showInstall({
  asApp: window.matchMedia('(display-mode: standalone)').matches,
  installed,
  offered: offer !== null,
  userAgent: navigator.userAgent,
});

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useInstallVisible = () => useSyncExternalStore(subscribe, visible);

/** Opens Chrome's own install box. False when Chrome has not offered one, so the steps are shown instead. */
export async function install(): Promise<boolean> {
  if (!offer) return false;
  const o = offer;
  offer = null; // an offer works only once
  await o.prompt();
  if ((await o.userChoice).outcome === 'accepted') installed = true;
  changed();
  return true;
}
