import type { EmergencyEventStatus, RecipientDeliveryStatus } from '../types/auth';

export type EmergencyBadgeTone = 'success' | 'neutral' | 'emergency' | 'warning' | 'primary';

export function eventStatusTone(status: EmergencyEventStatus): EmergencyBadgeTone {
  if (status === 'RESOLVED') return 'success';
  if (status === 'CANCELLED') return 'neutral';
  if (status === 'NOTIFICATION_FAILURE') return 'emergency';
  if (
    status === 'NOTIFICATIONS_UNKNOWN' ||
    status === 'NOTIFICATIONS_PARTIALLY_ACCEPTED' ||
    status === 'NOTIFICATIONS_PARTIALLY_DELIVERED'
  ) {
    return 'warning';
  }
  if (status === 'NOTIFICATIONS_ACCEPTED' || status === 'NOTIFICATIONS_DELIVERED') {
    return 'primary';
  }
  return 'emergency';
}

export function formatEventStatusLabel(status: EmergencyEventStatus): string {
  if (status === 'NOTIFICATIONS_UNKNOWN') return 'NOTIFICATIONS_UNKNOWN (Outcome Unconfirmed)';
  if (status === 'NOTIFICATIONS_ACCEPTED') return 'NOTIFICATIONS_ACCEPTED (Provider Queued)';
  return status;
}

export function recipientStatusTone(status: RecipientDeliveryStatus): EmergencyBadgeTone {
  if (status === 'ACKNOWLEDGED' || status === 'DELIVERED') return 'success';
  if (status === 'ACCEPTED') return 'primary';
  if (status === 'FAILED') return 'emergency';
  if (status === 'UNKNOWN' || status === 'SENDING' || status === 'QUEUED') return 'warning';
  return 'neutral';
}

export function formatEmailStatusLabel(status: RecipientDeliveryStatus): string {
  if (status === 'ACCEPTED') return 'ACCEPTED (Provider Queued)';
  if (status === 'DELIVERED') return 'DELIVERED';
  if (status === 'UNKNOWN') return 'UNKNOWN (Outcome Unconfirmed)';
  return status;
}
