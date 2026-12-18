import { randomUUID } from 'node:crypto';
import type {
  AccountBlockStore,
  VelocityUsageStore,
} from '../domain/fraud-check.js';

interface Reservation {
  id: string;
  at: Date;
  confirmed: boolean;
}

export class InMemoryVelocityUsageStore implements VelocityUsageStore {
  private readonly reservations = new Map<string, Reservation[]>();

  /**
   * Atomic under concurrency: the count check and the insert happen in one
   * synchronous body with no await between them, so on Node's single thread
   * no concurrent request can interleave and slip past the limit. A database
   * binding must preserve this with one atomic statement/transaction.
   */
  tryReserve(
    customerId: string,
    at: Date,
    since: Date,
    maxPayments: number,
  ): Promise<string | null> {
    const list = (this.reservations.get(customerId) ?? []).filter(
      (r) => r.at.getTime() > since.getTime(),
    );
    if (list.length >= maxPayments) {
      this.reservations.set(customerId, list);
      return Promise.resolve(null);
    }
    const id = randomUUID();
    list.push({ id, at, confirmed: false });
    this.reservations.set(customerId, list);
    return Promise.resolve(id);
  }

  release(customerId: string, reservationId: string): Promise<void> {
    const list = this.reservations.get(customerId) ?? [];
    this.reservations.set(
      customerId,
      list.filter((r) => r.id !== reservationId || r.confirmed),
    );
    return Promise.resolve();
  }

  confirm(customerId: string, reservationId: string): Promise<void> {
    const entry = (this.reservations.get(customerId) ?? []).find(
      (r) => r.id === reservationId,
    );
    if (entry) entry.confirmed = true;
    return Promise.resolve();
  }
}

export class InMemoryAccountBlockStore implements AccountBlockStore {
  private readonly blocks = new Map<string, Date>();

  blockedUntil(customerId: string, now: Date): Promise<Date | undefined> {
    const until = this.blocks.get(customerId);
    if (until && until.getTime() > now.getTime()) return Promise.resolve(until);
    this.blocks.delete(customerId);
    return Promise.resolve(undefined);
  }

  block(customerId: string, until: Date): Promise<void> {
    this.blocks.set(customerId, until);
    return Promise.resolve();
  }
}
