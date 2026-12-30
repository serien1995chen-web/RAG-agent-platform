import { randomUUID } from 'node:crypto';
import { createKnowledgeError, type KnowledgeErrorCode } from '@kb/contracts';
import {
  parseUsagePrincipal,
  requireModelAttribution,
} from '../../../shared/persistence/knowledge/usage-principal';
import type { ModelCatalogItem, ModelCatalogPort, S5ModelType } from './s5-model-ports';
import type {
  S5GatewayResult,
  S5GatewayUsageFact,
  S5EmbeddingInputItem,
  S5KeyedLimiterPort,
  S5ModelGatewayPort,
  S5ModelGatewayRequest,
  S5ModelInvocation,
  S5ModelInvocationAdapterPort,
  S5ModelTransportError,
  S5UsageRecorderPort,
  S5UsageUnit,
  S10ModelQuotaPort,
} from './s5-model-gateway.port';
import { ZERO_V1_PRICING, type S10PricingProfile } from '../../../shared/config/s10-profiles';
import { computeUsagePointsMicros } from '../domain/s10-usage';
import { S5ModelTransportError as TransportError } from './s5-model-gateway.port';

const MAX_INPUT_TOKENS = 32_000;
const MAX_OUTPUT_TOKENS = 4_096;
const MAX_EMBEDDING_TEXTS = 64;
const MAX_EMBEDDING_TOKENS = 8_192;
const MAX_RERANK_CANDIDATES = 100;
const MAX_RERANK_TOKENS = 16_000;
const MAX_VLM_IMAGES = 10;
const MAX_STT_BYTES = 100 * 1024 * 1024;
const MAX_TTS_CHARS = 5_000;

class PassthroughLimiter implements S5KeyedLimiterPort {
  run<T>(_key: string, work: () => Promise<T>): Promise<T> {
    return work();
  }
}

function modelKind(invocation: S5ModelInvocation): S5ModelType {
  return invocation.kind;
}

function usageUnit(kind: S5ModelType): S5UsageUnit {
  if (kind === 'llm' || kind === 'vlm' || kind === 'embedding' || kind === 'rerank') {
    return 'token';
  }
  if (kind === 'stt' || kind === 'tts') return 'second';
  return 'request';
}

function approximateTokens(text: string | undefined): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil([...text].length / 4));
}

export function estimateInvocationPointsMicros(
  invocation: S5ModelInvocation,
  pricing: S10PricingProfile,
): number {
  const base = { status: 200, intent: false, pricing } as const;
  switch (invocation.kind) {
    case 'llm':
      return computeUsagePointsMicros({
        ...base,
        kind: 'llm',
        quantity: MAX_INPUT_TOKENS + invocation.maxOutputTokens,
        unit: 'token',
        inputTokens: MAX_INPUT_TOKENS,
        outputTokens: invocation.maxOutputTokens,
      });
    case 'vlm': {
      const imageCount = (invocation.imageUrls?.length ?? 0) + (invocation.imageData?.length ?? 0);
      const inputTokens = MAX_INPUT_TOKENS + imageCount * 1_000;
      const outputTokens =
        invocation.maxOutputTokens === undefined ? MAX_OUTPUT_TOKENS : invocation.maxOutputTokens;
      return computeUsagePointsMicros({
        ...base,
        kind: 'vlm',
        quantity: inputTokens + outputTokens,
        unit: 'token',
        inputTokens,
        outputTokens,
      });
    }
    case 'embedding':
      return computeUsagePointsMicros({
        ...base,
        kind: 'embedding',
        quantity: MAX_EMBEDDING_TOKENS,
        unit: 'token',
        inputTokens: MAX_EMBEDDING_TOKENS,
      });
    case 'rerank':
      return computeUsagePointsMicros({
        ...base,
        kind: 'rerank',
        quantity: MAX_RERANK_TOKENS,
        unit: 'token',
        inputTokens: MAX_RERANK_TOKENS,
      });
    case 'stt':
      return computeUsagePointsMicros({
        ...base,
        kind: 'stt',
        quantity: invocation.audioUrl ? 0 : Math.ceil((invocation.audio?.byteLength ?? 0) / 16_000),
        unit: 'second',
      });
    case 'tts':
      return computeUsagePointsMicros({
        ...base,
        kind: 'tts',
        quantity: Math.ceil([...invocation.text].length / 10),
        unit: 'second',
      });
  }
}

export function embeddingInputItems(invocation: {
  input?: readonly S5EmbeddingInputItem[];
  texts?: readonly string[];
}): S5EmbeddingInputItem[] {
  if (invocation.input !== undefined) return [...invocation.input];
  return (invocation.texts ?? []).map((text) => ({ type: 'text', text }));
}

