import { getAppBaseUrl } from '../config/env';
import { sanitizeDbErrorMessage } from '../config/database';
import { findUserById } from '../models/user.model';
import { recordUserActivity } from '../models/workspace.model';
import {
  evaluateOverdueAndEscalation,
  getActiveJourneyRecipients,
  JourneyNotificationStatus,
  JourneyRecipientDTO,
  LiveJourneyDTO,
  mintTokensForJourneyRecipients,
  recordJourneyNotificationLog,
} from '../models/journey.model';
import { JourneyEmailEventType, SendEmailResult, sendJourneyStatusEmail } from './email.service';
import { emitJourneyStatusUpdate } from './socket.service';

export const resolveJourneyEmailNotificationStatus = (
  emailRes: SendEmailResult
): JourneyNotificationStatus => {
  if (emailRes.success) {
    return 'ACCEPTED';
  }
  if (emailRes.deliveryOutcome === 'TIMED_OUT' || emailRes.deliveryOutcome === 'UNKNOWN_OUTCOME') {
    return 'UNKNOWN';
  }
  return 'FAILED';
};

const LINK_EVENT_TYPES = new Set<JourneyEmailEventType>([
  'STARTED',
  'LOCATION_GRANTED',
  'CHECK_IN',
  'ETA_EXTENDED',
  'MISSED_ARRIVAL_ESCALATION',
]);

export const dispatchJourneyEmailsToRecipients = async (params: {
  ownerName: string;
  journey: LiveJourneyDTO;
  recipients: JourneyRecipientDTO[];
  eventType: JourneyEmailEventType;
  rawTokensByRecipientId?: Record<string, string>;
  note?: string | null;
}): Promise<{ accepted: number; delivered: number; failed: number; unknown: number }> => {
  if (params.recipients.length === 0) {
    return { accepted: 0, delivered: 0, failed: 0, unknown: 0 };
  }

  const appBaseUrl = getAppBaseUrl();
  const destLabel = params.journey.shareDestinationWithRecipients
    ? params.journey.destinationLabel
    : null;

  const missingRecipients = LINK_EVENT_TYPES.has(params.eventType)
    ? params.recipients.filter((r) => r.accessStatus === 'ACTIVE' && !params.rawTokensByRecipientId?.[r.id])
    : [];
  const mintedTokens =
    missingRecipients.length > 0
      ? await mintTokensForJourneyRecipients(params.journey.id, missingRecipients)
      : {};
  const tokenMap = { ...mintedTokens, ...(params.rawTokensByRecipientId ?? {}) };

  let accepted = 0;
  let delivered = 0;
  let failed = 0;
  let unknown = 0;

  await Promise.all(
    params.recipients.map(async (r) => {
      const rawToken = tokenMap[r.id];
      const liveViewUrl = rawToken
        ? `${appBaseUrl}/journey-live?token=${encodeURIComponent(rawToken)}`
        : null;

      const emailRes = await sendJourneyStatusEmail({
        recipientEmail: r.email,
        recipientName: r.contactName,
        ownerName: params.ownerName,
        eventType: params.eventType,
        journeyTitle: params.journey.title,
        destinationLabel: destLabel,
        estimatedArrivalAtIso: params.journey.estimatedArrivalAt,
        liveViewUrl,
        note: params.note ?? params.journey.notes,
      });

      const persistedStatus = resolveJourneyEmailNotificationStatus(emailRes);

      await recordJourneyNotificationLog({
        journeyId: params.journey.id,
        recipientId: r.id,
        eventType: params.eventType,
        recipientEmail: r.email,
        success: emailRes.success,
        status: persistedStatus,
        messageId: emailRes.messageId,
        errorMessage: emailRes.error,
      });

      if (persistedStatus === 'ACCEPTED') accepted++;
      else if (persistedStatus === 'DELIVERED') delivered++;
      else if (persistedStatus === 'UNKNOWN') unknown++;
      else failed++;
    })
  );

  return { accepted, delivered, failed, unknown };
};

export const runMissedEtaEvaluationSweep = async (onlyJourneyId?: string) => {
  const { warnedJourneys, escalatedJourneys } = await evaluateOverdueAndEscalation(onlyJourneyId);

  for (const w of warnedJourneys) {
    await recordUserActivity({
      userId: w.userId,
      category: 'JOURNEY',
      title: 'Journey ETA passed — confirmation needed',
      detail: `${w.journey.destinationLabel} (please confirm arrival or extend ETA)`,
    });
    await emitJourneyStatusUpdate(w.journeyId, {
      status: w.journey.status,
      sharingState: w.journey.sharingState,
      estimatedArrivalAt: w.journey.estimatedArrivalAt,
      lastCheckInAt: w.journey.lastCheckInAt,
      eventType: 'MISSED_ETA_WARNING',
    });
  }

  for (const esc of escalatedJourneys) {
    const owner = await findUserById(esc.userId);
    const ownerName = owner?.full_name || 'AbhayaSakhi User';

    const recipients =
      esc.recipients.length > 0 ? esc.recipients : await getActiveJourneyRecipients(esc.journeyId);

    const outcome = await dispatchJourneyEmailsToRecipients({
      ownerName,
      journey: esc.journey,
      recipients,
      eventType: 'MISSED_ARRIVAL_ESCALATION',
      note: 'Estimated arrival time and grace period expired without safe arrival confirmation.',
    });

    await recordUserActivity({
      userId: esc.userId,
      category: 'JOURNEY',
      title: 'Missed arrival grace period escalated',
      detail: `Submitted alert to ${outcome.accepted + outcome.delivered} authorized contact(s)`,
    });

    await emitJourneyStatusUpdate(esc.journeyId, {
      status: esc.journey.status,
      sharingState: esc.journey.sharingState,
      estimatedArrivalAt: esc.journey.estimatedArrivalAt,
      lastCheckInAt: esc.journey.lastCheckInAt,
      eventType: 'ESCALATED',
    });
  }

  return { warnedCount: warnedJourneys.length, escalatedCount: escalatedJourneys.length };
};

export const DEFAULT_MONITOR_INTERVAL_MS = 30 * 1000;

let monitorInterval: NodeJS.Timeout | null = null;
let isSweepInFlight = false;

export const isJourneyMonitorRunning = (): boolean => monitorInterval !== null;

export const executeSafeMonitorSweep = async (
  sweepFn: () => Promise<unknown> = () => runMissedEtaEvaluationSweep()
): Promise<boolean> => {
  if (isSweepInFlight) {
    return false;
  }

  isSweepInFlight = true;
  try {
    await sweepFn();
    return true;
  } catch (err: unknown) {
    console.error('⚠️ [JourneyMonitor] Sweep error:', sanitizeDbErrorMessage(err));
    return false;
  } finally {
    isSweepInFlight = false;
  }
};

export const startJourneyMonitor = (options?: {
  intervalMs?: number;
  sweepFn?: () => Promise<unknown>;
}): boolean => {
  if (monitorInterval) {
    return false;
  }

  const intervalMs = options?.intervalMs ?? DEFAULT_MONITOR_INTERVAL_MS;
  const sweepFn = options?.sweepFn;

  monitorInterval = setInterval(() => {
    void executeSafeMonitorSweep(sweepFn).catch((err) => {
      console.error('⚠️ [JourneyMonitor] Unexpected timer failure:', sanitizeDbErrorMessage(err));
    });
  }, intervalMs);

  return true;
};

export const stopJourneyMonitor = (): void => {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
  isSweepInFlight = false;
};
