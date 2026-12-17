export class IdempotencyConflictError extends Error {
  constructor(customerId: string, key: string) {
    super(
      `Idempotency key "${key}" for customer "${customerId}" was already used with a different payload`,
    );
    this.name = 'IdempotencyConflictError';
  }
}

interface IdempotencyRecord<T> {
  payloadHash: string;
  pending?: Promise<T>;
  result?: T;
  completed: boolean;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === 'object') {
    if (value instanceof Date) {
      return value.toISOString();
    }
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        const item = (value as Record<string, unknown>)[key];
        if (item !== undefined) {
          result[key] = canonicalize(item);
        }
        return result;
      }, {});
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

export class IdempotencyRegistry<T> {
  private readonly records = new Map<string, IdempotencyRecord<T>>();

  async execute(
    customerId: string,
    key: string,
    payload: unknown,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    if (!customerId.trim()) {
      throw new Error('A customer id is required for idempotent requests');
    }
    if (!key.trim()) {
      throw new Error('An idempotency key is required');
    }

    const payloadHash = JSON.stringify(canonicalize(payload));
    const recordKey = `${customerId.length}:${customerId}${key}`;
    const existing = this.records.get(recordKey);

    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        throw new IdempotencyConflictError(customerId, key);
      }
      if (existing.completed) {
        return existing.result as T;
      }
      return existing.pending as Promise<T>;
    }

    const record: IdempotencyRecord<T> = {
      payloadHash,
      completed: false,
    };
    record.pending = Promise.resolve()
      .then(operation)
      .then((result) => {
        record.result = result;
        record.completed = true;
        record.pending = undefined;
        return result;
      })
      .catch((error: unknown) => {
        if (this.records.get(recordKey) === record) {
          this.records.delete(recordKey);
        }
        throw error;
      });

    this.records.set(recordKey, record);
    return record.pending;
  }
}