function validateBudget(invocation: S5ModelInvocation, requestId: string, traceId: string): void {
  const fail = (details: Record<string, unknown>) => {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_VALIDATION_FAILED',
      requestId,
      traceId,
      details,
    });
  };
  switch (invocation.kind) {
    case 'llm':
      if (approximateTokens(JSON.stringify(invocation.messages)) > MAX_INPUT_TOKENS) {
        fail({ field: 'messages', maxTokens: MAX_INPUT_TOKENS });
      }
      if (
        !Number.isInteger(invocation.maxOutputTokens) ||
        invocation.maxOutputTokens < 1 ||
        invocation.maxOutputTokens > MAX_OUTPUT_TOKENS
      ) {
        fail({ field: 'maxOutputTokens', min: 1, max: MAX_OUTPUT_TOKENS });
      }
      break;
    case 'vlm':
      if (
        (invocation.imageUrls?.length ?? 0) + (invocation.imageData?.length ?? 0) >
        MAX_VLM_IMAGES
      ) {
        fail({ field: 'images', max: MAX_VLM_IMAGES });
      }
      if (
        invocation.maxOutputTokens !== undefined &&
        (!Number.isInteger(invocation.maxOutputTokens) ||
          invocation.maxOutputTokens < 1 ||
          invocation.maxOutputTokens > MAX_OUTPUT_TOKENS)
      ) {
        fail({ field: 'maxOutputTokens', min: 1, max: MAX_OUTPUT_TOKENS });
      }
      break;
    case 'embedding': {
      const items = embeddingInputItems(invocation);
      if (items.length < 1 || items.length > MAX_EMBEDDING_TEXTS) {
        fail({ field: 'input', min: 1, max: MAX_EMBEDDING_TEXTS });
      }
      if (
        items.some((item) =>
          item.type === 'text'
            ? item.text.trim().length === 0
            : item.type === 'image_bytes'
              ? item.bytes.byteLength === 0 || item.bytes.byteLength > 10 * 1024 * 1024
              : !/^https?:\/\//i.test(item.image_url.url),
        )
      ) {
        fail({ field: 'input', reason: 'invalid_embedding_input_item' });
      }
      if (
        items.reduce(
          (sum, item) => sum + (item.type === 'text' ? approximateTokens(item.text) : 0),
          0,
        ) > MAX_EMBEDDING_TOKENS
      ) {
        fail({ field: 'input', maxTokens: MAX_EMBEDDING_TOKENS });
      }
      break;
    }
    case 'rerank':
      if (
        invocation.candidates.length < 1 ||
        invocation.candidates.length > MAX_RERANK_CANDIDATES
      ) {
        fail({ field: 'candidates', min: 1, max: MAX_RERANK_CANDIDATES });
      }
      if (
        approximateTokens(invocation.query) +
          approximateTokens(JSON.stringify(invocation.candidates)) >
        MAX_RERANK_TOKENS
      ) {
        fail({ field: 'candidates', maxTokens: MAX_RERANK_TOKENS });
      }
      break;
    case 'stt':
      if (
        invocation.audioUrl &&
        (!/^https?:\/\//i.test(invocation.audioUrl) || invocation.audioUrl.length > 8_192)
      ) {
        fail({ field: 'audioUrl', reason: 'invalid_audio_url' });
      }
      if (!invocation.audioUrl && !invocation.audio) {
        fail({ field: 'audio', reason: 'required' });
      }
      if (invocation.audio && invocation.audio.byteLength > MAX_STT_BYTES) {
        fail({ field: 'audio', maxBytes: MAX_STT_BYTES });
      }
      break;
    case 'tts':
      if ([...invocation.text].length > MAX_TTS_CHARS) {
        fail({ field: 'text', maxCharacters: MAX_TTS_CHARS });
      }
      break;
  }
}

function resultTypeOk(model: ModelCatalogItem, kind: S5ModelType): boolean {
  if (!model.authorized) return false;
  if (model.type === kind) return true;
  return kind === 'vlm' && model.type === 'llm' && model.capabilities.includes('vision');
}

function transportCode(kind: S5ModelTransportError['kind']): KnowledgeErrorCode {
  if (kind === 'auth') return 'KNOWLEDGE_MODEL_FAILED';
  if (kind === 'rate_limit') return 'KNOWLEDGE_RATE_LIMITED';
  if (kind === 'timeout') return 'KNOWLEDGE_DEPENDENCY_TIMEOUT';
  if (kind === 'contract') return 'KNOWLEDGE_PROVIDER_CONTRACT_INVALID';
  if (kind === 'validation') return 'KNOWLEDGE_VALIDATION_FAILED';
  return 'KNOWLEDGE_MODEL_FAILED';
}

