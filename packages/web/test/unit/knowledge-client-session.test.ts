import { afterEach, describe, expect, it, vi } from 'vitest';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function session(): Response {
  return json(200, {
    workspaceId: 'ws-session',
    memberId: 'member-session',
    scopes: ['knowledge:read'],
    isWorkspaceOwner: false,
    expiresIn: 3600,
  });
}

function unauthorized(): Response {
  return json(401, {
    success: false,
    error: {
      code: 'KNOWLEDGE_AUTH_REQUIRED',
      message: 'A valid JWT or API Key is required.',
      retryable: false,
      details: {},
    },
    requestId: 'request-auth',
    traceId: 'trace-auth',
  });
}

function success(): Response {
  return json(200, {
    success: true,
    data: { items: [] },
    requestId: 'request-ok',
    traceId: 'trace-ok',
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('knowledge console session recovery', () => {
  it('refreshes the console session once after a 401 and retries the request', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(success());
    vi.stubGlobal('fetch', fetchMock);
    const { knowledgeRequest } = await import('../../src/client/knowledge-client');

    await expect(knowledgeRequest('/v1/knowledge/spaces')).resolves.toEqual({ items: [] });
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      '/api/console/session',
      '/v1/knowledge/spaces',
      '/api/console/session',
      '/v1/knowledge/spaces',
    ]);
  });

  it('stops after one refresh when the retried request remains unauthorized', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(unauthorized());
    vi.stubGlobal('fetch', fetchMock);
    const { knowledgeRequest, KnowledgeRequestError } =
      await import('../../src/client/knowledge-client');

    await expect(knowledgeRequest('/v1/knowledge/spaces')).rejects.toBeInstanceOf(
      KnowledgeRequestError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
