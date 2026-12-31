import axios, { type AxiosError, type AxiosRequestConfig } from 'axios';
import { z } from 'zod';
import { createKnowledgeError } from '@kb/contracts';
import type { LiteLlmKnowledgeCatalog } from '../../../shared/config/s5-litellm-config';
import type { UsagePrincipal } from '../../../shared/persistence/knowledge/usage-principal';
import type {
  S5ModelAdapterResponse,
  S5ModelInvocation,
  S5ModelInvocationAdapterPort,
} from '../application/s5-model-gateway.port';
import { S5ModelTransportError } from '../application/s5-model-gateway.port';
import { embeddingInputItems } from '../application/s5-model-gateway';
import type { ModelCatalogItem, ModelCatalogPort } from '../application/s5-model-ports';
import { modelCapabilities } from '../application/s5-model-ports';
import { parseModelResponse } from './s5-model-response.schema';
import {
  knowledgeUsageHeaders,
  USAGE_ATTRIBUTION_CALL_ID_HEADER,
  USAGE_ATTRIBUTION_METADATA_HEADER,
} from './s5-usage-attribution';

interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  data: T;
}

interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
}

class AxiosJsonTransport {
  async request<T = unknown>(input: HttpRequest): Promise<HttpResponse<T>> {
    const config: AxiosRequestConfig = {
      method: input.method,
      url: input.url,
      headers: input.headers,
      data: input.body,
      timeout: input.timeoutMs,
      responseType: 'json',
      validateStatus: () => true,
      transitional: { clarifyTimeoutError: true },
    };
    try {
      const response = await axios.request<T>(config);
      return {
        status: response.status,
        headers: response.headers as Record<string, string | string[] | undefined>,
        data: response.data,
      };
    } catch (error) {
      const axiosError = error as AxiosError;
      if (
        axiosError.code === 'ECONNABORTED' ||
        axiosError.code === 'ETIMEDOUT' ||
        axiosError.name === 'TimeoutError'
      ) {
        throw new S5ModelTransportError('timeout', null, null, 'litellm_timeout');
      }
      throw new S5ModelTransportError('provider', null, null, 'litellm_unavailable');
    }
  }
}

function endpoint(baseUrl: string, path: string): string {
  const url = new URL(baseUrl);
  const basePath = url.pathname.replace(/\/+$/, '');
  const suffix = path.startsWith('/v1/') ? path.slice(3) : path;
  url.pathname = `${basePath.endsWith('/v1') ? basePath : `${basePath}/v1`}${suffix}`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

function bearer(token: string): string {
  return token
    .trim()
    .replace(/^Bearer\s+/i, '')
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

function headers(
  token: string,
  context: { workspaceId: string; requestId: string; traceId: string },
) {
  return {
    Authorization: `Bearer ${bearer(token)}`,
    Accept: 'application/json',
    'X-Workspace-Id': context.workspaceId,
    'X-Request-Id': context.requestId,
    'X-Trace-Id': context.traceId,
  };
}

const ModelsSchema = z
  .object({
    data: z.array(z.object({ id: z.string().min(1) }).passthrough()),
  })
  .passthrough();

function catalogItem(
  model: LiteLlmKnowledgeCatalog['models'][number],
  authorized: boolean,
): ModelCatalogItem {
  const dimension = (model.dimension ?? null) as ModelCatalogItem['dimension'];
  return {
    modelId: model.id,
    displayName: model.displayName,
    provider: model.provider,
    type: model.type,
    capabilities: modelCapabilities({
      modelId: model.id,
      displayName: model.displayName,
      type: model.type,
      capabilities: model.capabilities,
      dimension,
      authorized,
    }),
    tags: model.tags ?? [],
    dimension,
    ...(model.limits ? { limits: model.limits } : {}),
    authorized,
  };
}

export class S5LiteLlmCatalogAdapter implements ModelCatalogPort {
  private readonly transport = new AxiosJsonTransport();

  constructor(
    private readonly input: {
      baseUrl: string;
      token: string;
      catalog: LiteLlmKnowledgeCatalog;
    },
  ) {}

  static configuredModels(
    catalog: LiteLlmKnowledgeCatalog,
    authorized: ReadonlySet<string>,
  ): ModelCatalogItem[] {
    return catalog.models.map((model) => catalogItem(model, authorized.has(model.id)));
  }

  async listModels(input: {
    workspaceId: string;
    requestId: string;
    traceId: string;
  }): Promise<ModelCatalogItem[]> {
    let response: HttpResponse;
    try {
      response = await this.transport.request({
        method: 'GET',
        url: endpoint(this.input.baseUrl, '/v1/models'),
        headers: headers(this.input.token, input),
        timeoutMs: 10_000,
      });
    } catch (error) {
      if (error instanceof S5ModelTransportError && error.kind === 'timeout') {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_DEPENDENCY_TIMEOUT',
          requestId: input.requestId,
          traceId: input.traceId,
          retryable: true,
          details: { operation: 'model_catalog' },
        });
      }
      throw createKnowledgeError({
        code: 'KNOWLEDGE_MODEL_FAILED',
        requestId: input.requestId,
        traceId: input.traceId,
        retryable: true,
        details: { operation: 'model_catalog' },
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_MODEL_FAILED',
        requestId: input.requestId,
        traceId: input.traceId,
        details: { operation: 'model_catalog', reason: 'gateway_auth_rejected' },
      });
    }
    if (response.status === 429) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_RATE_LIMITED',
        requestId: input.requestId,
        traceId: input.traceId,
        retryable: true,
        details: { operation: 'model_catalog' },
      });
    }
    if (response.status < 200 || response.status >= 300) {
      throw createKnowledgeError({
        code:
          response.status >= 500 ? 'KNOWLEDGE_MODEL_FAILED' : 'KNOWLEDGE_PROVIDER_CONTRACT_INVALID',
        requestId: input.requestId,
        traceId: input.traceId,
        retryable: response.status >= 500,
        details: { operation: 'model_catalog', upstreamStatus: response.status },
      });
    }
    const parsed = ModelsSchema.safeParse(response.data);
    if (!parsed.success) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_PROVIDER_CONTRACT_INVALID',
        requestId: input.requestId,
        traceId: input.traceId,
        details: { operation: 'model_catalog' },
      });
    }
    return S5LiteLlmCatalogAdapter.configuredModels(
      this.input.catalog,
      new Set(parsed.data.data.map((item) => item.id)),
    );
  }
}

