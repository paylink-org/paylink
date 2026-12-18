export interface BillerInquiry {
  billerReference: string;
  amountMinor: bigint;
  currency: 'EGP';
}

export interface BillerPaymentRequest {
  paymentReference: string;
  billerReference: string;
  amountMinor: bigint;
  customerInput: Record<string, string>;
}

export type BillerPaymentResult =
  | { status: 'completed'; billerReference: string; amountMinor?: bigint }
  | { status: 'failed'; reason: string; amountMinor?: bigint }
  | { status: 'accepted'; billerReference: string; amountMinor?: bigint }
  | { status: 'unknown'; billerReference: string; amountMinor?: bigint };

export interface BillerGateway {
  readonly billerCode: string;
  inquire(reference: string): Promise<BillerInquiry>;
  submitPayment(request: BillerPaymentRequest): Promise<BillerPaymentResult>;
  requery(paymentReference: string): Promise<BillerPaymentResult>;
}
