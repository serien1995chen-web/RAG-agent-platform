export interface KnowledgeSubject {
  memberId: string;
  accountId?: string;
  accountName?: string;
  workspaceIds: readonly string[];
  scopes: readonly string[];
  authType: 'jwt' | 'api_key';
  isWorkspaceOwner: boolean;
  isTeamOwner?: boolean;
  membershipStatus?: 'active' | 'pending';
  pendingInvitationId?: string;
  groupIds?: readonly string[];
  departmentIds?: readonly string[];
  resolvedMembership?: true;
  apiKeyId?: string;
  apiKeyPrefix?: string;
  spaceIds?: readonly string[];
  ipHash?: string;
  userAgentHash?: string;
}

export interface KnowledgeAuthInput {
  authorization: string | undefined;
  workspaceId: string | null;
  requestId: string;
  traceId: string;
  consoleSession?: string;
  ipAddress?: string;
  userAgent?: string;
}
