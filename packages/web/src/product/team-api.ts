'use client';

import { knowledgeRequest } from '../client/knowledge-client';
import type {
  PageResult,
  PendingInvitation,
  TeamDepartment,
  TeamGroup,
  TeamListResult,
  TeamMember,
  TeamPrincipal,
  TeamSummary,
} from './types';

function key(): string {
  return globalThis.crypto.randomUUID();
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function listTeams() {
  return knowledgeRequest<TeamListResult>('/v1/knowledge/teams');
}

export function listTeamMembers(teamId: string, keyword = '', status = '', cursor?: string) {
  return knowledgeRequest<PageResult<TeamMember>>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/members${query({
      keyword,
      status,
      cursor,
      limit: 500,
    })}`,
  );
}

export async function listAllTeamMembers(teamId: string, status = 'active') {
  const items: TeamMember[] = [];
  let cursor: string | undefined;
  do {
    const page = await listTeamMembers(teamId, '', status, cursor);
    items.push(...page.items);
    cursor =
      page.pageInfo?.hasMore && page.pageInfo.nextCursor ? page.pageInfo.nextCursor : undefined;
  } while (cursor);
  return items;
}

export function inviteTeamMember(teamId: string, input: { accountId: string; name: string }) {
  return knowledgeRequest<{
    invitationId: string;
    accountId: string;
    name: string;
    token: string;
    expiresAt: string;
  }>(`/v1/knowledge/teams/${encodeURIComponent(teamId)}/invitations`, {
    method: 'POST',
    idempotencyKey: key(),
    body: input,
  });
}

export function revokeTeamInvitation(teamId: string, invitationId: string) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(invitationId)}`,
    { method: 'DELETE', idempotencyKey: key() },
  );
}

export function acceptTeamInvitation(teamId: string, invitationId: string, token?: string) {
  return knowledgeRequest<TeamMember>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(invitationId)}/accept`,
    {
      method: 'POST',
      idempotencyKey: key(),
      body: token ? { token } : {},
    },
  );
}

export function rejectTeamInvitation(teamId: string, invitationId: string, token?: string) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(invitationId)}/reject`,
    {
      method: 'POST',
      idempotencyKey: key(),
      body: token ? { token } : {},
    },
  );
}

export function removeTeamMember(teamId: string, memberId: string) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberId)}`,
    { method: 'DELETE', idempotencyKey: key() },
  );
}

export function setMemberDepartments(teamId: string, memberId: string, departmentIds: string[]) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberId)}/departments`,
    {
      method: 'PUT',
      idempotencyKey: key(),
      body: { departmentIds },
    },
  );
}

export function transferTeamOwnership(teamId: string, targetMemberId: string, version: number) {
  return knowledgeRequest<TeamSummary>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/ownership-transfer`,
    {
      method: 'POST',
      idempotencyKey: key(),
      body: { targetMemberId, version },
    },
  );
}

export function listDepartments(teamId: string, keyword = '') {
  return knowledgeRequest<PageResult<TeamDepartment>>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/departments${query({ keyword })}`,
  );
}

export function createDepartment(
  teamId: string,
  input: {
    name: string;
    parentDepartmentId?: string | null;
    description?: string;
    avatarUrl?: string | null;
  },
) {
  return knowledgeRequest<TeamDepartment>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/departments`,
    {
      method: 'POST',
      idempotencyKey: key(),
      body: input,
    },
  );
}

export function updateDepartment(
  teamId: string,
  departmentId: string,
  input: {
    name: string;
    description?: string;
    avatarUrl?: string | null;
    version: number;
  },
) {
  return knowledgeRequest<TeamDepartment>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/departments/${encodeURIComponent(departmentId)}`,
    {
      method: 'PATCH',
      idempotencyKey: key(),
      body: input,
    },
  );
}

export function moveDepartment(
  teamId: string,
  departmentId: string,
  parentDepartmentId: string | null,
  version: number,
) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/departments/${encodeURIComponent(departmentId)}/move`,
    {
      method: 'POST',
      idempotencyKey: key(),
      body: { parentDepartmentId, version },
    },
  );
}

export function deleteDepartment(teamId: string, departmentId: string, version: number) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/departments/${encodeURIComponent(departmentId)}`,
    {
      method: 'DELETE',
      idempotencyKey: key(),
      body: { version },
    },
  );
}

export function setDepartmentMembers(teamId: string, departmentId: string, memberIds: string[]) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/departments/${encodeURIComponent(departmentId)}/members`,
    {
      method: 'PUT',
      idempotencyKey: key(),
      body: { memberIds },
    },
  );
}

export function listGroups(teamId: string) {
  return knowledgeRequest<PageResult<TeamGroup>>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/groups`,
  );
}

export function createGroup(teamId: string, name: string) {
  return knowledgeRequest<TeamGroup>(`/v1/knowledge/teams/${encodeURIComponent(teamId)}/groups`, {
    method: 'POST',
    idempotencyKey: key(),
    body: { name },
  });
}

export function updateGroup(teamId: string, groupId: string, name: string, version: number) {
  return knowledgeRequest<TeamGroup>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/groups/${encodeURIComponent(groupId)}`,
    {
      method: 'PATCH',
      idempotencyKey: key(),
      body: { name, version },
    },
  );
}

export function setGroupMembers(
  teamId: string,
  groupId: string,
  members: Array<{ memberId: string; role: 'owner' | 'admin' | 'member' }>,
  version: number,
) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/groups/${encodeURIComponent(groupId)}/members`,
    {
      method: 'PUT',
      idempotencyKey: key(),
      body: { members, version },
    },
  );
}

export function transferGroupOwnership(
  teamId: string,
  groupId: string,
  targetMemberId: string,
  version: number,
) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/groups/${encodeURIComponent(groupId)}/ownership-transfer`,
    {
      method: 'POST',
      idempotencyKey: key(),
      body: { targetMemberId, version },
    },
  );
}

export function deleteGroup(teamId: string, groupId: string) {
  return knowledgeRequest<void>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/groups/${encodeURIComponent(groupId)}`,
    { method: 'DELETE', idempotencyKey: key() },
  );
}

export function searchTeamPrincipals(
  teamId: string,
  type: 'member' | 'department' | 'group',
  keyword: string,
) {
  return knowledgeRequest<PageResult<TeamPrincipal>>(
    `/v1/knowledge/teams/${encodeURIComponent(teamId)}/principals${query({
      type,
      keyword,
    })}`,
  );
}

export type { PendingInvitation };
