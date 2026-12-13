import { createKnowledgeError } from '@kb/contracts';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';

export const PERMISSION_LEVEL = Object.freeze({
  read: 10,
  write: 20,
  manage: 30,
  owner: 40,
} as const);

export type PermissionLevel = keyof typeof PERMISSION_LEVEL;
export type AclResourceType = 'space' | 'directory' | 'source';
export type SourcePermissionState = 'disabled' | 'inherited' | 'independent';
export type SourcePermissionAction = 'enable' | 'detach' | 'resume' | 'disable';

export interface EffectivePermissionEntry {
  principalType: 'member' | 'group' | 'org' | 'workspace';
  principalId: string;
  permission: PermissionLevel;
}

export interface EffectivePermissionInput {
  entries: readonly EffectivePermissionEntry[];
  memberId: string;
  workspaceId: string;
  groupIds: ReadonlySet<string>;
  departmentIds: ReadonlySet<string>;
}

export interface EffectivePermissionSource {
  kind: 'member' | 'department' | 'group' | 'workspace';
  principalId: string;
}

export interface EffectivePermissionDecision {
  permission: PermissionLevel;
  source: EffectivePermissionSource;
}

/**
 * Resolve inherited ACL entries with FastGPT precedence.
 *
 * A personal entry, including a lower permission, is authoritative. Group and
 * department entries contribute only when the member has no personal entry.
 */
export function effectivePermissionDecision(
  input: EffectivePermissionInput,
): EffectivePermissionDecision | null {
  const personal = input.entries
    .filter(
      (entry) =>
        entry.principalType === 'member' && entry.principalId === input.memberId,
    )
    .reduce<EffectivePermissionDecision | null>(
      (current, entry) =>
        current === null ||
        PERMISSION_LEVEL[entry.permission] > PERMISSION_LEVEL[current.permission]
          ? {
              permission: entry.permission,
              source: { kind: 'member', principalId: entry.principalId },
            }
          : current,
      null,
    );
  if (personal !== null) return personal;
  return input.entries.reduce<EffectivePermissionDecision | null>((current, entry) => {
    const applies =
      (entry.principalType === 'group' && input.groupIds.has(entry.principalId)) ||
      (entry.principalType === 'org' && input.departmentIds.has(entry.principalId)) ||
      (entry.principalType === 'workspace' &&
        entry.principalId === input.workspaceId);
    if (!applies) return current;
    return current === null ||
      PERMISSION_LEVEL[entry.permission] > PERMISSION_LEVEL[current.permission]
      ? {
          permission: entry.permission,
          source: {
            kind:
              entry.principalType === 'org'
                ? 'department'
                : entry.principalType,
            principalId: entry.principalId,
          },
        }
      : current;
  }, null);
}

export function effectiveEntryPermission(
  input: EffectivePermissionInput,
): PermissionLevel | null {
  return effectivePermissionDecision(input)?.permission ?? null;
}

export function strongerPermission(
  left: PermissionLevel | null,
  right: PermissionLevel | null,
): PermissionLevel | null {
  if (!left) return right;
  if (!right) return left;
  return PERMISSION_LEVEL[left] >= PERMISSION_LEVEL[right] ? left : right;
}

export function permissionAllows(
  actual: PermissionLevel | null,
  required: PermissionLevel,
): boolean {
  return actual !== null && PERMISSION_LEVEL[actual] >= PERMISSION_LEVEL[required];
}

export function transitionSourcePermission(
  current: SourcePermissionState,
  action: SourcePermissionAction,
  context: Pick<TenantContext, 'requestId' | 'traceId'>,
): SourcePermissionState {
  const allowed =
    (current === 'disabled' && action === 'enable') ||
    (current === 'inherited' && ['detach', 'disable'].includes(action)) ||
    (current === 'independent' && ['resume', 'disable'].includes(action));
  if (!allowed) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_CONFLICT',
      requestId: context.requestId,
      traceId: context.traceId,
      details: { current, action, stateMachine: 'source-permission' },
    });
  }
  switch (action) {
    case 'enable':
    case 'resume':
      return 'inherited';
    case 'detach':
      return 'independent';
    case 'disable':
      return 'disabled';
  }
}
