import { randomUUID } from 'node:crypto';
import { TEAM_ROOT_DEPARTMENT_ID } from '@kb/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { KnowledgeTeamRepository, personalTeamWorkspaceId } from '../../src/modules/knowledge';
import { createKnowledgeMongoConnection } from '../../src/shared/runtime/knowledge-connections';
import {
  ensureKnowledgeCollections,
  registerKnowledgeModels,
} from '../../src/shared/persistence/schemas/knowledge-index';
import type { TenantContext } from '../../src/shared/persistence/knowledge/tenant';

const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
const workspaceId = `ws_invite_${suffix}`;

function context(memberId: string): TenantContext {
  return {
    workspaceId,
    memberId,
    requestId: `req_${memberId}_${suffix}`,
    traceId: suffix.padEnd(32, '0').slice(0, 32),
    scopes: ['knowledge:read', 'knowledge:write', 'knowledge:manage'],
    isWorkspaceOwner: false,
  };
}

let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let teams: KnowledgeTeamRepository;

beforeAll(async () => {
  const uri = process.env.KB_TEST_MONGO_URI?.trim();
  if (!uri) throw new Error('missing required test environment: KB_TEST_MONGO_URI');
  connection = await createKnowledgeMongoConnection(uri);
  await ensureKnowledgeCollections(connection);
  teams = new KnowledgeTeamRepository(connection, { teamName: 'Invitation team' });
});

beforeEach(async () => {
  const models = registerKnowledgeModels(connection);
  for (const model of Object.values(models)) {
    await model.deleteMany({ workspaceId });
  }
});

afterAll(async () => {
  if (!connection) return;
  const models = registerKnowledgeModels(connection);
  for (const model of Object.values(models)) {
    await model.deleteMany({ workspaceId });
  }
  await connection.close();
});

