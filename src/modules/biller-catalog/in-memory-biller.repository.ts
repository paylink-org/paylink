import type { Biller, BillerRepository } from './domain/biller.js';

export class InMemoryBillerRepository implements BillerRepository {
  private readonly billers = new Map<string, Biller>();

  save(biller: Biller): Promise<void> {
    this.billers.set(biller.id, { ...biller });
    return Promise.resolve();
  }

  delete(id: string): Promise<void> {
    this.billers.delete(id);
    return Promise.resolve();
  }

  findById(id: string): Promise<Biller | undefined> {
    const found = this.billers.get(id);
    return Promise.resolve(found && { ...found });
  }

  findByCode(code: string): Promise<Biller | undefined> {
    for (const b of this.billers.values()) {
      if (b.code === code) return Promise.resolve({ ...b });
    }
    return Promise.resolve(undefined);
  }

  findAll(): Promise<Biller[]> {
    return Promise.resolve([...this.billers.values()].map((b) => ({ ...b })));
  }
}
