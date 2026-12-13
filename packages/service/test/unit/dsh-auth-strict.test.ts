import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  KnowledgeDshAuthProvider,
  signDshAssertion,
} from '../../src/modules/knowledge/adapter/dsh-auth.adapter';
import { resolvedMemberId } from '../../src/modules/knowledge/repository/team.repository';

const secret = 'dsh-test-secret';

function token(invitationId?: string): string {
  return signDshAssertion(
    {
      version: 1,
      issuer: 'deepseek-harness',
      audience: 'repo-kb',
      accountId: 'account-invitee',
      name: 'Invitee',
      teamId: 'team-a',
      ...(invitationId ? { invitationId } : {}),
      jti: randomUUID(),
      issuedAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    },
    secret,
  );
}

describe('strict DSH authentication', () => {
  it('returns a pending identity without creating a team member', async () => {
    const teams = {
      resolveExistingAccount: vi.fn(async () => null),
      pendingInvitationIds: vi.fn(async () => ['invite-a']),
    };
    const provider = new KnowledgeDshAuthProvider(
      { secret },
      teams as never,
    );
    await expect(
      provider.authenticate({
        authorization: `Bearer ${token('invite-a')}`,
        workspaceId: 'team-a',
        requestId: 'request',
        traceId: 'trace',
      }),
    ).resolves.toMatchObject({
      memberId: resolvedMemberId('account-invitee'),
      accountId: 'account-invitee',
      membershipStatus: 'pending',
      pendingInvitationId: 'invite-a',
    });
    expect(teams.resolveExistingAccount).toHaveBeenCalledOnce();
    expect(teams.pendingInvitationIds).toHaveBeenCalledOnce();
  });

  it('rejects an invitation id that does not belong to the signed account', async () => {
    const provider = new KnowledgeDshAuthProvider(
      { secret },
      {
        resolveExistingAccount: vi.fn(async () => null),
        pendingInvitationIds: vi.fn(async () => ['invite-a']),
      } as never,
    );
    await expect(
      provider.authenticate({
        authorization: `Bearer ${token('invite-other')}`,
        workspaceId: 'team-a',
        requestId: 'request',
        traceId: 'trace',
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
    });
  });
});
