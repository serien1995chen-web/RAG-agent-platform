import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  S5LiteLlmCatalogAdapter,
  S5LiteLlmHttpAdapter,
} from '../../src/modules/knowledge/adapter/s5-litellm.adapter';
import {
  loadS5LiteLlmConfig,
  type LiteLlmKnowledgeCatalog,
} from '../../src/shared/config/s5-litellm-config';
import { S5ModelTransportError } from '../../src/modules/knowledge/application/s5-model-gateway.port';
import {
  deriveUsageAttributionKey,
  USAGE_ATTRIBUTION_METADATA_HEADER,
  USAGE_ATTRIBUTION_CALL_ID_HEADER,
  type KnowledgeUsageAttributionClaimV2,
} from '../../src/modules/knowledge/adapter/s5-usage-attribution';
import {
  accountUsagePrincipal,
  serviceUsagePrincipal,
} from '../../src/shared/persistence/knowledge/usage-principal';

const catalog: LiteLlmKnowledgeCatalog = {
  schemaVersion: 1,
  models: [
    {
      id: 'embedding.text-embedding-v4-1024',
      displayName: 'Embedding v4',
      provider: 'LiteLLM',
      type: 'embedding',
      capabilities: ['text-embedding'],
      dimension: 1024,
      limits: { maxToken: 8192 },
    },
    {
      id: 'llm.deepseek-v4-pro',
      displayName: 'DeepSeek V4 Pro',
      provider: 'LiteLLM',
      type: 'llm',
      capabilities: ['chat'],
    },
    {
      id: 'llm.kimi-k3',
      displayName: 'Kimi K3',
      provider: 'LiteLLM',
      type: 'llm',
      capabilities: ['chat', 'vision'],
    },
  ],
  defaults: {
    embedding: 'embedding.text-embedding-v4-1024',
    textLLM: 'llm.deepseek-v4-pro',
    imageLLM: 'llm.kimi-k3',
  },
};

const serviceContext = {
  workspaceId: 'ws',
  requestId: 'request-service',
  traceId: 'trace',
  usagePrincipal: serviceUsagePrincipal({ workspaceId: 'ws', serviceId: 'knowledge:test' }),
  taskId: 'task-service',
  callId: 'call-service',
};

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      ),
  );
});

async function server(handler: Parameters<typeof createServer>[0]): Promise<string> {
  const instance = createServer(handler);
  servers.push(instance);
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve));
  const address = instance.address();
  if (!address || typeof address === 'string') throw new Error('missing test address');
  return `http://127.0.0.1:${address.port}`;
}

