import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
}

export interface MockResponse {
  status: number;
  body?: string;
  contentType?: string;
}

export type MockHandler = (
  request: MockRequest,
) => Promise<MockResponse> | MockResponse;

export const jsonResponse = (status: number, data: unknown): MockResponse => ({
  status,
  body: JSON.stringify(data),
  contentType: 'application/json',
});

export const sleep = (ms: number): Promise<void> =>
  ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();

export const parseJson = <T>(rawBody: string): T | undefined => {
  try {
    return JSON.parse(rawBody) as T;
  } catch {
    return undefined;
  }
};

export class MockServer {
  private readonly server: Server;

  constructor(handler: MockHandler) {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const path = new URL(req.url ?? '/', 'http://mock.local').pathname;
        const request: MockRequest = {
          method: req.method ?? 'GET',
          path,
          headers: req.headers,
          rawBody: Buffer.concat(chunks).toString('utf8'),
        };
        void Promise.resolve(handler(request))
          .catch((): MockResponse =>
            jsonResponse(500, { error: 'MOCK_INTERNAL_ERROR' }),
          )
          .then((response) => {
            res.writeHead(response.status, {
              'Content-Type': response.contentType ?? 'application/json',
            });
            res.end(response.body ?? '');
          });
      });
    });
  }

  listen(port: number, host = '0.0.0.0'): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () =>
        resolve((this.server.address() as AddressInfo).port),
      );
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}
