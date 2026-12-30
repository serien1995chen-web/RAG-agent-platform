import { createHmac, timingSafeEqual } from 'node:crypto';
import { createKnowledgeError } from '@kb/contracts';
import type { UsagePrincipal } from '../../../shared/persistence/knowledge/usage-principal';

export type UsageAttributionProducer = 'harness' | 'knowledge';

export interface UsageAttributionClaim {
  readonly version: 1;
  readonly producer: UsageAttributionProducer;
  readonly accountId: string;
  readonly requestId: string;
  readonly issuedAt: number;
  readonly signature: string;
}

export interface KnowledgeUsageAttributionClaimV2 {
  readonly version: 2;
  readonly producer: 'knowledge';
  readonly accountId: string;
  readonly taskId: string;
  readonly callId: string;
  readonly issuedAt: number;
  readonly signature: string;
}

export const USAGE_ATTRIBUTION_METADATA_HEADER = 'x-litellm-spend-logs-metadata';
export const USAGE_ATTRIBUTION_CALL_ID_HEADER = 'x-litellm-call-id';

export function deriveUsageAttributionKey(
  rootSecret: string,
  producer: UsageAttributionProducer,
  protocolVersion: 1 | 2 = 1,
): Buffer {
  return createHmac('sha256', rootSecret)
    .update(`dsh-litellm-usage:${producer}:v${protocolVersion}`, 'utf8')
    .digest();
}

function canonicalClaim(input: Omit<UsageAttributionClaim, 'signature'>): string {
  return [input.version, input.producer, input.accountId, input.requestId, input.issuedAt].join(
    '\n',
  );
}

export function signUsageAttribution(input: {
  rootSecret: string;
  producer: UsageAttributionProducer;
  accountId: string;
  requestId?: string;
  issuedAt?: number;
}): UsageAttributionClaim {
  const accountId = input.accountId.trim();
  if (accountId.length === 0 || accountId.length > 256) {
    throw new TypeError('accountId is invalid');
  }
  const unsigned = {
    version: 1 as const,
    producer: input.producer,
    accountId,
    requestId: input.requestId ?? 'missing-request-id',
    issuedAt: input.issuedAt ?? Date.now(),
  };
  const signature = createHmac(
    'sha256',
    deriveUsageAttributionKey(input.rootSecret, input.producer),
  )
    .update(canonicalClaim(unsigned), 'utf8')
    .digest('base64url');
  return { ...unsigned, signature };
}

export function usageAttributionHeader(claim: UsageAttributionClaim): string {
  return JSON.stringify({ dsh_usage: claim });
}

function canonicalKnowledgeClaimV2(
  input: Omit<KnowledgeUsageAttributionClaimV2, 'signature'>,
): string {
  return JSON.stringify([
    input.version,
    input.producer,
    input.accountId,
    input.taskId,
    input.callId,
    input.issuedAt,
  ]);
}

export function signKnowledgeUsageAttributionV2(input: {
  rootSecret: string;
  accountId: string;
  taskId: string;
  callId: string;
  issuedAt?: number;
}): KnowledgeUsageAttributionClaimV2 {
  const unsigned = {
    version: 2 as const,
    producer: 'knowledge' as const,
    accountId: input.accountId,
    taskId: input.taskId,
    callId: input.callId,
    issuedAt: input.issuedAt ?? Date.now(),
  };
  const signature = createHmac(
    'sha256',
    deriveUsageAttributionKey(input.rootSecret, 'knowledge', 2),
  )
    .update(canonicalKnowledgeClaimV2(unsigned), 'utf8')
    .digest('base64url');
  return { ...unsigned, signature };
}

export function verifyKnowledgeUsageAttributionV2(
  claim: KnowledgeUsageAttributionClaimV2,
  rootSecret: string,
): boolean {
  if (
    claim.version !== 2 ||
    claim.producer !== 'knowledge' ||
    !claim.accountId ||
    !claim.taskId ||
    !claim.callId ||
    !Number.isSafeInteger(claim.issuedAt)
  ) {
    return false;
  }
  const { signature, ...unsigned } = claim;
  const expected = createHmac('sha256', deriveUsageAttributionKey(rootSecret, 'knowledge', 2))
    .update(canonicalKnowledgeClaimV2(unsigned), 'utf8')
    .digest();
  let supplied: Buffer;
  try {
    supplied = Buffer.from(signature, 'base64url');
  } catch {
    return false;
  }
  return supplied.byteLength === expected.byteLength && timingSafeEqual(supplied, expected);
}

export function knowledgeUsageHeaders(input: {
  rootSecret: string | undefined;
  usagePrincipal: UsagePrincipal;
  taskId: string;
  callId: string;
  issuedAt?: number;
}): { metadata: string; callId: string } {
  const issuedAt = input.issuedAt ?? Date.now();
  if (input.usagePrincipal.kind === 'account') {
    if (!input.rootSecret) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_DEPENDENCY_UNAVAILABLE',
        requestId: input.taskId,
        traceId: input.callId,
        retryable: false,
        details: { reason: 'usage_attribution_secret_missing' },
      });
    }
    const claim = signKnowledgeUsageAttributionV2({
      rootSecret: input.rootSecret,
      accountId: input.usagePrincipal.accountId,
      taskId: input.taskId,
      callId: input.callId,
      issuedAt,
    });
    return {
      callId: input.callId,
      metadata: JSON.stringify({
        dsh_usage: claim,
        knowledge_call: { taskId: input.taskId, callId: input.callId },
      }),
    };
  }
  return {
    callId: input.callId,
    metadata: JSON.stringify({
      knowledge_service: {
        version: 1,
        serviceId: input.usagePrincipal.serviceId,
        taskId: input.taskId,
        callId: input.callId,
      },
    }),
  };
}
