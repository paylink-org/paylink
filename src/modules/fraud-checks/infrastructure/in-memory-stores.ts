import type { AccountBlockStore, AttemptLog } from '../domain/fraud-check.js';

export class InMemoryAttemptLog implements AttemptLog {
  private readonly attempts = new Map<string, Date[]>();

  record(customerId: string, at: Date): Promise<void> {
    const list = this.attempts.get(customerId) ?? [];
    list.push(at);
    this.attempts.set(customerId, list);
    return Promise.resolve();
  }

  countSince(customerId: string, since: Date): Promise<number> {
    const list = this.attempts.get(customerId) ?? [];
    return Promise.resolve(
      list.filter((at) => at.getTime() > since.getTime()).length,
    );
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
