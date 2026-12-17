import db from '../../../database/data-source.js';
import { PostgresDeliveries } from './postgres-deliveries.js';

const reference = process.argv[2]?.trim();
if (!reference) {
  console.error('Usage: npm run notifications:status -- PAYMENT_REFERENCE');
  process.exitCode = 1;
} else {
  await db.initialize();
  try {
    const deliveries = await new PostgresDeliveries(db).byReference(reference);
    console.table(deliveries);
  } finally {
    await db.destroy();
  }
}
