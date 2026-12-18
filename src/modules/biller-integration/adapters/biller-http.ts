import { BillerUnavailableError } from './biller-errors.js';

export interface BillerAdapterConfig {
  baseUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export interface BillerHttpResponse {
  status: number;
  body: string;
}

// Each adapter calls this with its own timeout, so a slow biller only
// delays its own requests. Any transport failure becomes BillerUnavailableError.
export async function billerHttp(
  billerCode: string,
  config: BillerAdapterConfig,
  path: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
): Promise<BillerHttpResponse> {
  const doFetch = config.fetch ?? fetch;
  try {
    const response = await doFetch(`${config.baseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new BillerUnavailableError(
      billerCode,
      timedOut
        ? `no answer within ${config.timeoutMs} ms`
        : error instanceof Error
          ? error.message
          : 'request failed',
    );
  }
}

export function parseJsonBody<T>(body: string): T | undefined {
  try {
    return JSON.parse(body) as T;
  } catch {
    return undefined;
  }
}
