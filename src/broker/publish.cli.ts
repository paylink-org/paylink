import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { role } from '../config/runtime.js';
import { PaymentEvents } from '../modules/payment-processing/payment-events.js';
import { decodeOutcome } from './payment-jobs.js';

// Local integration driver until the pay-a-bill use case publishes committed outcomes.
async function publish() {
  if (role !== 'api') throw new Error('Run in the API container');
  const event = decodeOutcome(JSON.parse(readFileSync(0, 'utf8')));
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  try {
    await app.get(PaymentEvents).publishAfterCommit(event);
  } finally {
    await app.close();
  }
}
try {
  await publish();
} catch {
  console.error(
    'Could not publish payment. Check the API role, outcome fields and broker.',
  );
  process.exitCode = 1;
}
