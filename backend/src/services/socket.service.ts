import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import {
  createOriginPolicy,
  defaultOriginPolicy,
  OriginPolicyOptions,
} from '../config/origins';
import { parseCookies, SESSION_COOKIE_NAME } from '../middlewares/csrf.middleware';
import { findUserById } from '../models/user.model';
import {
  getActiveJourneyRecipients,
  getRecipientLiveJourneyView,
} from '../models/journey.model';
import { getEmergencyAckPreview } from '../models/emergency.model';
import { pool } from '../config/database';

let ioInstance: SocketIOServer | null = null;
type UserConnectSyncHandler = (userId: string, socket: Socket) => Promise<void> | void;
let userSocketConnectHandler: UserConnectSyncHandler | null = null;

const ownerRoom = (journeyId: string) => `journey:${journeyId}:owner`;
const recipientRoom = (journeyId: string, recipientId: string) =>
  `journey:${journeyId}:recipient:${recipientId}`;
const userSosRoom = (userId: string) => `user:${userId}`;
const sosEventRoom = (eventId: string) => `sos-event:${eventId}`;
const sosAckRoom = (recipientId: string) => `sos-ack:${recipientId}`;

export const registerUserSocketConnectHandler = (handler: UserConnectSyncHandler): void => {
  userSocketConnectHandler = handler;
};

/**
 * Initialize authenticated Socket.IO rooms for real-time Journey Guardian updates.
 * Unverified or unauthorized sockets are rejected during handshake.
 */
