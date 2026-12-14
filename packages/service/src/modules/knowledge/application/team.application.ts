import { TEAM_ROOT_DEPARTMENT_ID, createKnowledgeError } from '@kb/contracts';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import type { PermissionLevel } from '../domain';
import type { KnowledgeOperationInput, KnowledgeOperationResult } from './operation-types';

interface DshAccountIdentity {
  accountId: string;
  name: string;
  avatarUrl?: string | null;
}

interface KnowledgeTeamPort {
  listTeams(account: DshAccountIdentity): Promise<unknown>;
  listMembers(
    workspaceId: string,
    query: {
      keyword?: string;
      status?: string;
      limit?: number;
      cursor?: string;
    },
    context: TenantContext,
  ): Promise<unknown>;
  inviteMember(
    workspaceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ): Promise<unknown>;
  revokeInvitation(
    workspaceId: string,
    invitationId: string,
    context: TenantContext,
  ): Promise<void>;
  acceptInvitation(
    workspaceId: string,
    invitationId: string,
    token: string,
    account: DshAccountIdentity,
    context: TenantContext,
  ): Promise<unknown>;
  rejectInvitation(
    workspaceId: string,
    invitationId: string,
    token: string,
    accountId: string,
    context: TenantContext,
  ): Promise<void>;
  memberRegistrations(
    workspaceId: string,
    memberId: string,
  ): Promise<{ departmentIds: string[]; groupIds: string[] }>;
  removeMember(workspaceId: string, memberId: string, context: TenantContext): Promise<void>;
  setMemberDepartments(
    workspaceId: string,
    memberId: string,
    departmentIds: string[],
    context: TenantContext,
  ): Promise<void>;
  transferTeamOwnership(
    workspaceId: string,
    targetMemberId: string,
    version: number,
    context: TenantContext,
  ): Promise<unknown>;
  listDepartments(
    workspaceId: string,
    query: { keyword?: string },
    context: TenantContext,
  ): Promise<unknown>;
  createDepartment(
    workspaceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ): Promise<unknown>;
  updateDepartment(
    workspaceId: string,
    departmentId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ): Promise<unknown>;
  moveDepartment(
    workspaceId: string,
    departmentId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ): Promise<string[]>;
  deleteDepartment(
    workspaceId: string,
    departmentId: string,
    version: number,
    context: TenantContext,
  ): Promise<void>;
  setDepartmentMembers(
    workspaceId: string,
    departmentId: string,
    memberIds: string[],
    context: TenantContext,
  ): Promise<void>;
  listGroups(workspaceId: string, context: TenantContext): Promise<unknown>;
  createGroup(
    workspaceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ): Promise<unknown>;
  updateGroup(
    workspaceId: string,
    groupId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ): Promise<unknown>;
  setGroupMembers(
    workspaceId: string,
    groupId: string,
    members: Array<{ memberId: string; role: 'owner' | 'admin' | 'member' }>,
    version: number,
    context: TenantContext,
  ): Promise<void>;
  transferGroupOwnership(
    workspaceId: string,
    groupId: string,
    targetMemberId: string,
    version: number,
    context: TenantContext,
  ): Promise<void>;
  deleteGroup(workspaceId: string, groupId: string, context: TenantContext): Promise<void>;
  searchPrincipals(
    workspaceId: string,
    type: 'member' | 'department' | 'group',
    keyword: string,
    context: TenantContext,
  ): Promise<unknown>;
}

interface KnowledgeAccessPort {
  deletePrincipalPermissions(
    principalType: 'member' | 'group' | 'org',
    principalId: string,
    context: TenantContext,
  ): Promise<number>;
  touchPrincipalPermissions(
    principalType: 'member' | 'group' | 'org',
    principalId: string,
    context: TenantContext,
  ): Promise<number>;
  permissionDecision(
    spaceId: string,
    required: PermissionLevel,
    context: TenantContext,
  ): Promise<unknown>;
}

function queryValue(input: KnowledgeOperationInput, key: string, fallback = ''): string {
  const value = input.query[key];
  return String((Array.isArray(value) ? value[0] : value) ?? fallback);
}

function body(input: KnowledgeOperationInput): Record<string, unknown> {
  if (input.body === undefined || input.body === null) return {};
  if (typeof input.body !== 'object' || Array.isArray(input.body)) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_VALIDATION_FAILED',
      requestId: input.context.requestId,
      traceId: input.context.traceId,
      details: { field: 'body', reason: 'object_required' },
    });
  }
  return input.body as Record<string, unknown>;
}

function accountOf(context: TenantContext): DshAccountIdentity {
  const accountId = context.accountId?.trim();
  if (!accountId) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_AUTH_REQUIRED',
      requestId: context.requestId,
      traceId: context.traceId,
      details: { reason: 'dsh_account_required' },
    });
  }
  return {
    accountId,
    name: context.accountName?.trim() || `DSH ${accountId.slice(-8)}`,
  };
}

