// Authoritative Backend Server Entrypoint (MCF-03 / AT-F04.1)
// Binds strictly to loopback 127.0.0.1, mounts Fastify + Better Auth + PostgreSQL + Durable Scheduler.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { getServerConfig } from './config.js';
import { createDbPool } from './db/pool.js';
import { createAuthInstance, createAdminAuthInstance } from './auth/auth.js';
import { createServerClock } from './services/clock.js';
import { createDurableSchedulerWorker } from './services/schedulerWorker.js';
import { registerApiRoutes } from './routes/api.js';

export async function createAethelgardServer(options = {}) {
  const config = options.config || getServerConfig({
    useTestDb: Boolean(options.useTestDb),
    port: options.port,
    host: options.host
  });

  // Safety guard: never bind non-loopback in AT-F04.1 local development
  if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
    throw new Error('Refusing non-loopback bind host: ' + config.host);
  }

  const { pool, db } = options.pool ? { pool: options.pool, db: null } : createDbPool(config.databaseUrl);
  const ownsPool = !options.pool;
  const auth = options.auth || createAuthInstance({ pool, config });
  const adminAuth = options.adminAuth || createAdminAuthInstance({ pool, config });
  const serverClock = options.serverClock || createServerClock();

  const fastify = Fastify({
    bodyLimit: config.bodyLimitBytes || 65536,
    logger: options.logger !== undefined ? options.logger : {
      level: process.env.LOG_LEVEL || 'info',
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'req.body.password',
          'req.body.newPassword',
          'req.body.reauthPassword',
          '*.password',
          '*.newPassword',
          '*.reauthPassword'
        ],
        censor: '[REDACTED]'
      }
    }
  });

  // Clear structured error for oversized / malformed JSON payloads
  fastify.setErrorHandler((err, _req, reply) => {
    if (err && err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({ ok: false, code: 'PAYLOAD_TOO_LARGE', reason: 'Request payload exceeds 64 KB limit.' });
    }
    if (err && err.statusCode === 400) {
      return reply.code(400).send({ ok: false, code: 'MALFORMED_REQUEST', reason: 'Malformed JSON request body.' });
    }
    fastify.log.error({ err: { message: err && err.message, code: err && err.code } }, 'Unhandled server error');
    return reply.code(500).send({ ok: false, code: 'INTERNAL_ERROR', reason: 'Internal server error.' });
  });

  const scheduler = createDurableSchedulerWorker({
    pool,
    serverClock,
    pollMs: options.schedulerPollMs || config.schedulerPollMs,
    batchSize: config.schedulerBatchSize,
    logger: fastify.log
  });

  registerApiRoutes(fastify, { pool, auth, adminAuth, config, serverClock, scheduler });

  async function start() {
    const address = await fastify.listen({ host: config.host, port: config.port });
    if (options.startScheduler !== false) {
      scheduler.start();
    }
    return address;
  }

  async function close() {
    await scheduler.stop();
    await fastify.close();
    if (ownsPool) {
      await pool.end();
    }
  }

  return {
    fastify,
    pool,
    db,
    auth,
    adminAuth,
    config,
    serverClock,
    scheduler,
    start,
    close
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const useTestDb = process.argv.includes('--test');
  const server = await createAethelgardServer({ useTestDb });
  const address = await server.start();
  console.log(`Aethelgard Authoritative Backend listening on ${address} (db=${useTestDb ? 'test' : 'dev'})`);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down gracefully...`);
    try {
      await server.close();
      process.exit(0);
    } catch (err) {
      console.error('Error during shutdown:', err && err.message);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