export const initializeSocketServer = (
  httpServer: HttpServer,
  originOptions?: OriginPolicyOptions
): SocketIOServer => {
  const originPolicy = originOptions
    ? createOriginPolicy(originOptions)
    : defaultOriginPolicy;

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: originPolicy.expressCorsOrigin,
      credentials: true,
      methods: ['GET', 'POST'],
    },
    allowRequest: (req, callback) => {
      const requestOrigin = req.headers.origin;
      if (!requestOrigin || originPolicy.isAllowed(requestOrigin)) {
        callback(null, true);
        return;
      }
      callback('Cross-site Socket.IO origin is not permitted.', false);
    },
  });

  io.use(async (socket: Socket, next) => {
    try {
      const recipientToken =
        typeof socket.handshake.auth?.recipientToken === 'string'
          ? socket.handshake.auth.recipientToken.trim()
          : '';
      const ackToken =
        typeof socket.handshake.auth?.ackToken === 'string'
          ? socket.handshake.auth.ackToken.trim()
          : '';
      const journeyIdParam =
        typeof socket.handshake.auth?.journeyId === 'string'
          ? socket.handshake.auth.journeyId.trim()
          : '';

      if (ackToken) {
        const preview = await getEmergencyAckPreview(ackToken);
        if (!preview.valid) {
          next(new Error(preview.error));
          return;
        }
        socket.data.role = 'sos-recipient';
        socket.data.eventId = preview.acknowledgement.eventId;
        socket.data.recipientId = preview.acknowledgement.recipientId;
        next();
        return;
      }

      if (recipientToken) {
        const viewRes = await getRecipientLiveJourneyView(recipientToken);
        if (!viewRes.authorized) {
          next(new Error(viewRes.error));
          return;
        }
        socket.data.role = 'recipient';
        socket.data.journeyId = viewRes.view.journeyId;
        socket.data.recipientId = viewRes.view.recipientId;
        next();
        return;
      }

      // Owner authentication via HttpOnly cookie + HS256 JWT + token_version check
      const cookies = parseCookies(socket.handshake.headers.cookie);
      const token = cookies[SESSION_COOKIE_NAME];
      if (!token) {
        next(new Error('Authentication required for real-time journey updates.'));
        return;
      }

      const decoded = jwt.verify(token, env.JWT_SECRET, {
        algorithms: ['HS256'],
      }) as { sub?: string; tv?: number };

      if (!decoded.sub || typeof decoded.tv !== 'number') {
        next(new Error('Invalid session token.'));
        return;
      }

      const user = await findUserById(decoded.sub);
      if (!user || !user.is_verified || user.token_version !== decoded.tv) {
        next(new Error('Session expired or invalid.'));
        return;
      }

      if (journeyIdParam) {
        const jCheck = await pool.query<{ id: string }>(
          `SELECT id FROM journeys WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [journeyIdParam, user.id]
        );
        if (jCheck.rows.length === 0) {
          next(new Error('Unauthorized journey room access.'));
          return;
        }
      }

      socket.data.role = 'owner';
      socket.data.userId = user.id;
      socket.data.journeyId = journeyIdParam || null;
      next();
    } catch {
      next(new Error('Unauthorized socket connection.'));
    }
  });

  io.on('connection', (socket: Socket) => {
    if (socket.data.role === 'owner') {
      if (socket.data.userId) {
        void socket.join(userSosRoom(socket.data.userId));
        if (userSocketConnectHandler) {
          void Promise.resolve(userSocketConnectHandler(socket.data.userId, socket)).catch((err) => {
            console.error('⚠️ [Socket] SOS pending sync error on connect:', err?.message || err);
          });
        }
        socket.on('sos:sync-pending', () => {
          if (userSocketConnectHandler && socket.data.userId) {
            void Promise.resolve(userSocketConnectHandler(socket.data.userId, socket)).catch(
              () => undefined
            );
          }
        });
      }
      if (socket.data.journeyId) {
        void socket.join(ownerRoom(socket.data.journeyId));
      }
    } else if (
      socket.data.role === 'recipient' &&
      socket.data.journeyId &&
      socket.data.recipientId
    ) {
      void socket.join(recipientRoom(socket.data.journeyId, socket.data.recipientId));
    } else if (
      socket.data.role === 'sos-recipient' &&
      socket.data.eventId &&
      socket.data.recipientId
    ) {
      void socket.join(sosEventRoom(socket.data.eventId));
      void socket.join(sosAckRoom(socket.data.recipientId));
    }
  });

  ioInstance = io;
  return io;
};

/**
 * Emit location update ONLY to owner and ACTIVE recipients with location permission.
 */
export const emitJourneyLocationUpdate = async (
  journeyId: string,
  payload: {
    lat: number;
    lng: number;
    heading?: number | null;
    accuracyMeters: number | null;
    updatedAt: string;
  }
): Promise<void> => {
  if (!ioInstance) return;
  ioInstance.to(ownerRoom(journeyId)).emit('journey:location', payload);

  const activeRecipients = await getActiveJourneyRecipients(journeyId);
  for (const r of activeRecipients) {
    if (r.canViewLocation) {
      ioInstance.to(recipientRoom(journeyId, r.id)).emit('journey:location', payload);
    }
  }
};

/**
 * Emit status/lifecycle event to owner and all ACTIVE recipients.
 */
export const emitJourneyStatusUpdate = async (
  journeyId: string,
  payload: {
    status: string;
    sharingState: string;
    estimatedArrivalAt: string;
    lastCheckInAt: string | null;
    eventType: string;
  }
): Promise<void> => {
  if (!ioInstance) return;
  ioInstance.to(ownerRoom(journeyId)).emit('journey:status', payload);

  const activeRecipients = await getActiveJourneyRecipients(journeyId);
  for (const r of activeRecipients) {
    ioInstance.to(recipientRoom(journeyId, r.id)).emit('journey:status', payload);
  }
};

/**
 * Immediately notify and disconnect any connected socket for a revoked recipient.
 */
export const revokeRecipientSockets = (journeyId: string, recipientId: string): void => {
  if (!ioInstance) return;
  const room = recipientRoom(journeyId, recipientId);
  ioInstance.to(room).emit('journey:revoked', {
    message: 'Access to this journey was revoked by the owner.',
  });
  ioInstance.in(room).disconnectSockets(true);
};

export const getConnectedUserSocketCount = (userId: string): number => {
  if (!ioInstance || !userId) return 0;
  return ioInstance.sockets.adapter.rooms.get(userSosRoom(userId))?.size ?? 0;
};

export interface SocketSosAlertPayload {
  eventId: string;
  recipientId: string;
  requesterName: string;
  requesterPhone: string | null;
  contactName: string;
  activatedAt: string;
  note: string | null;
  locationAllowed: boolean;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationLabel: string | null;
  mapUrl: string | null;
  ackToken: string;
  ackUrl: string;
}

export const SOCKET_RECEIPT_TIMEOUT_MS = 4000;

export interface SocketAlertDeliveryResult {
  socketCount: number;
  confirmed: boolean;
  timedOut: boolean;
}

const emitSingleSocketWithReceipt = (
  sock: Pick<Socket, 'timeout' | 'emit'>,
  payload: SocketSosAlertPayload,
  timeoutMs: number
): Promise<{ confirmed: boolean; timedOut: boolean }> =>
  new Promise((resolve) => {
    try {
      sock.timeout(timeoutMs).emit(
        'sos:alert',
        payload,
        (err: unknown, response?: { received?: boolean; eventId?: string; recipientId?: string }) => {
          if (err) {
            resolve({ confirmed: false, timedOut: true });
            return;
          }
          const isValidReceipt =
            Boolean(response?.received) &&
            response?.eventId === payload.eventId &&
            response?.recipientId === payload.recipientId;
          resolve({ confirmed: isValidReceipt, timedOut: false });
        }
      );
    } catch {
      resolve({ confirmed: false, timedOut: false });
    }
  });

/**
 * Emit an SOS alert to an authenticated recipient's connected Socket.IO session(s) and
 * wait up to timeoutMs for an explicit client receipt callback.
 * Server emission without a matching client confirmation returns confirmed=false.
 */
export const emitSosAlertToUser = async (
  userId: string,
  payload: SocketSosAlertPayload,
  targetSocket?: Socket,
  timeoutMs: number = SOCKET_RECEIPT_TIMEOUT_MS
): Promise<SocketAlertDeliveryResult> => {
  if (targetSocket) {
    if (targetSocket.data?.userId && targetSocket.data.userId !== userId) {
      return { socketCount: 0, confirmed: false, timedOut: false };
    }
    const outcome = await emitSingleSocketWithReceipt(targetSocket, payload, timeoutMs);
    return {
      socketCount: 1,
      confirmed: outcome.confirmed,
      timedOut: outcome.timedOut,
    };
  }

  if (!ioInstance) {
    return { socketCount: 0, confirmed: false, timedOut: false };
  }

  const sockets = await ioInstance.in(userSosRoom(userId)).fetchSockets();
  if (sockets.length === 0) {
    return { socketCount: 0, confirmed: false, timedOut: false };
  }

  const outcomes = await Promise.all(
    sockets.map((s) => emitSingleSocketWithReceipt(s as unknown as Socket, payload, timeoutMs))
  );

  return {
    socketCount: sockets.length,
    confirmed: outcomes.some((o) => o.confirmed),
    timedOut: outcomes.every((o) => o.timedOut),
  };
};

export const emitSosClearedToUser = (
  userId: string,
  payload: {
    eventId: string;
    recipientId?: string;
    reason: 'ACKNOWLEDGED' | 'RESOLVED' | 'CANCELLED' | 'EXPIRED';
    resolvedAt?: string | null;
  }
): void => {
  if (!ioInstance) return;
  ioInstance.to(userSosRoom(userId)).emit('sos:cleared', payload);
};

export const emitSosClearedToEventRooms = (
  eventId: string,
  payload: {
    eventId: string;
    reason: 'RESOLVED' | 'CANCELLED' | 'EXPIRED';
    resolvedAt?: string | null;
  }
): void => {
  if (!ioInstance) return;
  ioInstance.to(sosEventRoom(eventId)).emit('sos:cleared', payload);
};

export interface SosLiveLocationBroadcastPayload {
  eventId: string;
  sharingState: 'OFF' | 'LIVE' | 'STOPPED';
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
  updatedAt: string;
  mapUrl: string | null;
}

export const emitSosLocationToAuthorizedRooms = (params: {
  ownerUserId: string;
  recipientUserIds: string[];
  recipientIds: string[];
  acceptedHelperUserId?: string | null;
  payload: SosLiveLocationBroadcastPayload;
}): void => {
  if (!ioInstance) return;
  ioInstance.to(userSosRoom(params.ownerUserId)).emit('sos:location', params.payload);
  for (const uid of params.recipientUserIds) {
    ioInstance.to(userSosRoom(uid)).emit('sos:location', params.payload);
  }
  for (const rid of params.recipientIds) {
    ioInstance.to(sosAckRoom(rid)).emit('sos:location', params.payload);
  }
  if (params.acceptedHelperUserId) {
    ioInstance.to(userSosRoom(params.acceptedHelperUserId)).emit('sos:location', params.payload);
  }
};

export const emitNearbyHelpRequestToUser = (
  helperUserId: string,
  payload: {
    offerId: string;
    requestId: string;
    distanceMeters: number;
    approximateAreaLabel: string;
    expiresAt: string;
  }
): void => {
  if (!ioInstance) return;
  ioInstance.to(userSosRoom(helperUserId)).emit('nearby-help:request', payload);
};

export const emitNearbyHelpStatusToUser = (
  targetUserId: string,
  eventName: 'nearby-help:accepted' | 'nearby-help:declined' | 'nearby-help:cleared' | 'nearby-help:message',
  payload: Record<string, unknown>
): void => {
  if (!ioInstance) return;
  ioInstance.to(userSosRoom(targetUserId)).emit(eventName, payload);
};

export const emitSosStatusToOwner = (
  ownerUserId: string,
  payload: { eventId: string; recipientId?: string; realtimeDeliveryStatus?: string; acknowledgedAt?: string }
): void => {
  if (!ioInstance) return;
  ioInstance.to(userSosRoom(ownerUserId)).emit('sos:recipient-status', payload);
};
