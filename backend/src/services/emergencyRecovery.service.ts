import { sanitizeDbErrorMessage } from '../config/database';
import {
  claimDueRealtimeRecipients,
  DueRealtimeRecipientRecord,
  expireStaleEmergencyRecipients,
} from '../models/emergency.model';
import { findUserById } from '../models/user.model';
import { expireStaleNearbyHelpRequests } from '../models/nearbyHelpers.model';
import { getTrustedContactById } from '../models/workspace.model';
import {
  deliverRealtimeChannelsForRecipient,
  recoverCrashOrphanedChannels,
} from './emergencyDispatcher.service';

export const RECOVERY_SWEEP_INTERVAL_MS = 15_000;
export const INITIAL_RECOVERY_SWEEP_DELAY_MS = 1_500;

let recoveryTimer: ReturnType<typeof setInterval> | null = null;
let initialRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let sweepInFlight = false;

export interface EmergencyRecoverySweepResult {
  expiredCount: number;
  processedCount: number;
  socketDeliveredCount: number;
  pushAcceptedCount: number;
  orphanedChannelsRecoveredCount: number;
}

export const executeEmergencyRecoverySweep = async (deps?: {
  expireFn?: () => Promise<number>;
  claimFn?: () => Promise<DueRealtimeRecipientRecord[]>;
  getContactFn?: typeof getTrustedContactById;
  findOwnerFn?: typeof findUserById;
  deliverFn?: typeof deliverRealtimeChannelsForRecipient;
  recoverOrphanedChannelsFn?: typeof recoverCrashOrphanedChannels;
}): Promise<EmergencyRecoverySweepResult> => {
  const expireFn = deps?.expireFn ?? expireStaleEmergencyRecipients;
  const claimFn = deps?.claimFn ?? (() => claimDueRealtimeRecipients(20));
  const getContactFn = deps?.getContactFn ?? getTrustedContactById;
  const findOwnerFn = deps?.findOwnerFn ?? findUserById;
  const deliverFn = deps?.deliverFn ?? deliverRealtimeChannelsForRecipient;
  const recoverOrphanedFn = deps?.recoverOrphanedChannelsFn ?? recoverCrashOrphanedChannels;

  const expiredCount = await expireFn();
  await expireStaleNearbyHelpRequests().catch(() => 0);
  const orphanedChannelsRecoveredCount = await recoverOrphanedFn();
  const dueList = await claimFn();

  let socketDeliveredCount = 0;
  let pushAcceptedCount = 0;

  for (const item of dueList) {
    const { event, recipient } = item;
    if (!recipient.trusted_contact_id) continue;

    const liveContact = await getContactFn(event.user_id, recipient.trusted_contact_id);
    if (
      !liveContact ||
      !liveContact.emailVerified ||
      liveContact.invitationStatus !== 'ACCEPTED' ||
      !liveContact.canReceiveSos
    ) {
      continue;
    }

    const owner = await findOwnerFn(event.user_id);
    const permitMap =
      Boolean(event.share_location) &&
      Boolean(recipient.can_view_location_snapshot) &&
      Boolean(liveContact.canViewLocation) &&
      event.location_lat !== null &&
      event.location_lng !== null;

    const outcome = await deliverFn({
      eventId: event.id,
      ownerUserId: event.user_id,
      requesterName: owner?.full_name || 'AbhayaSakhi User',
      requesterPhone: owner?.phone_number ?? null,
      activatedAtIso: new Date(event.activated_at).toISOString(),
      note: event.note ?? null,
      shareLocation: Boolean(event.share_location),
      locationLat: event.location_lat ?? null,
      locationLng: event.location_lng ?? null,
      locationAccuracyMeters: event.location_accuracy_meters ?? null,
      locationLabel: event.location_label ?? null,
      recipient: {
        ...recipient,
        can_view_location_snapshot: permitMap,
      },
    });

    if (outcome.socketDelivered) socketDeliveredCount += 1;
    if (outcome.pushAccepted) pushAcceptedCount += 1;
  }

  return {
    expiredCount,
    processedCount: dueList.length,
    socketDeliveredCount,
    pushAcceptedCount,
    orphanedChannelsRecoveredCount,
  };
};

export const executeSafeRecoverySweep = async (): Promise<void> => {
  if (sweepInFlight) return;
  sweepInFlight = true;
  try {
    await executeEmergencyRecoverySweep();
  } catch (err: unknown) {
    console.warn('⚠️ [EmergencyRecovery] Sweep error:', sanitizeDbErrorMessage(err));
  } finally {
    sweepInFlight = false;
  }
};

export const isEmergencyRecoveryMonitorRunning = (): boolean => recoveryTimer !== null;

export const startEmergencyRecoveryMonitor = (): boolean => {
  if (recoveryTimer) return false;
  initialRecoveryTimer = setTimeout(() => {
    initialRecoveryTimer = null;
    void executeSafeRecoverySweep();
  }, INITIAL_RECOVERY_SWEEP_DELAY_MS);
  initialRecoveryTimer.unref?.();

  recoveryTimer = setInterval(() => {
    void executeSafeRecoverySweep();
  }, RECOVERY_SWEEP_INTERVAL_MS);
  recoveryTimer.unref?.();
  return true;
};

export const stopEmergencyRecoveryMonitor = (): void => {
  if (initialRecoveryTimer) {
    clearTimeout(initialRecoveryTimer);
    initialRecoveryTimer = null;
  }
  if (recoveryTimer) {
    clearInterval(recoveryTimer);
    recoveryTimer = null;
  }
};
