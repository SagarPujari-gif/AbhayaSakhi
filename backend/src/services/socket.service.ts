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
import { pool } from '../config/database';

let ioInstance: SocketIOServer | null = null;

const ownerRoom = (journeyId: string) => `journey:${journeyId}:owner`;
const recipientRoom = (journeyId: string, recipientId: string) =>
  `journey:${journeyId}:recipient:${recipientId}`;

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
      const journeyIdParam =
        typeof socket.handshake.auth?.journeyId === 'string'
          ? socket.handshake.auth.journeyId.trim()
          : '';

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
    if (socket.data.role === 'owner' && socket.data.journeyId) {
      void socket.join(ownerRoom(socket.data.journeyId));
    } else if (
      socket.data.role === 'recipient' &&
      socket.data.journeyId &&
      socket.data.recipientId
    ) {
      void socket.join(recipientRoom(socket.data.journeyId, socket.data.recipientId));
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
