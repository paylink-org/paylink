import dataSource from './data-source.js';
import { configureApplicationRole } from './application-role.js';

async function main() {
  const appUser = process.env.DB_APP_USER;
  const appPassword = process.env.DB_APP_PASSWORD;
  if (!appUser || !appPassword) {
    throw new Error(
      'DB_APP_USER and DB_APP_PASSWORD are required for database setup',
    );
  }
  await dataSource.initialize();
  try {
    await configureApplicationRole(dataSource, appUser, appPassword);
    console.log('Application database permissions configured');
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Database setup failed',
  );
  process.exitCode = 1;
});
