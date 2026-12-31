import { Types, type Model } from 'mongoose';
import { createKnowledgeError } from '@kb/contracts';
import type { UsagePrincipal } from './usage-principal.types';

export interface TenantContext {
  workspaceId: string;
  memberId: string;
  /** Billing attribution, separate from permissions and immutable for a job. */
  usagePrincipal?: UsagePrincipal;
  /** Correlation ID signed with a personal model request. */
  usageTaskId?: string;
  accountId?: string;
  accountName?: string;
  requestId: string;
  traceId: string;
  apiKeyId?: string;
  apiKeyPrefix?: string;
  apiKeySpaceIds?: readonly string[];
  ipHash?: string;
  userAgentHash?: string;
  scopes: readonly string[];
  isWorkspaceOwner?: boolean;
  isTeamOwner?: boolean;
  membershipStatus?: 'active' | 'pending';
  pendingInvitationId?: string;
  groupIds?: readonly string[];
  departmentIds?: readonly string[];
  orgIds?: readonly string[];
}

export interface WorkspaceFields {
  workspaceId: string;
  knowledgeSpaceId: Types.ObjectId | null;
  version: number;
  deletedAt: Date | null;
  createdByMemberId: string;
  updatedByMemberId: string;
}

export function tenantError(
  context: Partial<Pick<TenantContext, 'requestId' | 'traceId'>> | null | undefined,
  code:
    | 'KNOWLEDGE_VALIDATION_FAILED'
    | 'KNOWLEDGE_NOT_FOUND'
    | 'KNOWLEDGE_CONFLICT' = 'KNOWLEDGE_VALIDATION_FAILED',
  details: Record<string, unknown> = {},
) {
  const requestId = context?.requestId?.trim() || 'req_missing_context';
  const traceId = context?.traceId?.trim() || 'trace_missing_context';
  return createKnowledgeError({
    code,
    requestId,
    traceId,
    details,
  });
}

export function requireWorkspaceId(context: TenantContext): string {
  const workspaceId = context?.workspaceId?.trim();
  if (!workspaceId) {
    throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
      field: 'workspaceId',
      reason: 'required',
    });
  }
  requireMemberId(context);
  return workspaceId;
}

export function requireMemberId(context: TenantContext): string {
  const memberId = context?.memberId?.trim();
  if (!memberId) {
    throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
      field: 'memberId',
      reason: 'required',
    });
  }
  return memberId;
}

export function workspaceFilter(
  context: TenantContext,
  extra: Record<string, unknown> = {},
): Record<string, unknown> & { workspaceId: string; deletedAt: null } {
  return {
    ...extra,
    workspaceId: requireWorkspaceId(context),
    deletedAt: null,
  };
}

export function workspaceScopedModel<TDoc extends WorkspaceFields>(
  model: Model<TDoc>,
  context: TenantContext,
) {
  const workspaceId = requireWorkspaceId(context);
  return {
    model,
    workspaceId,
    filter(extra: Record<string, unknown> = {}): Record<string, unknown> {
      return workspaceFilter(context, extra);
    },
    assertOwned(doc: TDoc | null | undefined): TDoc {
      if (!doc || doc.workspaceId !== workspaceId || doc.deletedAt !== null) {
        throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
      }
      return doc;
    },
  };
}

export function objectIdOf(
  value: string,
  context: Pick<TenantContext, 'requestId' | 'traceId'>,
  field: string,
): Types.ObjectId {
  if (!Types.ObjectId.isValid(value)) {
    throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
      field,
      reason: 'invalid_object_id',
    });
  }
  return new Types.ObjectId(value);
}
