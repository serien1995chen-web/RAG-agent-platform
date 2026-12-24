import {
  createConsoleSession,
  createKnowledgeMongoConnection,
  consumeDshLaunchTicket,
  KnowledgeTeamRepository,
  loadKnowledgeRuntimeConfig,
  resolvedMemberId,
  verifyDshAssertion,
} from '@kb/service';
import type { NextApiRequest, NextApiResponse } from 'next';

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
): Promise<void> {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    response.status(405).end();
    return;
  }
  const ticket = first(request.query.ticket);
  const target = first(request.query.target) || 'knowledge';
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  if (!ticket) {
    response.status(401).json({ error: { code: 'KNOWLEDGE_AUTH_REQUIRED' } });
    return;
  }
  let connections: Awaited<ReturnType<typeof createKnowledgeMongoConnection>> | undefined;
  try {
    const config = loadKnowledgeRuntimeConfig();
    if (config.auth.mode !== 'dsh') {
      response.status(503).json({ error: { code: 'KNOWLEDGE_AUTH_REQUIRED' } });
      return;
    }
    const claims = verifyDshAssertion(
      ticket,
      config.auth.secret,
      Date.now(),
      config.auth.clockSkewSeconds,
    );
    if (
      !claims ||
      claims.target !== target ||
      (target !== 'knowledge' && target !== 'team' && target !== 'skills')
    ) {
      response.status(401).json({ error: { code: 'KNOWLEDGE_AUTH_REQUIRED' } });
      return;
    }
    const accepted = await consumeDshLaunchTicket(
      config.redisUrl,
      config.redisPrefix,
      claims.jti,
      claims.accountId,
    );
    if (!accepted) {
      response.status(409).json({ error: { code: 'KNOWLEDGE_CONFLICT' } });
      return;
    }
    connections = await createKnowledgeMongoConnection(config.mongoUri);
    const teams = new KnowledgeTeamRepository(connections, {
      ...(config.teamBootstrap?.ownerMemberId
        ? { bootstrapOwnerMemberId: config.teamBootstrap.ownerMemberId }
        : {}),
      autoBootstrapOwner: config.teamBootstrap?.autoOwner === true,
    });
    const principal = await teams.resolveExistingAccount(
      claims.teamId,
      {
        accountId: claims.accountId,
        name: claims.name,
        avatarUrl: claims.avatarUrl,
      },
      {
        workspaceId: claims.teamId,
        memberId: claims.accountId,
        requestId: claims.jti,
        traceId: claims.jti,
        scopes: ['knowledge:read', 'knowledge:write', 'knowledge:manage'],
        isWorkspaceOwner: false,
      },
    );
    if (
      !principal &&
      (target !== 'team' ||
        !claims.invitationId ||
        !(await teams.invitationBelongsToAccount(
          claims.teamId,
          claims.invitationId,
          claims.accountId,
        )))
    ) {
      response.status(403).json({ error: { code: 'KNOWLEDGE_FORBIDDEN' } });
      return;
    }
    const memberId = principal?.memberId ?? resolvedMemberId(claims.accountId);
    const session = createConsoleSession(
      {
        workspaceId: claims.teamId,
        memberId,
        accountId: claims.accountId,
        accountName: principal?.memberName ?? claims.name,
        scopes: principal
          ? ['knowledge:read', 'knowledge:search', 'knowledge:write', 'knowledge:manage']
          : ['knowledge:read', 'knowledge:write'],
        isWorkspaceOwner: false,
        membershipStatus: principal ? 'active' : 'pending',
        ...(principal
          ? {
              groupIds: principal.groupIds,
              departmentIds: principal.departmentIds,
            }
          : {}),
        ...(!principal && claims.invitationId ? { pendingInvitationId: claims.invitationId } : {}),
      },
      config.auth.secret,
    );
    response.setHeader(
      'Set-Cookie',
      `kb_console_session=${session}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`,
    );
    const destination =
      target === 'team'
        ? `/team?teamId=${encodeURIComponent(claims.teamId)}${
            claims.invitationId ? `&invitationId=${encodeURIComponent(claims.invitationId)}` : ''
          }${claims.parentOrigin ? `&embedOrigin=${encodeURIComponent(claims.parentOrigin)}` : ''}`
        : target === 'skills'
          ? `/skills${
              claims.parentOrigin ? `?embedOrigin=${encodeURIComponent(claims.parentOrigin)}` : ''
            }`
          : `/dataset/list${
              claims.parentOrigin ? `?embedOrigin=${encodeURIComponent(claims.parentOrigin)}` : ''
            }`;
    response.redirect(302, destination);
  } catch {
    response.status(503).json({ error: { code: 'KNOWLEDGE_DEPENDENCY_UNAVAILABLE' } });
  } finally {
    await Promise.allSettled([connections?.close() ?? Promise.resolve()]);
  }
}
