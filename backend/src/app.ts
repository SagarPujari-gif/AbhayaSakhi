import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import { env } from './config/env';
import healthRoutes from './routes/health.routes';
import authRoutes from './routes/auth.routes';
import profileRoutes from './routes/profile.routes';
import adminRoutes from './routes/admin.routes';
import workspaceRoutes from './routes/workspace.routes';
import invitationRoutes from './routes/invitation.routes';
import emergencyRoutes from './routes/emergency.routes';
import journeyRoutes from './routes/journey.routes';
import safetyMapRoutes from './routes/safetyMap.routes';
import { csrfProtection } from './middlewares/csrf.middleware';
import { notFoundHandler, errorHandler } from './middlewares/error.middleware';

export const createApp = (): Application => {
  const app = express();

  // Security Middlewares
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allows client to render avatar images
    })
  );
  app.use(
    cors({
      origin: [env.CORS_ORIGIN, 'http://localhost:5173', 'http://127.0.0.1:5173'],
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    })
  );

  // Body Parsing Middleware
  app.use(express.json({ limit: '1mb' }));

  // CSRF & Origin checks on state-changing API routes
  app.use('/api', csrfProtection);

  // Safe static asset serving for uploaded avatars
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

  // API Routes
  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/profile', profileRoutes);
  app.use('/api/workspace', workspaceRoutes);
  app.use('/api/contact-invitations', invitationRoutes);
  app.use('/api/emergency', emergencyRoutes);
  app.use('/api/journeys', journeyRoutes);
  app.use('/api/safety-map', safetyMapRoutes);
  app.use('/api/admin', adminRoutes);

  // Fallback 404 & Global Error Handler
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

export default createApp();
