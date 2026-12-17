export enum PaymentState {
  Initiated = 'Initiated',
  FundsHeld = 'FundsHeld',
  SentToBiller = 'SentToBiller',
  Completed = 'Completed',
  Failed = 'Failed',
  Unknown = 'Unknown',
  Rejected = 'Rejected',
  Refunded = 'Refunded',
}
