import { join } from 'node:path';
import type { DataSourceOptions } from 'typeorm';
import type { Environment } from '../config/environment.js';

export function databaseOptions(
  env: Pick<
    Environment,
    'DB_HOST' | 'DB_PORT' | 'DB_NAME' | 'DB_USER' | 'DB_PASSWORD'
  >,
): DataSourceOptions {
  return {
    type: 'postgres',
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    username: env.DB_USER,
    password: env.DB_PASSWORD,
    synchronize: false,
    migrationsRun: false,
    entities: [],
    migrations: [join(import.meta.dirname, 'migrations', '*.js')],
    // ~30 payments are in flight at 100/s (NFR-02); 10 (the pg default) queues them past the 2 s connect timeout.
    extra: { connectionTimeoutMillis: 2000, max: 30 },
  };
}
