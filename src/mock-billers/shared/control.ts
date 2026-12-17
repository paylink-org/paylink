import {
  jsonResponse,
  parseJson,
  type MockRequest,
  type MockResponse,
} from './mock-server.js';

export interface ControllableMock<TConfig> {
  readonly config: TConfig;
  applyConfig(patch: Partial<TConfig>): void;
  reset(): void;
}

// Shared runtime switches: GET/POST /_control and POST /_reset.
export function handleControl<TConfig>(
  mock: ControllableMock<TConfig>,
  request: MockRequest,
): MockResponse | undefined {
  if (request.path === '/_control' && request.method === 'GET') {
    return jsonResponse(200, mock.config);
  }
  if (request.path === '/_control' && request.method === 'POST') {
    const patch = parseJson<Partial<TConfig>>(request.rawBody);
    if (!patch || typeof patch !== 'object') {
      return jsonResponse(400, { error: 'INVALID_CONTROL_BODY' });
    }
    mock.applyConfig(patch);
    return jsonResponse(200, mock.config);
  }
  if (request.path === '/_reset' && request.method === 'POST') {
    mock.reset();
    return jsonResponse(200, mock.config);
  }
  return undefined;
}
