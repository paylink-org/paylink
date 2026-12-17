// Thrown when a biller code has no adapter registered in the factory.
export class BillerNotConfiguredError extends Error {
  constructor(
    readonly billerCode: string,
    configuredCodes: string[],
  ) {
    super(
      `No biller adapter is configured for code "${billerCode}". Configured codes: ${
        configuredCodes.join(', ') || 'none'
      }.`,
    );
    this.name = 'BillerNotConfiguredError';
  }
}

// The biller did not give a usable answer (timeout, network error, 5xx).
// For payments this means the outcome is unknown, not failed.
export class BillerUnavailableError extends Error {
  constructor(
    readonly billerCode: string,
    message: string,
  ) {
    super(`${billerCode} is unavailable: ${message}`);
    this.name = 'BillerUnavailableError';
  }
}

// The biller answered an inquiry with a definite refusal (e.g. unknown account).
export class BillerInquiryRejectedError extends Error {
  constructor(
    readonly billerCode: string,
    readonly reason: string,
  ) {
    super(`${billerCode} rejected the inquiry: ${reason}`);
    this.name = 'BillerInquiryRejectedError';
  }
}
