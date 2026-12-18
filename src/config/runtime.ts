import { z } from 'zod';

// Compose supplies this before Nest selects the modules to bootstrap.
export const role = z
  .enum(['monolith', 'api', 'notifications', 'reconciliation'])
  .default('monolith')
  .parse(process.env.PAYLINK_ROLE);
