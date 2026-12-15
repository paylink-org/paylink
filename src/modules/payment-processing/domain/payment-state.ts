export enum PaymentState {
  Initiated = 'Initiated',
  FundsHeld = 'FundsHeld',
  SentToBiller = 'SentToBiller',
  Completed = 'Completed',
  Rejected = 'Rejected',
  Failed = 'Failed',
  Unknown = 'Unknown',
  Refunded = 'Refunded',
}
