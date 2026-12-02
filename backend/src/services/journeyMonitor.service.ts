import { getAppBaseUrl } from '../config/env';
import { findUserById } from '../models/user.model';
import { recordUserActivity } from '../models/workspace.model';
import {
  evaluateOverdueAndEscalation,
  getActiveJourneyRecipients,
  JourneyRecipientDTO,
  LiveJourneyDTO,
  mintTokensForJourneyRecipients,
  recordJourneyNotificationLog,
} from '../models/journey.model';
import { JourneyEmailEventType, sendJourneyStatusEmail } from './email.service';
import { emitJourneyStatusUpdate } from './socket.service';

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
}): Promise<{ delivered: number; failed: number }> => {
  if (params.recipients.length === 0) {
    return { delivered: 0, failed: 0 };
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

  let delivered = 0;
  let failed = 0;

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

      await recordJourneyNotificationLog({
        journeyId: params.journey.id,
        recipientId: r.id,
        eventType: params.eventType,
        recipientEmail: r.email,
        success: emailRes.success,
        messageId: emailRes.messageId,
        errorMessage: emailRes.error,
      });

      if (emailRes.success) delivered++;
      else failed++;
    })
  );

  return { delivered, failed };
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
      detail: `Notified ${outcome.delivered} authorized contact(s)`,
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

let monitorInterval: NodeJS.Timeout | null = null;

export const startJourneyMonitor = (): void => {
  if (monitorInterval) return;
  monitorInterval = setInterval(() => {
    void runMissedEtaEvaluationSweep().catch((err) => {
      console.error('⚠️ [JourneyMonitor] Sweep error:', err?.message || err);
    });
  }, 30 * 1000);
};

export const stopJourneyMonitor = (): void => {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
};