function teamId(input: KnowledgeOperationInput): string {
  return input.params.teamId?.trim() || input.context.workspaceId;
}

export class KnowledgeTeamApplication {
  constructor(
    private readonly teams: KnowledgeTeamPort,
    private readonly access: KnowledgeAccessPort,
  ) {}

  async dispatch(input: KnowledgeOperationInput): Promise<KnowledgeOperationResult> {
    const context = input.context;
    const data = body(input);
    switch (input.operationId) {
      case 'API-TEAM-LIST':
        return {
          status: 200,
          data: await this.teams.listTeams(accountOf(context)),
        };
      case 'API-TEAM-MEMBERS':
        return {
          status: 200,
          data: await this.teams.listMembers(
            teamId(input),
            {
              keyword: queryValue(input, 'keyword'),
              status: queryValue(input, 'status'),
              limit: Number(queryValue(input, 'limit', '200')),
              cursor: queryValue(input, 'cursor'),
            },
            context,
          ),
        };
      case 'API-TEAM-INVITE':
        return {
          status: 201,
          data: await this.teams.inviteMember(teamId(input), data, context),
        };
      case 'API-TEAM-INVITE-REVOKE':
        await this.teams.revokeInvitation(teamId(input), input.params.invitationId ?? '', context);
        return { status: 204, data: null };
      case 'API-TEAM-INVITE-ACCEPT': {
        const invitationId = input.params.invitationId ?? '';
        const token = String(data.token ?? '').trim();
        if (!token && context.pendingInvitationId !== invitationId) {
          throw createKnowledgeError({
            code: 'KNOWLEDGE_FORBIDDEN',
            requestId: context.requestId,
            traceId: context.traceId,
            details: { reason: 'invitation_token_required' },
          });
        }
        return {
          status: 200,
          data: await this.teams.acceptInvitation(
            teamId(input),
            invitationId,
            token,
            accountOf(context),
            context,
          ),
        };
      }
      case 'API-TEAM-INVITE-REJECT': {
        const invitationId = input.params.invitationId ?? '';
        const token = String(data.token ?? '').trim();
        if (!token && context.pendingInvitationId !== invitationId) {
          throw createKnowledgeError({
            code: 'KNOWLEDGE_FORBIDDEN',
            requestId: context.requestId,
            traceId: context.traceId,
            details: { reason: 'invitation_token_required' },
          });
        }
        await this.teams.rejectInvitation(
          teamId(input),
          invitationId,
          token,
          accountOf(context).accountId,
          context,
        );
        return { status: 204, data: null };
      }
      case 'API-TEAM-MEMBER-DELETE': {
        const memberId = input.params.memberId ?? '';
        const registrations = await this.teams.memberRegistrations(teamId(input), memberId);
        await this.teams.removeMember(teamId(input), memberId, context);
        await this.access.deletePrincipalPermissions('member', memberId, context);
        await Promise.all([
          ...registrations.departmentIds
            .filter((id) => id !== TEAM_ROOT_DEPARTMENT_ID)
            .map((id) => this.access.touchPrincipalPermissions('org', id, context)),
          ...registrations.groupIds.map((id) =>
            this.access.touchPrincipalPermissions('group', id, context),
          ),
        ]);
        return { status: 204, data: null };
      }
      case 'API-TEAM-MEMBER-DEPARTMENTS': {
        const memberId = input.params.memberId ?? '';
        const before = await this.teams.memberRegistrations(teamId(input), memberId);
        const departmentIds = Array.isArray(data.departmentIds)
          ? data.departmentIds.map(String)
          : [];
        await this.teams.setMemberDepartments(teamId(input), memberId, departmentIds, context);
        await Promise.all(
          [...new Set([...before.departmentIds, ...departmentIds])]
            .filter((id) => id !== TEAM_ROOT_DEPARTMENT_ID)
            .map((id) => this.access.touchPrincipalPermissions('org', id, context)),
        );
        return { status: 204, data: null };
      }
      case 'API-TEAM-TRANSFER':
        return {
          status: 200,
          data: await this.teams.transferTeamOwnership(
            teamId(input),
            String(data.targetMemberId ?? ''),
            Number(data.version),
            context,
          ),
        };
      case 'API-TEAM-DEPARTMENT-LIST':
        return {
          status: 200,
          data: await this.teams.listDepartments(
            teamId(input),
            { keyword: queryValue(input, 'keyword') },
            context,
          ),
        };
      case 'API-TEAM-DEPARTMENT-CREATE':
        return {
          status: 201,
          data: await this.teams.createDepartment(teamId(input), data, context),
        };
      case 'API-TEAM-DEPARTMENT-UPDATE':
        return {
          status: 200,
          data: await this.teams.updateDepartment(
            teamId(input),
            input.params.departmentId ?? '',
            data,
            context,
          ),
        };
      case 'API-TEAM-DEPARTMENT-MOVE':
        {
          const affectedDepartmentIds = await this.teams.moveDepartment(
            teamId(input),
            input.params.departmentId ?? '',
            data,
            context,
          );
          await Promise.all(
            affectedDepartmentIds.map((id) =>
              this.access.touchPrincipalPermissions('org', id, context),
            ),
          );
        }
        return { status: 204, data: null };
      case 'API-TEAM-DEPARTMENT-DELETE': {
        const departmentId = input.params.departmentId ?? '';
        await this.teams.deleteDepartment(
          teamId(input),
          departmentId,
          Number(data.version),
          context,
        );
        await this.access.deletePrincipalPermissions('org', departmentId, context);
        return { status: 204, data: null };
      }
      case 'API-TEAM-DEPARTMENT-MEMBERS': {
        const departmentId = input.params.departmentId ?? '';
        const memberIds = Array.isArray(data.memberIds) ? data.memberIds.map(String) : [];
        await this.teams.setDepartmentMembers(teamId(input), departmentId, memberIds, context);
        if (departmentId !== TEAM_ROOT_DEPARTMENT_ID) {
          await this.access.touchPrincipalPermissions('org', departmentId, context);
        }
        return { status: 204, data: null };
      }
      case 'API-TEAM-GROUP-LIST':
        return {
          status: 200,
          data: await this.teams.listGroups(teamId(input), context),
        };
      case 'API-TEAM-GROUP-CREATE':
        return {
          status: 201,
          data: await this.teams.createGroup(teamId(input), data, context),
        };
      case 'API-TEAM-GROUP-UPDATE':
        return {
          status: 200,
          data: await this.teams.updateGroup(
            teamId(input),
            input.params.groupId ?? '',
            data,
            context,
          ),
        };
      case 'API-TEAM-GROUP-MEMBERS': {
        const groupId = input.params.groupId ?? '';
        const members = Array.isArray(data.members)
          ? data.members.map((entry) => {
              const row = entry as Record<string, unknown>;
              const role = String(row.role ?? 'member');
              if (!['owner', 'admin', 'member'].includes(role)) {
                throw createKnowledgeError({
                  code: 'KNOWLEDGE_VALIDATION_FAILED',
                  requestId: context.requestId,
                  traceId: context.traceId,
                  details: { field: 'members.role' },
                });
              }
              return {
                memberId: String(row.memberId ?? ''),
                role: role as 'owner' | 'admin' | 'member',
              };
            })
          : [];
        await this.teams.setGroupMembers(
          teamId(input),
          groupId,
          members,
          Number(data.version),
          context,
        );
        await this.access.touchPrincipalPermissions('group', groupId, context);
        return { status: 204, data: null };
      }
      case 'API-TEAM-GROUP-TRANSFER': {
        const groupId = input.params.groupId ?? '';
        await this.teams.transferGroupOwnership(
          teamId(input),
          groupId,
          String(data.targetMemberId ?? ''),
          Number(data.version),
          context,
        );
        await this.access.touchPrincipalPermissions('group', groupId, context);
        return { status: 204, data: null };
      }
      case 'API-TEAM-GROUP-DELETE': {
        const groupId = input.params.groupId ?? '';
        await this.teams.deleteGroup(teamId(input), groupId, context);
        await this.access.deletePrincipalPermissions('group', groupId, context);
        return { status: 204, data: null };
      }
      case 'API-TEAM-PRINCIPAL-SEARCH':
        return {
          status: 200,
          data: await this.teams.searchPrincipals(
            teamId(input),
            queryValue(input, 'type', 'member') as 'member' | 'department' | 'group',
            queryValue(input, 'keyword'),
            context,
          ),
        };
      case 'API-SPACE-AUTH-CHECK':
        return {
          status: 200,
          data: await this.access.permissionDecision(
            input.params.spaceId ?? '',
            String(data.permission ?? 'read') as PermissionLevel,
            context,
          ),
        };
      default:
        throw createKnowledgeError({
          code: 'KNOWLEDGE_INTERNAL_ERROR',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { operationId: input.operationId, reason: 'team_operation_unhandled' },
        });
    }
  }
}

const TEAM_OPERATION_PREFIXES = ['API-TEAM-', 'API-SPACE-AUTH-CHECK'] as const;

export function isKnowledgeTeamOperation(operationId: string): boolean {
  return TEAM_OPERATION_PREFIXES.some((prefix) => operationId.startsWith(prefix));
}
