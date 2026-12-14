// PostgreSQL Connection Pool & Drizzle Instance (MCF-03 / AT-F04.1)

import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

const { Pool } = pg;

export function createDbPool(connectionString, options) {
  if (!connectionString || typeof connectionString !== 'string') {
    throw new Error('PostgreSQL connection string is required.');
  }
  const opts = options || {};
  const pool = new Pool({
    connectionString,
    max: opts.max || 15,
    idleTimeoutMillis: opts.idleTimeoutMillis || 30000,
    connectionTimeoutMillis: opts.connectionTimeoutMillis || 5000
  });
  const db = drizzle(pool, { schema });
  return { pool, db };
}
