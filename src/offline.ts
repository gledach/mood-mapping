/**
 * Offline mode is opt-in. Registering the service worker stores the app shell and the last snapshot in this
 * browser's Cache Storage, which counts as storing information on the device (TDDDG §25), so we only do it
 * when the visitor asks (Privacy tab) or has installed the app (standalone display mode). No ID is ever stored.
 */
export type OfflineState = "unsupported" | "off" | "on";

export function offlineSupported(): boolean {
  return "serviceWorker" in navigator && window.isSecureContext;
}

export async function offlineStatus(): Promise<OfflineState> {
  if (!offlineSupported()) return "unsupported";
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? "on" : "off";
}

export async function enableOffline(): Promise<boolean> {
  if (!offlineSupported()) return false;
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return true;
}

export async function disableOffline(): Promise<void> {
  if (!offlineSupported()) return;
  const regs = await navigator.serviceWorker.getRegistrations();
  await Promise.all(regs.map((r) => r.unregister()));
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith("mm-")).map((k) => caches.delete(k)));
}

/** Installed PWAs (launched from the home screen) get offline mode automatically. */
export function autoEnableIfInstalled(): void {
  if (offlineSupported() && window.matchMedia("(display-mode: standalone)").matches) void enableOffline().catch(() => {});
}