function dataUrl(image: { bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' }): string {
  if (image.bytes.byteLength === 0 || image.bytes.byteLength > 10 * 1024 * 1024) {
    throw new S5ModelTransportError('validation', null, null, 'image_size_invalid');
  }
  const png =
    image.bytes.byteLength >= 8 &&
    Buffer.from(image.bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const jpeg =
    image.bytes.byteLength >= 3 &&
    image.bytes[0] === 0xff &&
    image.bytes[1] === 0xd8 &&
    image.bytes[2] === 0xff;
  if ((image.mimeType === 'image/png' && !png) || (image.mimeType === 'image/jpeg' && !jpeg)) {
    throw new S5ModelTransportError('validation', null, null, 'image_content_type_invalid');
  }
  return `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}`;
}

function publicImageUrl(url: string): string {
  if (/^data:image\/(?:png|jpeg);base64,/i.test(url) && url.length <= 14 * 1024 * 1024) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new S5ModelTransportError('validation', null, null, 'image_url_invalid');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new S5ModelTransportError('validation', null, null, 'image_url_invalid');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '[::1]'
  ) {
    throw new S5ModelTransportError('validation', null, null, 'image_url_private');
  }
  return url;
}

function visionMessages(input: Extract<S5ModelInvocation, { kind: 'vlm' }>): unknown[] {
  const images = [
    ...(input.imageUrls ?? []).map((url) => ({
      type: 'image_url',
      image_url: { url: publicImageUrl(url) },
    })),
    ...(input.imageData ?? []).map((image) => ({
      type: 'image_url',
      image_url: { url: dataUrl(image) },
    })),
  ];
  const messages = input.messages.map((message) =>
    typeof message === 'object' && message !== null
      ? { ...(message as Record<string, unknown>) }
      : message,
  );
  const last = messages.at(-1) as Record<string, unknown> | undefined;
  if (last?.role === 'user') {
    const content = Array.isArray(last.content)
      ? [...last.content, ...images]
      : [{ type: 'text', text: String(last.content ?? '') }, ...images];
    messages[messages.length - 1] = { ...last, content };
    return messages;
  }
  return [...messages, { role: 'user', content: images }];
}

function requestBody(input: S5ModelInvocation): unknown {
  switch (input.kind) {
    case 'llm':
      return { model: input.modelId, messages: input.messages, max_tokens: input.maxOutputTokens };
    case 'vlm':
      return {
        model: input.modelId,
        messages: visionMessages(input),
        ...(input.maxOutputTokens === undefined ? {} : { max_tokens: input.maxOutputTokens }),
      };
    case 'embedding': {
      const items = embeddingInputItems(input);
      if (items.some((item) => item.type !== 'text')) {
        throw new S5ModelTransportError('validation', null, null, 'image_embedding_not_supported');
      }
      const texts = items.flatMap((item) => (item.type === 'text' ? [item.text] : []));
      return {
        model: input.modelId,
        input: texts.length === 1 ? texts[0] : texts,
        dimensions: input.dimension,
      };
    }
    default:
      throw new S5ModelTransportError('validation', null, null, 'litellm_model_kind_not_supported');
  }
}

function retryAfter(headers: Record<string, string | string[] | undefined>): number | null {
  const raw = headers['retry-after'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1000, 5000) : null;
}

export class S5LiteLlmHttpAdapter implements S5ModelInvocationAdapterPort {
  private readonly transport = new AxiosJsonTransport();

  constructor(
    private readonly input: {
      baseUrl: string;
      token: string;
      /** Shared bridge root used only to derive the knowledge v2 signing key. */
      attributionSecret?: string;
    },
  ) {}

  async invoke<T = unknown>(
    invocation: S5ModelInvocation,
    context: {
      workspaceId: string;
      requestId: string;
      traceId: string;
      usagePrincipal: UsagePrincipal;
      taskId: string;
      callId: string;
    },
  ): Promise<S5ModelAdapterResponse<T>> {
    if (!['llm', 'vlm', 'embedding'].includes(invocation.kind)) {
      throw new S5ModelTransportError('validation', null, null, 'litellm_model_kind_not_supported');
    }
    const requestHeaders: Record<string, string> = {
      ...headers(this.input.token, context),
      'Content-Type': 'application/json',
    };
    const attribution = knowledgeUsageHeaders({
      rootSecret: this.input.attributionSecret,
      usagePrincipal: context.usagePrincipal,
      taskId: context.taskId,
      callId: context.callId,
    });
    requestHeaders[USAGE_ATTRIBUTION_METADATA_HEADER] = attribution.metadata;
    requestHeaders[USAGE_ATTRIBUTION_CALL_ID_HEADER] = attribution.callId;
    const response = await this.transport.request<T>({
      method: 'POST',
      url: endpoint(
        this.input.baseUrl,
        invocation.kind === 'embedding' ? '/v1/embeddings' : '/v1/chat/completions',
      ),
      headers: requestHeaders,
      body: requestBody(invocation),
      timeoutMs: invocation.kind === 'embedding' ? 60_000 : 120_000,
    });
    if (response.status === 401 || response.status === 403) {
      throw new S5ModelTransportError('auth', response.status, null, 'litellm_auth_rejected');
    }
    if (response.status === 404) {
      throw new S5ModelTransportError('contract', 404, null, 'litellm_model_unavailable');
    }
    if (response.status === 429) {
      throw new S5ModelTransportError(
        'rate_limit',
        response.status,
        retryAfter(response.headers),
        'litellm_rate_limited',
      );
    }
    if (response.status >= 500) {
      throw new S5ModelTransportError(
        'provider',
        response.status,
        retryAfter(response.headers),
        'litellm_unavailable',
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new S5ModelTransportError('contract', response.status, null, 'litellm_http_error');
    }
    try {
      const parsed = parseModelResponse({
        kind: invocation.kind,
        data: response.data,
        ...(invocation.kind === 'embedding' ? { dimension: invocation.dimension } : {}),
      });
      return {
        data: parsed.data as T,
        status: response.status,
        quantity: parsed.quantity,
        ...(parsed.quantityUnit ? { quantityUnit: parsed.quantityUnit } : {}),
        usage: parsed.usage,
      };
    } catch {
      throw new S5ModelTransportError(
        'contract',
        response.status,
        null,
        'litellm_response_invalid',
      );
    }
  }
}

/** Deterministic local adapter used only when external models are disabled. */
export class S5MockModelAdapter implements S5ModelInvocationAdapterPort {
  async invoke<T = unknown>(invocation: S5ModelInvocation): Promise<S5ModelAdapterResponse<T>> {
    if (invocation.kind === 'embedding') {
      const items = embeddingInputItems(invocation);
      const data = items.map((item, index) => {
        const stable = JSON.stringify(item);
        return {
          index,
          embedding: Array.from({ length: invocation.dimension }, (_, vectorIndex) => {
            const byte = Buffer.from(stable, 'utf8')[(index + vectorIndex) % stable.length] ?? 0;
            return vectorIndex === 0 ? 1 : ((byte - 127.5) / 127.5) * 0.01;
          }),
        };
      });
      return {
        data: { data, usage: { prompt_tokens: 0, completion_tokens: 0 } } as T,
        status: 200,
        quantity: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }
    if (invocation.kind === 'llm' || invocation.kind === 'vlm') {
      const content = JSON.stringify(
        invocation.kind === 'vlm'
          ? {
              messages: invocation.messages,
              imageUrls: invocation.imageUrls,
              imageCount: invocation.imageData?.length ?? 0,
            }
          : { messages: invocation.messages },
      );
      const planner = content.includes('Return only a JSON object with queries');
      const message =
        invocation.kind === 'vlm'
          ? JSON.stringify({
              caption: `mock caption ${Buffer.from(content).toString('base64url').slice(0, 12)}`,
            })
          : planner
            ? JSON.stringify({ queries: ['mock deep query'], sufficient: true })
            : 'mock response';
      return {
        data: {
          choices: [{ message: { content: message } }],
          usage: { prompt_tokens: 0, completion_tokens: 0 },
        } as T,
        status: 200,
        quantity: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }
    if (invocation.kind === 'tts') {
      return {
        data: { audio: new Uint8Array(), mimeType: 'audio/mpeg' } as T,
        status: 200,
        quantity: 0,
        quantityUnit: 'character',
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }
    if (invocation.kind === 'stt') {
      return {
        data: { text: 'mock transcript' } as T,
        status: 200,
        quantity: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }
    return {
      data: { results: [] } as T,
      status: 200,
      quantity: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}