describe('strict team invitations', () => {
  it('creates one personal team for a first-time DSH account without joining another team', async () => {
    const account = {
      accountId: `new-account-${suffix}`,
      name: 'New account',
      avatarUrl: null,
    };
    const [first, second] = await Promise.all([teams.listTeams(account), teams.listTeams(account)]);
    const personalId = personalTeamWorkspaceId(account.accountId);
    expect(first.items).toEqual([
      expect.objectContaining({
        teamId: personalId,
        ownerMemberId: expect.stringMatching(/^member_/u),
      }),
    ]);
    expect(second.items).toEqual(first.items);
    expect(first.items.some((team) => team.teamId === workspaceId)).toBe(false);
    expect(
      await teams.resolveExistingAccount(workspaceId, account, context('dsh-auth')),
    ).toBeNull();

    const afterTransfer = await teams.resolveExistingAccount(
      personalId,
      account,
      context('dsh-auth'),
    );
    expect(afterTransfer).not.toBeNull();
    const nextOwner = await teams.resolveAccount(
      personalId,
      { accountId: `next-owner-${suffix}`, name: 'Next owner' },
      context('dsh-auth'),
      true,
    );
    await teams.transferTeamOwnership(
      personalId,
      nextOwner.memberId,
      1,
      context(afterTransfer!.memberId),
    );
    expect((await teams.listTeams(account)).items).toHaveLength(1);
    expect(
      (
        await teams.listTeams({
          accountId: `next-owner-${suffix}`,
          name: 'Next owner',
        })
      ).items,
    ).toEqual([
      expect.objectContaining({
        teamId: personalId,
        memberId: nextOwner.memberId,
      }),
    ]);
  });

  it('does not auto-join an existing team and accepts each token once', async () => {
    const owner = await teams.resolveAccount(
      workspaceId,
      { accountId: 'owner-account', name: 'Owner' },
      context('dsh-auth'),
    );
    const ownerContext = context(owner.memberId);

    await expect(
      teams.resolveAccount(
        workspaceId,
        { accountId: 'uninvited-account', name: 'Uninvited' },
        context('dsh-auth'),
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'invitation_required' } } },
    });
    await expect(
      teams.resolveExistingAccount(
        workspaceId,
        { accountId: 'uninvited-account', name: 'Uninvited' },
        context('dsh-auth'),
      ),
    ).resolves.toBeNull();

    const invitation = await teams.inviteMember(
      workspaceId,
      { accountId: 'invitee-account', name: 'Invitee' },
      ownerContext,
    );
    await expect(
      teams.invitationBelongsToAccount(workspaceId, invitation.invitationId, 'invitee-account'),
    ).resolves.toBe(true);
    await expect(
      teams.invitationBelongsToAccount(workspaceId, invitation.invitationId, 'other-account'),
    ).resolves.toBe(false);
    const memberPage = await teams.listMembers(workspaceId, { limit: 1 }, ownerContext);
    expect(memberPage.items).toHaveLength(1);
    expect(memberPage.items.every((member) => member.status !== 'pending')).toBe(true);
    expect(memberPage.pageInfo).toEqual({ nextCursor: null, hasMore: false });
    await expect(
      teams.acceptInvitation(
        workspaceId,
        invitation.invitationId,
        invitation.token,
        { accountId: 'other-account', name: 'Other' },
        context('dsh-auth'),
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'invitation_invalid' } } },
    });

    const accepted = await teams.acceptInvitation(
      workspaceId,
      invitation.invitationId,
      invitation.token,
      { accountId: 'invitee-account', name: 'Invitee' },
      context('dsh-auth'),
    );
    expect(accepted).toMatchObject({
      accountId: 'invitee-account',
      status: 'active',
    });
    expect(await teams.listMembers(workspaceId, { limit: 1 }, ownerContext)).toMatchObject({
      pageInfo: {
        nextCursor: expect.any(String),
        hasMore: true,
      },
    });
    await expect(
      teams.resolveExistingAccount(
        workspaceId,
        { accountId: 'invitee-account', name: 'Invitee' },
        context('dsh-auth'),
      ),
    ).resolves.toMatchObject({ accountId: 'invitee-account' });

    await expect(
      teams.acceptInvitation(
        workspaceId,
        invitation.invitationId,
        invitation.token,
        { accountId: 'invitee-account', name: 'Invitee' },
        context('dsh-auth'),
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'invitation_invalid' } } },
    });
  });

  it('stores direct team-root membership without creating a visible root department', async () => {
    const owner = await teams.resolveAccount(
      workspaceId,
      { accountId: 'root-owner', name: 'Root owner' },
      context('dsh-auth'),
      true,
    );
    const member = await teams.resolveAccount(
      workspaceId,
      { accountId: 'root-member', name: 'Root member' },
      context('dsh-auth'),
      true,
    );
    const ownerContext = context(owner.memberId);
    const department = await teams.createDepartment(
      workspaceId,
      { name: 'Engineering', parentDepartmentId: null, description: '' },
      ownerContext,
    );

    await teams.setDepartmentMembers(
      workspaceId,
      TEAM_ROOT_DEPARTMENT_ID,
      [owner.memberId, member.memberId],
      ownerContext,
    );
    await teams.setMemberDepartments(
      workspaceId,
      member.memberId,
      [TEAM_ROOT_DEPARTMENT_ID, department.departmentId],
      ownerContext,
    );

    const page = await teams.listMembers(workspaceId, { limit: 20 }, ownerContext);
    expect(
      page.items.find((item) => item.memberId === member.memberId)?.departmentIds.sort(),
    ).toEqual([TEAM_ROOT_DEPARTMENT_ID, department.departmentId].sort());
    expect((await teams.listDepartments(workspaceId, {}, ownerContext)).items).toEqual([
      expect.objectContaining({ departmentId: department.departmentId, name: 'Engineering' }),
    ]);
    await expect(
      teams.setDepartmentMembers(workspaceId, 'missing', [member.memberId], ownerContext),
    ).rejects.toMatchObject({
      problem: { error: { details: { field: 'departmentId', reason: 'not_found' } } },
    });
    await expect(
      teams.deleteDepartment(workspaceId, TEAM_ROOT_DEPARTMENT_ID, 1, ownerContext),
    ).rejects.toMatchObject({
      problem: { error: { details: { field: 'departmentId', reason: 'team_root_immutable' } } },
    });
    await expect(
      teams.updateDepartment(
        workspaceId,
        TEAM_ROOT_DEPARTMENT_ID,
        { name: 'Renamed root', version: 1 },
        ownerContext,
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { field: 'departmentId', reason: 'team_root_immutable' } } },
    });
    await expect(
      teams.moveDepartment(
        workspaceId,
        TEAM_ROOT_DEPARTMENT_ID,
        { parentDepartmentId: department.departmentId, version: 1 },
        ownerContext,
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { field: 'departmentId', reason: 'team_root_immutable' } } },
    });
  });

  it('reuses department and group names after soft deletion while preserving active uniqueness', async () => {
    const owner = await teams.resolveAccount(
      workspaceId,
      { accountId: 'name-owner', name: 'Name owner' },
      context('dsh-auth'),
      true,
    );
    const ownerContext = context(owner.memberId);
    const avatarUrl = 'data:image/png;base64,iVBORw0KGgo=';

    const firstDepartment = await teams.createDepartment(
      workspaceId,
      { name: '1', description: 'first', avatarUrl },
      ownerContext,
    );
    expect(firstDepartment.avatarUrl).toBe(avatarUrl);
    await teams.deleteDepartment(workspaceId, firstDepartment.departmentId, 1, ownerContext);
    const secondDepartment = await teams.createDepartment(
      workspaceId,
      { name: '1', description: 'second' },
      ownerContext,
    );
    expect(secondDepartment.departmentId).not.toBe(firstDepartment.departmentId);
    await expect(
      teams.updateDepartment(
        workspaceId,
        secondDepartment.departmentId,
        { name: '1', description: 'updated', avatarUrl, version: secondDepartment.version },
        ownerContext,
      ),
    ).resolves.toMatchObject({ description: 'updated', avatarUrl });
    await expect(
      teams.createDepartment(workspaceId, { name: '1' }, ownerContext),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'department_name_duplicate' } } },
    });
    await expect(
      teams.createDepartment(
        workspaceId,
        { name: '1', avatarUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
        ownerContext,
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { field: 'avatarUrl', reason: 'unsupported_format' } } },
    });
    await expect(
      teams.createDepartment(
        workspaceId,
        { name: 'Fake PNG', avatarUrl: 'data:image/png;base64,AAAA' },
        ownerContext,
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { field: 'avatarUrl', reason: 'invalid_data_uri' } } },
    });

    const parentA = await teams.createDepartment(workspaceId, { name: 'Parent A' }, ownerContext);
    const parentB = await teams.createDepartment(workspaceId, { name: 'Parent B' }, ownerContext);
    await teams.createDepartment(
      workspaceId,
      { name: 'Shared child', parentDepartmentId: parentA.departmentId },
      ownerContext,
    );
    await expect(
      teams.createDepartment(
        workspaceId,
        { name: 'Shared child', parentDepartmentId: parentB.departmentId },
        ownerContext,
      ),
    ).resolves.toMatchObject({ name: 'Shared child', parentDepartmentId: parentB.departmentId });

    await teams.createGroup(workspaceId, { name: 'Repeatable' }, ownerContext);
    const firstGroup = (await teams.listGroups(workspaceId, ownerContext)).items.find(
      (group) => group.name === 'Repeatable',
    )!;
    await teams.deleteGroup(workspaceId, firstGroup.groupId, ownerContext);
    await expect(
      teams.createGroup(workspaceId, { name: 'Repeatable' }, ownerContext),
    ).resolves.toMatchObject({ name: 'Repeatable' });
    await expect(
      teams.createGroup(workspaceId, { name: 'Repeatable' }, ownerContext),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'group_name_duplicate' } } },
    });

    const [departmentIndexes, groupIndexes] = await Promise.all([
      connection.collection('knowledge_team_departments').indexes(),
      connection.collection('knowledge_team_groups').indexes(),
    ]);
    expect(
      departmentIndexes.find((index) => index.name === 'ux_team_department_sibling_name'),
    ).toMatchObject({ partialFilterExpression: { deletedAt: null } });
    expect(groupIndexes.find((index) => index.name === 'ux_team_group_name')).toMatchObject({
      partialFilterExpression: { deletedAt: null },
    });
  });

  it('keeps group ownership transfer separate from the member batch and blocks admin escalation', async () => {
    const owner = await teams.resolveAccount(
      workspaceId,
      { accountId: 'group-owner', name: 'Group owner' },
      context('dsh-auth'),
      true,
    );
    const admin = await teams.resolveAccount(
      workspaceId,
      { accountId: 'group-admin', name: 'Group admin' },
      context('dsh-auth'),
      true,
    );
    const member = await teams.resolveAccount(
      workspaceId,
      { accountId: 'group-member', name: 'Group member' },
      context('dsh-auth'),
      true,
    );
    const ownerContext = context(owner.memberId);
    const created = await teams.createGroup(workspaceId, { name: 'Reviewers' }, ownerContext);
    await teams.setGroupMembers(
      workspaceId,
      created.groupId,
      [
        { memberId: owner.memberId, role: 'owner' },
        { memberId: admin.memberId, role: 'admin' },
        { memberId: member.memberId, role: 'member' },
      ],
      created.version,
      ownerContext,
    );
    const group = (await teams.listGroups(workspaceId, ownerContext)).items.find(
      (item) => item.groupId === created.groupId,
    )!;
    const adminContext = context(admin.memberId);

    await expect(
      teams.setGroupMembers(
        workspaceId,
        group.groupId,
        [
          { memberId: admin.memberId, role: 'owner' },
          { memberId: member.memberId, role: 'admin' },
        ],
        group.version,
        adminContext,
      ),
    ).rejects.toMatchObject({
      problem: { error: { details: { reason: 'group_owner_required' } } },
    });
    await expect(teams.deleteGroup(workspaceId, group.groupId, adminContext)).rejects.toMatchObject(
      {
        problem: { error: { details: { reason: 'group_owner_required' } } },
      },
    );
    await teams.setGroupMembers(
      workspaceId,
      group.groupId,
      [
        { memberId: owner.memberId, role: 'owner' },
        { memberId: admin.memberId, role: 'admin' },
      ],
      group.version,
      adminContext,
    );
    const remaining = (await teams.listGroups(workspaceId, ownerContext)).items.find(
      (item) => item.groupId === group.groupId,
    )!;
    expect(remaining.ownerMemberId).toBe(owner.memberId);
    expect(remaining.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ memberId: owner.memberId, role: 'owner' }),
        expect.objectContaining({ memberId: admin.memberId, role: 'admin' }),
      ]),
    );
    expect(remaining.members.some((item) => item.memberId === member.memberId)).toBe(false);
  });
});
