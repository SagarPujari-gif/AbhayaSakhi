import type {
  EmergencyEventStatus,
  RealtimeDeliveryStatus,
  RecipientDeliveryStatus,
} from '../types/auth';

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

export function realtimeStatusTone(status?: RealtimeDeliveryStatus): EmergencyBadgeTone {
  if (status === 'ACKNOWLEDGED') return 'success';
  if (status === 'SOCKET_DELIVERED_TO_CONNECTED_SESSION') return 'primary';
  if (status === 'SENT_TO_PUSH_SERVICE' || status === 'QUEUED') return 'warning';
  if (status === 'FAILED') return 'emergency';
  return 'neutral';
}

export function formatRealtimeStatusLabel(status?: RealtimeDeliveryStatus): string {
  switch (status) {
    case 'ACKNOWLEDGED':
      return 'ACKNOWLEDGED (Confirmed by recipient)';
    case 'SOCKET_DELIVERED_TO_CONNECTED_SESSION':
      return 'SOCKET_DELIVERED_TO_CONNECTED_SESSION (Delivered to connected session)';
    case 'SENT_TO_PUSH_SERVICE':
      return 'SENT_TO_PUSH_SERVICE (Accepted by push service — not proof user saw/heard alert)';
    case 'QUEUED':
      return 'QUEUED (Awaiting delivery / reconnect)';
    case 'FAILED':
      return 'FAILED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'PENDING':
      return 'PENDING (Queued for dispatch)';
    case 'NOT_APPLICABLE':
      return 'NOT_APPLICABLE';
    default:
      return 'NOT_APPLICABLE';
  }
}
