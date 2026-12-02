import http from 'http';
import app from './app';
import { env } from './config/env';
import { testDbConnection, pool } from './config/database';
import { initializeSocketServer } from './services/socket.service';
import { startJourneyMonitor, stopJourneyMonitor } from './services/journeyMonitor.service';

const startServer = async () => {
  const httpServer = http.createServer(app);
  initializeSocketServer(httpServer);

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

  console.log('🔍 Testing PostgreSQL connection...');
  const dbTest = await testDbConnection();
  if (dbTest.ok) {
    console.log(`✅ PostgreSQL connected successfully to [${dbTest.database}] (${dbTest.latencyMs}ms)`);
    startJourneyMonitor();
  } else {
    console.warn(`⚠️  PostgreSQL connection warning: ${dbTest.message}`);
    console.warn(`👉 The server is running, but database features require valid credentials in backend/.env`);
  }

  const shutdown = async (signal: string) => {
    console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
    stopJourneyMonitor();
    server.close(async () => {
      console.log('🔒 HTTP & Socket.IO server closed.');
      await pool.end();
      console.log('🔒 PostgreSQL pool closed.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

startServer().catch((err) => {
  console.error('💥 Fatal error starting backend server:', err);
  process.exit(1);
});