function transportRetryable(kind: S5ModelTransportError['kind']): boolean {
  return kind === 'rate_limit' || kind === 'timeout' || kind === 'provider';
}

function transportFailure(
  error: S5ModelTransportError,
  request: S5ModelGatewayRequest,
  details: Record<string, unknown> = {},
) {
  return createKnowledgeError({
    code: transportCode(error.kind),
    requestId: request.requestId,
    traceId: request.traceId,
    retryable: transportRetryable(error.kind),
    details: {
      modelId: request.modelId,
      actualModelId: String(details.actualModelId ?? request.modelId),
      upstreamStatus: error.status,
      errorKind: error.kind,
      ...details,
    },
  });
}

export class S5ModelGateway implements S5ModelGatewayPort {
  constructor(
    private readonly input: {
      catalog: ModelCatalogPort;
      adapter: S5ModelInvocationAdapterPort;
      usage: S5UsageRecorderPort;
      quotaGate?: S10ModelQuotaPort;
      pricing?: S10PricingProfile;
      limiter?: S5KeyedLimiterPort;
      maxAttempts?: number;
      sleep?: (ms: number) => Promise<void>;
      provider?: string;
    },
  ) {}

  private async selectModels(
    request: S5ModelGatewayRequest,
  ): Promise<{ primary: ModelCatalogItem; fallbacks: ModelCatalogItem[] }> {
    const models = await this.input.catalog.listModels({
      workspaceId: request.workspaceId,
      requestId: request.requestId,
      traceId: request.traceId,
    });
    const kind = modelKind(request);
    const primary = models.find(
      (model) => model.modelId === request.modelId && resultTypeOk(model, kind),
    );
    if (!primary) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_VALIDATION_FAILED',
        requestId: request.requestId,
        traceId: request.traceId,
        details: {
          field: 'modelId',
          modelId: request.modelId,
          reason: 'not_authorized_for_type',
        },
      });
    }
    const fallbacks = (request.fallbackModelIds ?? [])
      .map((modelId) => models.find((model) => model.modelId === modelId))
      .filter((model): model is ModelCatalogItem =>
        model !== undefined ? resultTypeOk(model, kind) : false,
      )
      .filter((model) => model.modelId !== primary.modelId);
    return { primary, fallbacks };
  }

  async invoke<T = unknown>(request: S5ModelGatewayRequest): Promise<S5GatewayResult<T>> {
    const contextAttribution = requireModelAttribution(request.context);
    const usagePrincipal = parseUsagePrincipal(
      request.usagePrincipal ?? contextAttribution.usagePrincipal,
    );
    const taskId = request.taskId ?? contextAttribution.taskId;
    if (
      usagePrincipal.workspaceId !== request.workspaceId ||
      request.context.workspaceId !== request.workspaceId
    ) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_VALIDATION_FAILED',
        requestId: request.requestId,
        traceId: request.traceId,
        details: { field: 'workspaceId', reason: 'tenant_mismatch' },
      });
    }
    validateBudget(request, request.requestId, request.traceId);
    const limiter = this.input.limiter ?? new PassthroughLimiter();
    return limiter.run(request.workspaceId, async () => {
      const { primary, fallbacks } = await this.selectModels(request);
      const candidates = [primary, ...fallbacks];
      const maxAttempts = Math.max(1, Math.min(this.input.maxAttempts ?? 3, 3));
      let candidateIndex = 0;
      let fallbackUsed = false;
      let lastError: S5ModelTransportError | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      let quantity = 0;
      const execute = async () => {
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          const candidate = candidates[Math.min(candidateIndex, candidates.length - 1)]!;
          const currentInvocation = {
            ...request,
            modelId: candidate.modelId,
          } as S5ModelInvocation;
          const modelCallId = randomUUID();
          try {
            await this.recordUsage(
              request,
              candidate,
              attempt,
              modelCallId,
              0,
              0,
              0,
              null,
              fallbackUsed,
              true,
            );
            const parsed = await this.input.adapter.invoke<unknown>(currentInvocation, {
              workspaceId: request.workspaceId,
              requestId: request.requestId,
              traceId: request.traceId,
              usagePrincipal,
              taskId,
              callId: modelCallId,
            });
            await this.recordUsage(
              request,
              candidate,
              attempt,
              modelCallId,
              parsed.quantity,
              parsed.usage.inputTokens,
              parsed.usage.outputTokens,
              parsed.status,
              fallbackUsed,
              false,
              parsed.quantityUnit,
            );
            inputTokens += parsed.usage.inputTokens;
            outputTokens += parsed.usage.outputTokens;
            quantity = parsed.quantity;
            return {
              data: parsed.data as T,
              actualModelId: candidate.modelId,
              attempts: attempt,
              fallbackUsed,
              degraded: candidate.modelId !== request.modelId,
              usage: { inputTokens, outputTokens, quantity },
            };
          } catch (error) {
            if (!(error instanceof TransportError)) {
              await this.recordUsage(
                request,
                candidate,
                attempt,
                modelCallId,
                0,
                0,
                0,
                null,
                fallbackUsed,
                false,
              );
              throw error;
            }
            lastError = error;
            await this.recordUsage(
              request,
              candidate,
              attempt,
              modelCallId,
              0,
              0,
              0,
              error.status,
              fallbackUsed,
              false,
            );
            if (!transportRetryable(error.kind)) {
              throw transportFailure(error, request, { actualModelId: candidate.modelId });
            }
            if (attempt >= maxAttempts) break;
            if (candidateIndex + 1 < candidates.length) {
              candidateIndex += 1;
              fallbackUsed = true;
            }
            const retryDelay =
              error.retryAfterMs ?? Math.min(5_000, 250 * 2 ** Math.min(attempt - 1, 5));
            await (this.input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(
              retryDelay,
            );
          }
        }
        const finalError =
          lastError ??
          new TransportError('provider', null, null, 'attempts_exhausted_without_error');
        throw transportFailure(finalError, request, {
          actualModelId:
            candidates[Math.min(candidateIndex, candidates.length - 1)]?.modelId ?? request.modelId,
          attempts: maxAttempts,
          fallbackUsed,
          reason: 'attempts_exhausted',
        });
      };
      if (this.input.quotaGate) {
        const estimatedPointsMicros = estimateInvocationPointsMicros(
          request,
          this.input.pricing ?? ZERO_V1_PRICING,
        );
        await this.input.quotaGate.check(
          {
            operation: 'model',
            workspaceId: request.workspaceId,
            ...(request.knowledgeSpaceId ? { knowledgeSpaceId: request.knowledgeSpaceId } : {}),
            estimatedPointsMicros,
          },
          request.context,
        );
        return this.input.quotaGate.withModelSlot(request.context, execute, estimatedPointsMicros);
      }
      return execute();
    });
  }

  private async recordUsage(
    request: S5ModelGatewayRequest,
    candidate: ModelCatalogItem,
    attempt: number,
    modelCallId: string,
    quantity: number,
    inputTokens: number,
    outputTokens: number,
    status: number | null,
    fallbackUsed: boolean,
    intent: boolean,
    unitOverride?: S5UsageUnit,
  ): Promise<void> {
    const eventSequence = attempt * 2 - (intent ? 1 : 0);
    const fact: S5GatewayUsageFact = {
      workspaceId: request.workspaceId,
      knowledgeSpaceId: request.knowledgeSpaceId,
      operation: request.operation ?? request.kind,
      requestId: request.requestId,
      traceId: request.traceId,
      taskId: request.taskId ?? requireModelAttribution(request.context).taskId,
      modelCallId,
      usagePrincipalKind: requireModelAttribution(request.context).usagePrincipal.kind,
      modelId: candidate.modelId,
      kind: request.kind,
      attempt,
      eventSequence,
      quantity: Math.max(0, quantity),
      unit: unitOverride ?? usageUnit(request.kind),
      inputTokens: Math.max(0, inputTokens),
      outputTokens: Math.max(0, outputTokens),
      status,
      fallbackUsed,
      provider: this.input.provider ?? 'aiproxy',
      resourceType: request.resourceType ?? 'space',
      resourceId: request.resourceId ?? request.knowledgeSpaceId ?? request.workspaceId,
      intent,
      ...(request.audit?.promptVersion ? { promptVersion: request.audit.promptVersion } : {}),
      ...(request.audit?.mediaItemCount !== undefined
        ? { mediaItemCount: request.audit.mediaItemCount }
        : {}),
      ...(request.audit?.totalBytes !== undefined ? { totalBytes: request.audit.totalBytes } : {}),
      ...(request.audit?.sourceVersion !== undefined
        ? { sourceVersion: request.audit.sourceVersion }
        : {}),
    };
    await this.input.usage.recordInvocationUsage(fact, request.context);
  }
}

export function createS5ModelGateway(input: {
  catalog: ModelCatalogPort;
  adapter: S5ModelInvocationAdapterPort;
  usage: S5UsageRecorderPort;
  quotaGate?: S10ModelQuotaPort;
  pricing?: S10PricingProfile;
  limiter: S5KeyedLimiterPort;
  sleep?: (ms: number) => Promise<void>;
  provider?: string;
}): S5ModelGateway {
  return new S5ModelGateway(input);
}
