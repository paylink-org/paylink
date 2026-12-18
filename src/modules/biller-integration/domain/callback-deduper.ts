export interface BillerCallback {
  paymentReference: string;
  status: 'success' | 'failed';
}

export type CallbackOutcome = 'applied' | 'duplicate' | 'conflict';

/** Applies the first callback per payment; repeats are ignored and logged. */
export class CallbackDeduper {
  private readonly applied = new Map<string, BillerCallback['status']>();

  constructor(private readonly log: (message: string) => void) {}

  handle(callback: BillerCallback): CallbackOutcome {
    const first = this.applied.get(callback.paymentReference);
    if (first === undefined) {
      this.applied.set(callback.paymentReference, callback.status);
      return 'applied';
    }
    if (first === callback.status) {
      this.log(`Duplicate callback ignored for ${callback.paymentReference}`);
      return 'duplicate';
    }
    this.log(
      `Conflicting callback ignored for ${callback.paymentReference}: first ${first}, then ${callback.status}`,
    );
    return 'conflict';
  }
}
