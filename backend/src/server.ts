import http from 'http';
import app from './app';
import { env } from './config/env';
import {
  testDbConnection,
  pool,
  DbConnectionTestResult,
  sanitizeDbErrorMessage,
} from './config/database';
import { initializeSocketServer } from './services/socket.service';
import { startJourneyMonitor, stopJourneyMonitor } from './services/journeyMonitor.service';
import { wireEmergencySocketHandlers } from './services/emergencyDispatcher.service';
import {
  startEmergencyRecoveryMonitor,
  stopEmergencyRecoveryMonitor,
} from './services/emergencyRecovery.service';

export const initializeDatabaseAndJourneyMonitor = async (deps?: {
  probeDb?: () => Promise<DbConnectionTestResult>;
  beginMonitor?: () => boolean;
  beginRecoveryMonitor?: () => boolean;
}): Promise<DbConnectionTestResult> => {
  const probeDb = deps?.probeDb ?? testDbConnection;
  const beginMonitor = deps?.beginMonitor ?? startJourneyMonitor;
  const beginRecovery = deps?.beginRecoveryMonitor ?? startEmergencyRecoveryMonitor;

  console.log('🔍 Testing PostgreSQL connection...');
  let dbTest: DbConnectionTestResult;
  try {
    dbTest = await probeDb();
  } catch {
    dbTest = {
      ok: false,
      message: 'Unexpected PostgreSQL startup check failure',
    };
  }

  if (dbTest.ok) {
    console.log(`✅ PostgreSQL connected successfully to [${dbTest.database}] (${dbTest.latencyMs}ms)`);
  } else {
    console.warn(`⚠️  PostgreSQL connection warning: ${dbTest.message}`);
    console.warn(
      '👉 The server is running while PostgreSQL is unavailable or waking up; the journey monitor remains active and will retry on scheduled sweeps.'
    );
  }

  // Always start journey & emergency recovery monitors so transient initial DB failures
  // never permanently disable background safety sweeps for this server process.
  beginMonitor();
  beginRecovery();
  return dbTest;
};

const startServer = async () => {
  const httpServer = http.createServer(app);
  initializeSocketServer(httpServer);
  wireEmergencySocketHandlers();

  const server = httpServer.listen(env.PORT, () => {
    console.log(`\n==========================================`);
    console.log(`🛡️  AbhayaSakhi Backend Service`);
    console.log(`🚀 Server running on: http://localhost:${env.PORT}`);
    console.log(`⚙️  Environment: ${env.NODE_ENV}`);
    console.log(`📡 CORS allowed for: ${env.CORS_ORIGIN}`);
    console.log(`🩺 Health endpoint: http://localhost:${env.PORT}/api/health`);
    console.log(`🗄️  DB Health endpoint: http://localhost:${env.PORT}/api/health/db`);
    console.log(`==========================================\n`);
  });

  await initializeDatabaseAndJourneyMonitor();

  let isShuttingDown = false;
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
    stopJourneyMonitor();
    stopEmergencyRecoveryMonitor();

    const forceTimer = setTimeout(() => {
      console.warn('⚠️ Graceful shutdown timed out after 8s; forcing exit.');
      process.exit(0);
    }, 8000);
    forceTimer.unref?.();

    server.close(async () => {
      console.log('🔒 HTTP & Socket.IO server closed.');
      try {
        await pool.end();
        console.log('🔒 PostgreSQL pool closed.');
      } catch (err) {
        console.warn('⚠️ Error closing PostgreSQL pool:', sanitizeDbErrorMessage(err));
      } finally {
        clearTimeout(forceTimer);
        process.exit(0);
      }
    });

    server.closeIdleConnections?.();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
};

if (require.main === module) {
  startServer().catch((err) => {
    console.error('💥 Fatal error starting backend server:', sanitizeDbErrorMessage(err));
    process.exit(1);
  });
}
