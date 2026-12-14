import {
  createConsoleSession,
  createKnowledgeMongoConnection,
  KnowledgeTeamRepository,
  loadKnowledgeRuntimeConfig,
} from '@kb/service';
import { verifyConsoleSession } from '@kb/service';
import type { NextApiRequest, NextApiResponse } from 'next';

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('Allow', 'GET, POST');
    response.status(405).end();
    return;
  }
  try {
    const config = loadKnowledgeRuntimeConfig();
    if (config.auth.mode === 'dsh') {
      const token = request.cookies.kb_console_session;
      let session = token ? verifyConsoleSession(token, config.auth.secret) : null;
      if (!session) {
        response.status(401).json({ error: { code: 'KNOWLEDGE_AUTH_REQUIRED' } });
        return;
      }
      let connections: Awaited<ReturnType<typeof createKnowledgeMongoConnection>> | undefined;
      if (session.membershipStatus === 'pending' && session.accountId) {
        try {
          connections = await createKnowledgeMongoConnection(config.mongoUri);
          const teams = new KnowledgeTeamRepository(connections);
          const principal = await teams.resolveExistingAccount(
            session.workspaceId,
            {
              accountId: session.accountId,
              name: session.accountName ?? session.accountId,
            },
            {
              workspaceId: session.workspaceId,
              memberId: session.memberId,
              requestId: 'console-session-refresh',
              traceId: 'console-session-refresh',
              scopes: session.scopes,
              isWorkspaceOwner: false,
            },
          );
          if (principal) {
            session = {
              workspaceId: session.workspaceId,
              memberId: principal.memberId,
              accountId: principal.accountId,
              accountName: principal.memberName,
              scopes: ['knowledge:read', 'knowledge:search', 'knowledge:write', 'knowledge:manage'],
              isWorkspaceOwner: false,
              membershipStatus: 'active',
              groupIds: principal.groupIds,
              departmentIds: principal.departmentIds,
              expiresAt: session.expiresAt,
            };
            response.setHeader(
              'Set-Cookie',
              `kb_console_session=${createConsoleSession(
                {
                  workspaceId: session.workspaceId,
                  memberId: session.memberId,
                  accountId: session.accountId,
                  accountName: session.accountName,
                  scopes: session.scopes,
                  isWorkspaceOwner: false,
                  membershipStatus: 'active',
                  groupIds: principal.groupIds,
                  departmentIds: principal.departmentIds,
                },
                config.auth.secret,
              )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`,
            );
          }
        } finally {
          await connections?.close();
        }
      }
      response.setHeader('Cache-Control', 'no-store');
      response.status(200).json({
        workspaceId: session.workspaceId,
        memberId: session.memberId,
        accountId: session.accountId,
        accountName: session.accountName,
        scopes: session.scopes,
        isWorkspaceOwner: false,
        membershipStatus: session.membershipStatus ?? 'active',
        ...(session.pendingInvitationId
          ? { pendingInvitationId: session.pendingInvitationId }
          : {}),
        groupIds: session.groupIds ?? [],
        departmentIds: session.departmentIds ?? [],
        expiresIn: Math.max(0, session.expiresAt - Math.floor(Date.now() / 1000)),
      });
      return;
    }
    if (config.auth.mode !== 'mock' || config.environment === 'production') {
      response.status(503).json({ error: { code: 'KNOWLEDGE_AUTH_REQUIRED' } });
      return;
    }
    const fixture = config.auth.fixture;
    const session = createConsoleSession(
      {
        workspaceId: fixture.workspaceId,
        memberId: fixture.memberId,
        scopes: fixture.scopes,
        isWorkspaceOwner: fixture.isWorkspaceOwner,
      },
      fixture.token,
    );
    response.setHeader(
      'Set-Cookie',
      `kb_console_session=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600`,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.status(200).json({
      workspaceId: fixture.workspaceId,
      memberId: fixture.memberId,
      scopes: fixture.scopes,
      isWorkspaceOwner: fixture.isWorkspaceOwner,
      expiresIn: 3600,
    });
  } catch {
    response.status(503).json({ error: { code: 'KNOWLEDGE_DEPENDENCY_UNAVAILABLE' } });
  }
}