describe('S5 LiteLLM model contract', () => {
  it('loads the versioned server catalog and requires a secret reference', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kb-litellm-'));
    const file = join(directory, 'models.json');
    await writeFile(file, JSON.stringify(catalog));
    const config = loadS5LiteLlmConfig({
      KB_EXTERNAL_MODEL_MODE: 'real',
      LITELLM_BASE_URL: 'http://127.0.0.1:4000',
      LITELLM_API_KEY_REF: 'env:LITELLM_KNOWLEDGE_API_KEY',
      KB_MODEL_CATALOG_FILE: file,
    });
    expect(config.baseUrl).toBe('http://127.0.0.1:4000');
    expect(config.catalog?.models).toHaveLength(3);
  });

  it('intersects server capabilities with the virtual-key model list', async () => {
    const baseUrl = await server((request, response) => {
      expect(request.headers.authorization).toBe('Bearer test-key');
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          data: [
            { id: 'embedding.text-embedding-v4-1024' },
            { id: 'llm.kimi-k3' },
            { id: 'other' },
          ],
        }),
      );
    });
    const models = await new S5LiteLlmCatalogAdapter({
      baseUrl,
      token: 'test-key',
      catalog,
    }).listModels({ workspaceId: 'ws', requestId: 'request', traceId: 'trace' });
    expect(models.map(({ modelId, authorized }) => ({ modelId, authorized }))).toEqual([
      { modelId: 'embedding.text-embedding-v4-1024', authorized: true },
      { modelId: 'llm.deepseek-v4-pro', authorized: false },
      { modelId: 'llm.kimi-k3', authorized: true },
    ]);
  });

  it('sends the server dimension and accepts only matching batch vectors', async () => {
    let body: Record<string, unknown> | undefined;
    const baseUrl = await server((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(chunk as Buffer));
      request.on('end', () => {
        body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            data: [
              { index: 0, embedding: Array(1024).fill(0.1) },
              { index: 1, embedding: Array(1024).fill(0.2) },
            ],
            usage: { prompt_tokens: 2 },
          }),
        );
      });
    });
    const result = await new S5LiteLlmHttpAdapter({ baseUrl, token: 'test-key' }).invoke(
      {
        kind: 'embedding',
        modelId: 'embedding.text-embedding-v4-1024',
        input: [
          { type: 'text', text: 'alpha' },
          { type: 'text', text: 'beta' },
        ],
        dimension: 1024,
      },
      serviceContext,
    );
    expect(body).toMatchObject({
      model: 'embedding.text-embedding-v4-1024',
      input: ['alpha', 'beta'],
      dimensions: 1024,
    });
    expect(result.status).toBe(200);
  });

  it('signs explicit account calls and marks service calls without an account signature', async () => {
    const rootSecret = '0123456789abcdef0123456789abcdef';
    const observed: Array<string | undefined> = [];
    const observedCallIds: Array<string | undefined> = [];
    const baseUrl = await server((request, response) => {
      const header = request.headers[USAGE_ATTRIBUTION_METADATA_HEADER];
      observed.push(Array.isArray(header) ? header[0] : header);
      const call = request.headers[USAGE_ATTRIBUTION_CALL_ID_HEADER];
      observedCallIds.push(Array.isArray(call) ? call[0] : call);
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          data: [{ index: 0, embedding: Array(1024).fill(0.1) }],
          usage: { prompt_tokens: 1 },
        }),
      );
    });
    const adapter = new S5LiteLlmHttpAdapter({
      baseUrl,
      token: 'test-key',
      attributionSecret: rootSecret,
    });
    const invocation = {
      kind: 'embedding' as const,
      modelId: 'embedding.text-embedding-v4-1024',
      input: [{ type: 'text' as const, text: 'alpha' }],
      dimension: 1024 as const,
    };
    await adapter.invoke(invocation, {
      workspaceId: 'ws',
      requestId: 'request-personal',
      traceId: 'trace',
      usagePrincipal: accountUsagePrincipal({
        workspaceId: 'ws',
        accountId: 'account-a',
        memberId: 'member-a',
        requestId: 'request-personal',
      }),
      taskId: 'task-a',
      callId: 'call-a',
    });
    await adapter.invoke(invocation, serviceContext);
    const personalEnvelope = JSON.parse(observed[0]!) as {
      dsh_usage: KnowledgeUsageAttributionClaimV2;
    };
    const serviceEnvelope = JSON.parse(observed[1]!) as Record<string, unknown>;
    expect(serviceEnvelope.dsh_usage).toBeUndefined();
    expect(serviceEnvelope.knowledge_service).toMatchObject({
      serviceId: 'knowledge:test',
      taskId: 'task-service',
      callId: 'call-service',
    });
    expect(observedCallIds).toEqual(['call-a', 'call-service']);
    const claim = personalEnvelope.dsh_usage;
    expect(claim).toMatchObject({
      version: 2,
      producer: 'knowledge',
      accountId: 'account-a',
      taskId: 'task-a',
      callId: 'call-a',
    });
    const canonical = JSON.stringify([
      claim.version,
      claim.producer,
      claim.accountId,
      claim.taskId,
      claim.callId,
      claim.issuedAt,
    ]);
    const expected = createHmac('sha256', deriveUsageAttributionKey(rootSecret, 'knowledge', 2))
      .update(canonical)
      .digest('base64url');
    expect(claim.signature).toBe(expected);
  });

  it('rejects a personal call without signing configuration before creating a request', async () => {
    let called = false;
    const baseUrl = await server((_request, response) => {
      called = true;
      response.end();
    });
    await expect(
      new S5LiteLlmHttpAdapter({ baseUrl, token: 'test-key' }).invoke(
        {
          kind: 'embedding',
          modelId: 'embedding.text-embedding-v4-1024',
          input: [{ type: 'text', text: 'alpha' }],
          dimension: 1024,
        },
        {
          ...serviceContext,
          usagePrincipal: accountUsagePrincipal({
            workspaceId: 'ws',
            accountId: 'account-a',
            memberId: 'member-a',
            requestId: 'request-personal',
          }),
        },
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'usage_attribution_secret_missing' } } },
    });
    expect(called).toBe(false);
  });

  it('rejects mismatched vector dimensions as a contract failure', async () => {
    const baseUrl = await server((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          data: [{ index: 0, embedding: Array(768).fill(0.1) }],
          usage: { prompt_tokens: 1 },
        }),
      );
    });
    await expect(
      new S5LiteLlmHttpAdapter({ baseUrl, token: 'test-key' }).invoke(
        {
          kind: 'embedding',
          modelId: 'embedding.text-embedding-v4-1024',
          input: [{ type: 'text', text: 'alpha' }],
          dimension: 1024,
        },
        serviceContext,
      ),
    ).rejects.toMatchObject({ kind: 'contract', safeReason: 'litellm_response_invalid' });
  });

  it('never sends unsupported model kinds to the gateway', async () => {
    let called = false;
    const baseUrl = await server((_request, response) => {
      called = true;
      response.end();
    });
    await expect(
      new S5LiteLlmHttpAdapter({ baseUrl, token: 'test-key' }).invoke(
        {
          kind: 'rerank',
          modelId: 'rerank',
          query: 'q',
          candidates: [],
        },
        serviceContext,
      ),
    ).rejects.toBeInstanceOf(S5ModelTransportError);
    expect(called).toBe(false);
  });
});
