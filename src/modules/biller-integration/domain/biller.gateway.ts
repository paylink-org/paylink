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
  | { status: 'completed'; billerReference: string }
  | { status: 'failed'; reason: string }
  | { status: 'accepted'; billerReference: string }
  | { status: 'unknown'; billerReference: string };

export interface BillerGateway {
  readonly billerCode: string;
  inquire(reference: string): Promise<BillerInquiry>;
  submitPayment(request: BillerPaymentRequest): Promise<BillerPaymentResult>;
  requery(paymentReference: string): Promise<BillerPaymentResult>;
}
