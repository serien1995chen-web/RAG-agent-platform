import { describe, expect, it, vi } from 'vitest';
import { TEAM_ROOT_DEPARTMENT_ID } from '@kb/contracts';
import { KnowledgeTeamApplication } from '../../src/modules/knowledge';

describe('team application permission invalidation', () => {
  it('touches the moved department and every descendant ACL revision', async () => {
    const moveDepartment = vi.fn(async () => ['dept-root', 'dept-child']);
    const touchPrincipalPermissions = vi.fn(async () => 1);
    const application = new KnowledgeTeamApplication(
      { moveDepartment } as never,
      { touchPrincipalPermissions } as never,
    );

    await application.dispatch({
      operationId: 'API-TEAM-DEPARTMENT-MOVE',
      params: { departmentId: 'dept-root' },
      query: {},
      headers: {},
      body: { parentDepartmentId: null, version: 3 },
      context: {
        workspaceId: 'team-a',
        memberId: 'member-owner',
        accountId: 'account-owner',
        accountName: 'Owner',
        requestId: 'request',
        traceId: 'trace',
        scopes: ['knowledge:manage'],
        isWorkspaceOwner: false,
      },
    } as never);

    expect(moveDepartment).toHaveBeenCalledOnce();
    expect(touchPrincipalPermissions.mock.calls).toEqual([
      ['org', 'dept-root', expect.objectContaining({ workspaceId: 'team-a' })],
      ['org', 'dept-child', expect.objectContaining({ workspaceId: 'team-a' })],
    ]);
  });

  it('updates team-root membership without addressing a department ACL principal', async () => {
    const setDepartmentMembers = vi.fn(async () => undefined);
    const touchPrincipalPermissions = vi.fn(async () => 1);
    const application = new KnowledgeTeamApplication(
      { setDepartmentMembers } as never,
      { touchPrincipalPermissions } as never,
    );

    await application.dispatch({
      operationId: 'API-TEAM-DEPARTMENT-MEMBERS',
      params: { teamId: 'team-a', departmentId: TEAM_ROOT_DEPARTMENT_ID },
      query: {},
      headers: {},
      body: { memberIds: ['member-owner'] },
      context: {
        workspaceId: 'team-a',
        memberId: 'member-owner',
        accountId: 'account-owner',
        accountName: 'Owner',
        requestId: 'request',
        traceId: 'trace',
        scopes: ['knowledge:manage'],
        isWorkspaceOwner: false,
      },
    } as never);

    expect(setDepartmentMembers).toHaveBeenCalledWith(
      'team-a',
      TEAM_ROOT_DEPARTMENT_ID,
      ['member-owner'],
      expect.objectContaining({ workspaceId: 'team-a' }),
    );
    expect(touchPrincipalPermissions).not.toHaveBeenCalled();
  });
});
