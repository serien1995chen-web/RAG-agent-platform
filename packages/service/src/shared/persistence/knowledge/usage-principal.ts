import { createKnowledgeError } from '@kb/contracts';
import type { TenantContext } from './tenant';

export const USAGE_PRINCIPAL_SCHEMA_VERSION = 1 as const;

interface UsagePrincipalBase {
  readonly version: typeof USAGE_PRINCIPAL_SCHEMA_VERSION;
  readonly workspaceId: string;
}

export interface AccountUsagePrincipal extends UsagePrincipalBase {
  readonly kind: 'account';
  readonly accountId: string;
  readonly memberId: string;
  readonly requestId: string;
}

export interface ServiceUsagePrincipal extends UsagePrincipalBase {
  readonly kind: 'service';
  readonly serviceId: string;
}

/** Immutable identity used for model-usage attribution. */
export type UsagePrincipal = AccountUsagePrincipal | ServiceUsagePrincipal;

/** A permission context that has crossed an attribution-aware entry point. */
export interface AttributedTenantContext extends TenantContext {
  readonly usagePrincipal: UsagePrincipal;
  readonly usageTaskId: string;
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new TypeError(`${field} must be a string`);
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > 256) {
    throw new TypeError(`${field} is invalid`);
  }
  for (const character of normalized) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) throw new TypeError(`${field} is invalid`);
  }
  return normalized;
}

export function accountUsagePrincipal(input: {
  workspaceId: string;
  accountId: string;
  memberId: string;
  requestId: string;
}): AccountUsagePrincipal {
  return Object.freeze({
    version: USAGE_PRINCIPAL_SCHEMA_VERSION,
    kind: 'account' as const,
    workspaceId: identifier(input.workspaceId, 'workspaceId'),
    accountId: identifier(input.accountId, 'accountId'),
    memberId: identifier(input.memberId, 'memberId'),
    requestId: identifier(input.requestId, 'requestId'),
  });
}

export function serviceUsagePrincipal(input: {
  workspaceId: string;
  serviceId: string;
}): ServiceUsagePrincipal {
  return Object.freeze({
    version: USAGE_PRINCIPAL_SCHEMA_VERSION,
    kind: 'service' as const,
    workspaceId: identifier(input.workspaceId, 'workspaceId'),
    serviceId: identifier(input.serviceId, 'serviceId'),
  });
}

/** Validate durable or process-boundary data and drop unknown fields. */
export function parseUsagePrincipal(value: unknown): UsagePrincipal {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('usagePrincipal must be an object');
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== USAGE_PRINCIPAL_SCHEMA_VERSION) {
    throw new TypeError('usagePrincipal.version is unsupported');
  }
  if (candidate.kind === 'account') {
    return accountUsagePrincipal({
      workspaceId: candidate.workspaceId as string,
      accountId: candidate.accountId as string,
      memberId: candidate.memberId as string,
      requestId: candidate.requestId as string,
    });
  }
  if (candidate.kind === 'service') {
    return serviceUsagePrincipal({
      workspaceId: candidate.workspaceId as string,
      serviceId: candidate.serviceId as string,
    });
  }
  throw new TypeError('usagePrincipal.kind is unsupported');
}

export function attributionError(
  context: Pick<TenantContext, 'requestId' | 'traceId'>,
  reason: string,
): Error {
  return createKnowledgeError({
    code: 'KNOWLEDGE_VALIDATION_FAILED',
    requestId: context.requestId,
    traceId: context.traceId,
    retryable: false,
    details: { field: 'usagePrincipal', reason },
  });
}

export function requireUsagePrincipal(
  context: AttributedTenantContext | (TenantContext & { usagePrincipal?: unknown }),
): UsagePrincipal {
  try {
    return parseUsagePrincipal(context.usagePrincipal);
  } catch {
    throw attributionError(context, 'missing_or_invalid');
  }
}

export function withUsagePrincipal(
  context: TenantContext,
  principal: unknown,
  taskId?: string,
): AttributedTenantContext {
  const normalized = parseUsagePrincipal(principal);
  if (normalized.workspaceId !== context.workspaceId) {
    throw attributionError(context, 'workspace_mismatch');
  }
  const resolvedTaskId =
    taskId ??
    context.usageTaskId ??
    (normalized.kind === 'account' ? normalized.requestId : undefined);
  if (!resolvedTaskId) throw attributionError(context, 'task_missing');
  return Object.freeze({
    ...context,
    usagePrincipal: normalized,
    usageTaskId: identifier(resolvedTaskId, 'taskId'),
  });
}

export function requireModelAttribution(context: TenantContext): {
  usagePrincipal: UsagePrincipal;
  taskId: string;
} {
  return {
    usagePrincipal: requireUsagePrincipal(context),
    taskId: identifier(context.usageTaskId, 'taskId'),
  };
}

/** Fields written once on a newly-created root job. */
export function usagePrincipalFields(context: TenantContext) {
  return {
    usagePrincipalSchemaVersion: USAGE_PRINCIPAL_SCHEMA_VERSION,
    usagePrincipal: requireUsagePrincipal(context),
  } as const;
}
