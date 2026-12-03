import type { LiveSosAlert } from '../types/auth';

export const buildSosAlertKey = (alert: Pick<LiveSosAlert, 'eventId' | 'recipientId'>): string =>
  `${alert.eventId}:${alert.recipientId}`;

/**
 * Insert or update an incoming SOS alert without creating duplicate entries or sound triggers.
 */
export function mergeIncomingSosAlert(
  existing: LiveSosAlert[],
  incoming: LiveSosAlert
): LiveSosAlert[] {
  const key = buildSosAlertKey(incoming);
  const idx = existing.findIndex((item) => buildSosAlertKey(item) === key);
  if (idx === -1) {
    return [incoming, ...existing];
  }
  const next = existing.slice();
  next[idx] = { ...existing[idx], ...incoming };
  return next;
}

/**
 * Replace pending SOS alerts with the latest server snapshot while updating matching records
 * with fresh ackTokens and pruning cleared/acknowledged alerts.
 */
export function syncPendingSosAlerts(
  existing: LiveSosAlert[],
  fetched: LiveSosAlert[]
): LiveSosAlert[] {
  const existingByKey = new Map(existing.map((item) => [buildSosAlertKey(item), item]));
  return fetched.map((fresh) => {
    const prev = existingByKey.get(buildSosAlertKey(fresh));
    return prev ? { ...prev, ...fresh } : fresh;
  });
}

/**
 * Prevent double-modal & double-siren overlap on the dedicated token acknowledgement route.
 */
export function shouldRenderGlobalSosModal(pathname: string, pendingAlertCount: number): boolean {
  return pendingAlertCount > 0 && pathname !== '/emergency-ack';
}

/**
 * Remove cleared/acknowledged/resolved SOS alerts cleanly.
 */
export function removeClearedSosAlerts(
  existing: LiveSosAlert[],
  target: { eventId: string; recipientId?: string }
): LiveSosAlert[] {
  return existing.filter((item) => {
    if (item.eventId !== target.eventId) return true;
    if (target.recipientId && item.recipientId !== target.recipientId) return true;
    return false;
  });
}

export function playSosSirenPulse(ctx: AudioContext): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(780, now);
  osc.frequency.linearRampToValueAtTime(1040, now + 0.35);
  osc.frequency.linearRampToValueAtTime(780, now + 0.7);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.28, now + 0.05);
  gain.gain.setValueAtTime(0.28, now + 0.65);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.76);
}

/**
 * Convert a base64url VAPID public key into a Uint8Array for pushManager.subscribe().
 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
