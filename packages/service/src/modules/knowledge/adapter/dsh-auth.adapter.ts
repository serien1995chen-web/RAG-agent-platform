import { createHmac, timingSafeEqual } from 'node:crypto';
import { createKnowledgeError } from '@kb/contracts';
import Redis from 'ioredis';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import { resolvedMemberId, type KnowledgeTeamRepository } from '../repository/team.repository';
import type { KnowledgeAuthInput, KnowledgeSubject } from './auth.types';

export interface DshAssertionClaims {
  version: 1;
  issuer: 'deepseek-harness';
  audience: 'repo-kb';
  accountId: string;
  name: string;
  avatarUrl?: string | null;
  teamId: string;
  target?: 'knowledge' | 'team' | 'skills';
  invitationId?: string;
  parentOrigin?: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
}

export interface DshBridgeConfig {
  secret: string;
  clockSkewSeconds?: number;
}

function signature(payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payload).digest();
}

function isHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.origin === value.replace(/\/$/u, '')
    );
  } catch {
    return false;
  }
}

export function signDshAssertion(claims: DshAssertionClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return `dsh1_${payload}.${signature(payload, secret).toString('base64url')}`;
}

export function verifyDshAssertion(
  token: string,
  secret: string,
  now = Date.now(),
  clockSkewSeconds = 30,
): DshAssertionClaims | null {
  if (!token.startsWith('dsh1_')) return null;
  const [payload, supplied] = token.slice('dsh1_'.length).split('.');
  if (!payload || !supplied) return null;
  const expected = signature(payload, secret);
  let actual: Buffer;
  try {
    actual = Buffer.from(supplied, 'base64url');
  } catch {
    return null;
  }
  if (actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const claims = value as Partial<DshAssertionClaims>;
  const nowSeconds = Math.floor(now / 1000);
  if (
    claims.version !== 1 ||
    claims.issuer !== 'deepseek-harness' ||
    claims.audience !== 'repo-kb' ||
    typeof claims.accountId !== 'string' ||
    claims.accountId.trim().length === 0 ||
    typeof claims.name !== 'string' ||
    typeof claims.teamId !== 'string' ||
    claims.teamId.trim().length === 0 ||
    typeof claims.jti !== 'string' ||
    typeof claims.issuedAt !== 'number' ||
    typeof claims.expiresAt !== 'number' ||
    claims.issuedAt > nowSeconds + clockSkewSeconds ||
    claims.expiresAt <= nowSeconds - clockSkewSeconds ||
    claims.expiresAt <= claims.issuedAt ||
    (claims.parentOrigin !== undefined &&
      (typeof claims.parentOrigin !== 'string' || !isHttpOrigin(claims.parentOrigin)))
  ) {
    return null;
  }
  return claims as DshAssertionClaims;
}

function assertionHeader(input: KnowledgeAuthInput): string | null {
  if (input.authorization?.startsWith('Bearer ')) {
    return input.authorization.slice('Bearer '.length).trim();
  }
  return null;
}

export class KnowledgeDshAuthProvider {
  constructor(
    private readonly config: DshBridgeConfig,
    private readonly teams: KnowledgeTeamRepository,
  ) {}

  async authenticate(input: KnowledgeAuthInput): Promise<KnowledgeSubject> {
    const token = assertionHeader(input);
    if (!token) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_AUTH_REQUIRED',
        requestId: input.requestId,
        traceId: input.traceId,
      });
    }
    const claims = verifyDshAssertion(
      token,
      this.config.secret,
      Date.now(),
      this.config.clockSkewSeconds,
    );
    if (!claims) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_AUTH_REQUIRED',
        requestId: input.requestId,
        traceId: input.traceId,
        details: { reason: 'dsh_assertion_invalid' },
      });
    }
    const workspaceId = input.workspaceId ?? claims.teamId;
    if (workspaceId !== claims.teamId) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_FORBIDDEN',
        requestId: input.requestId,
        traceId: input.traceId,
        details: { reason: 'team_context_mismatch' },
      });
    }
    const context: TenantContext = {
      workspaceId,
      memberId: 'dsh-auth',
      requestId: input.requestId,
      traceId: input.traceId,
      scopes: [],
      isWorkspaceOwner: false,
    };
    const principal = await this.teams.resolveExistingAccount(
      workspaceId,
      {
        accountId: claims.accountId,
        name: claims.name,
        avatarUrl: claims.avatarUrl,
      },
      context,
    );
    if (!principal) {
      const pendingInvitationIds = await this.teams.pendingInvitationIds(
        workspaceId,
        claims.accountId,
      );
      if (
        claims.invitationId !== undefined &&
        !pendingInvitationIds.includes(claims.invitationId)
      ) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_FORBIDDEN',
          requestId: input.requestId,
          traceId: input.traceId,
          details: { reason: 'invitation_not_pending' },
        });
      }
      return {
        memberId: resolvedMemberId(claims.accountId),
        accountId: claims.accountId,
        accountName: claims.name,
        workspaceIds: [workspaceId],
        scopes: ['knowledge:read', 'knowledge:write'],
        authType: 'jwt',
        isWorkspaceOwner: false,
        isTeamOwner: false,
        membershipStatus: 'pending',
        resolvedMembership: true,
        ...(claims.invitationId ? { pendingInvitationId: claims.invitationId } : {}),
      };
    }
    return {
      memberId: principal.memberId,
      accountId: principal.accountId,
      accountName: principal.memberName,
      workspaceIds: [workspaceId],
      scopes: ['knowledge:read', 'knowledge:search', 'knowledge:write', 'knowledge:manage'],
      authType: 'jwt',
      isWorkspaceOwner: false,
      isTeamOwner: principal.isTeamOwner,
      membershipStatus: 'active',
      resolvedMembership: true,
      groupIds: principal.groupIds,
      departmentIds: principal.departmentIds,
    };
  }
}

export async function consumeDshLaunchTicket(
  redisUrl: string,
  redisPrefix: string,
  jti: string,
  accountId: string,
): Promise<boolean> {
  const redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    lazyConnect: true,
  });
  try {
    await redis.connect();
    const accepted = await redis.set(
      `${redisPrefix ? `${redisPrefix}:` : ''}kb:dsh:launch:${jti}`,
      accountId,
      'EX',
      120,
      'NX',
    );
    return accepted === 'OK';
  } finally {
    await redis.quit();
  }
}
