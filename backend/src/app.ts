import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import {
  createOriginPolicy,
  defaultOriginPolicy,
  OriginPolicyOptions,
} from './config/origins';
import healthRoutes from './routes/health.routes';
import authRoutes from './routes/auth.routes';
import profileRoutes from './routes/profile.routes';
import adminRoutes from './routes/admin.routes';
import workspaceRoutes from './routes/workspace.routes';
import invitationRoutes from './routes/invitation.routes';
import emergencyRoutes from './routes/emergency.routes';
import journeyRoutes from './routes/journey.routes';
import safetyMapRoutes from './routes/safetyMap.routes';
import nearbyHelpersRoutes from './routes/nearbyHelpers.routes';
import { createCsrfProtection } from './middlewares/csrf.middleware';
import { notFoundHandler, errorHandler } from './middlewares/error.middleware';

export interface CreateAppOptions extends OriginPolicyOptions {
  clientDistDir?: string;
}

const isApiOrServicePath = (reqPath: string): boolean =>
  reqPath === '/api' ||
  reqPath.startsWith('/api/') ||
  reqPath === '/uploads' ||
  reqPath.startsWith('/uploads/') ||
  reqPath === '/socket.io' ||
  reqPath.startsWith('/socket.io/');

export const createApp = (options?: CreateAppOptions): Application => {
  const app = express();
  const originPolicy = options ? createOriginPolicy(options) : defaultOriginPolicy;

  // Render reverse proxy runs 1 hop in front of Express; required for accurate req.ip & rate limiting
  app.set('trust proxy', 1);

  // Security headers and restrictive Content Security Policy for same-origin + OpenStreetMap + Google Fonts
  app.use(
    helmet({
      // Origin-only cross-site Referer complies with OpenStreetMap Tile Usage Policy without leaking query tokens
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allows client to render avatar images
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'self'"],
          objectSrc: ["'none'"],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://tile.openstreetmap.org',
            'https://*.tile.openstreetmap.org',
            'https://*.tile.openstreetmap.fr',
          ],
          connectSrc: ["'self'", ...originPolicy.connectSrcOrigins],
          upgradeInsecureRequests: originPolicy.isProduction ? [] : null,
        },
      },
    })
  );

  app.use(
    cors({
      origin: originPolicy.expressCorsOrigin,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    })
  );

  // Body Parsing Middleware
  app.use(express.json({ limit: '1mb' }));

  // CSRF & Origin checks on state-changing API routes
  app.use('/api', createCsrfProtection(originPolicy));

  // Safe static asset serving for uploaded avatars (preserved for local dev until Phase 3)
  const uploadsDir = path.resolve(__dirname, '../uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  app.use(
    '/uploads',
    express.static(uploadsDir, {
      dotfiles: 'ignore',
      index: false,
      maxAge: '1d',
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    })
  );
  app.use('/uploads', notFoundHandler);

  // API Routes
  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/profile', profileRoutes);
  app.use('/api/workspace', workspaceRoutes);
  app.use('/api/contact-invitations', invitationRoutes);
  app.use('/api/emergency', emergencyRoutes);
  app.use('/api/nearby-help', nearbyHelpersRoutes);
  app.use('/api/journeys', journeyRoutes);
  app.use('/api/safety-map', safetyMapRoutes);
  app.use('/api/admin', adminRoutes);

  // Guarantee unknown /api routes always return JSON 404 and never receive index.html
  app.use('/api', notFoundHandler);

  // Serve compiled React frontend (client/dist) from compiled backend/dist or src seamlessly
  const clientDistDir = options?.clientDistDir ?? path.resolve(__dirname, '../../client/dist');
  const clientIndexHtml = path.join(clientDistDir, 'index.html');
  const assetsSegment = `${path.sep}assets${path.sep}`;

  if (fs.existsSync(clientDistDir)) {
    app.use(
      express.static(clientDistDir, {
        dotfiles: 'ignore',
        index: false,
        setHeaders: (res, filePath) => {
          res.setHeader('X-Content-Type-Options', 'nosniff');
          const fileName = path.basename(filePath);
          if (fileName === 'index.html' || fileName === 'sw.js') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            if (fileName === 'sw.js') {
              res.setHeader('Service-Worker-Allowed', '/');
            }
          } else if (filePath.includes(assetsSegment)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );

    if (fs.existsSync(clientIndexHtml)) {
      app.get('*', (req: Request, res: Response, next: NextFunction) => {
        if (isApiOrServicePath(req.path) || path.extname(req.path) !== '') {
          next();
          return;
        }
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.sendFile(clientIndexHtml);
      });
    }
  }

  // Fallback 404 & Global Error Handler
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

export default createApp();
