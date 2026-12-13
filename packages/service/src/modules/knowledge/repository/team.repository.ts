import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { TEAM_ROOT_DEPARTMENT_ID, createKnowledgeError } from '@kb/contracts';
import { Types, type ClientSession, type Connection } from 'mongoose';
import { registerKnowledgeModels } from '../../../shared/persistence/schemas/knowledge-index';
import { normalizedName } from '../../../shared/persistence/knowledge/common.schema';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import type {
  KnowledgeTeamDepartmentDoc,
  KnowledgeTeamDoc,
  KnowledgeTeamGroupDoc,
  KnowledgeTeamGroupMemberDoc,
  KnowledgeTeamInvitationDoc,
  KnowledgeTeamMemberDoc,
} from '../../../shared/persistence/schemas/knowledge-team.schemas';

type Plain<T> = T & { _id: Types.ObjectId };

export interface DshAccountIdentity {
  accountId: string;
  name: string;
  avatarUrl?: string | null;
}

export interface TeamResolverOptions {
  bootstrapOwnerMemberId?: string;
  autoBootstrapOwner?: boolean;
  teamName?: string;
}

export interface ResolvedKnowledgePrincipal {
  workspaceId: string;
  memberId: string;
  accountId: string;
  memberName: string;
  avatarUrl: string | null;
  isTeamOwner: boolean;
  departmentIds: string[];
  groupIds: string[];
}

function failure(
  context: TenantContext,
  reason: string,
  details: Record<string, unknown> = {},
): never {
  throw createKnowledgeError({
    code: 'KNOWLEDGE_FORBIDDEN',
    requestId: context.requestId,
    traceId: context.traceId,
    details: { reason, ...details },
  });
}

function validation(context: TenantContext, field: string, reason = 'invalid'): never {
  throw createKnowledgeError({
    code: 'KNOWLEDGE_VALIDATION_FAILED',
    requestId: context.requestId,
    traceId: context.traceId,
    details: { field, reason },
  });
}

function conflict(
  context: TenantContext,
  reason: string,
  details: Record<string, unknown> = {},
): never {
  throw createKnowledgeError({
    code: 'KNOWLEDGE_CONFLICT',
    requestId: context.requestId,
    traceId: context.traceId,
    details: { reason, ...details },
  });
}

function cleanName(value: unknown, context: TenantContext, field = 'name'): string {
  const name = String(value ?? '').trim();
  if (name.length === 0 || name.length > 120) validation(context, field, 'length');
  return name;
}

function cleanDescription(value: unknown, context: TenantContext): string {
  const description = String(value ?? '');
  if (description.length > 500) validation(context, 'description', 'length');
  return description;
}

const DEPARTMENT_AVATAR_MAX_CHARS = 262_144;
const DEPARTMENT_AVATAR_DATA_URI = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u;

function hasExpectedImageSignature(mimeType: string, payload: string): boolean {
  const bytes = Buffer.from(payload, 'base64');
  if (mimeType === 'png') {
    return bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mimeType === 'jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function cleanDepartmentAvatarUrl(value: unknown, context: TenantContext): string | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const avatarUrl = String(value).trim();
  if (avatarUrl.length > DEPARTMENT_AVATAR_MAX_CHARS) {
    validation(context, 'avatarUrl', 'too_large');
  }
  const dataUri = DEPARTMENT_AVATAR_DATA_URI.exec(avatarUrl);
  if (dataUri) {
    if (dataUri[2]!.length % 4 !== 0 || !hasExpectedImageSignature(dataUri[1]!, dataUri[2]!)) {
      validation(context, 'avatarUrl', 'invalid_data_uri');
    }
    return avatarUrl;
  }
  try {
    const url = new URL(avatarUrl);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
  } catch {
    // Fall through to the structured validation error below.
  }
  validation(context, 'avatarUrl', 'unsupported_format');
}

function duplicateName(error: unknown): boolean {
  return (error as { code?: number }).code === 11000;
}

export function resolvedMemberId(accountId: string): string {
  return `member_${createHash('sha256').update(accountId).digest('hex').slice(0, 24)}`;
}

export function personalTeamWorkspaceId(accountId: string): string {
  return `team_${createHash('sha256').update(accountId).digest('hex').slice(0, 24)}`;
}

function invitationHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function memberDto(
  member: Plain<KnowledgeTeamMemberDoc>,
  team: Plain<KnowledgeTeamDoc>,
  departments: string[] = [],
  groups: string[] = [],
) {
  return {
    memberId: member.memberId,
    accountId: member.accountId,
    name: member.name,
    avatarUrl: member.avatarUrl,
    status: member.status,
    role: member.memberId === team.ownerMemberId ? 'owner' : 'member',
    departmentIds: departments,
    groupIds: groups,
    joinedAt: member.joinedAt.toISOString(),
    updatedAt: member.updatedAt.toISOString(),
    version: member.version,
  };
}

function teamDto(team: Plain<KnowledgeTeamDoc>) {
  return {
    teamId: team.workspaceId,
    name: team.name,
    ownerMemberId: team.ownerMemberId,
    status: team.status,
    version: team.version,
    updatedAt: team.updatedAt.toISOString(),
  };
}

function departmentDto(
  department: Plain<KnowledgeTeamDepartmentDoc>,
  counts: { memberCount: number; childCount: number },
) {
  return {
    departmentId: department.departmentId,
    parentDepartmentId: department.parentDepartmentId,
    path: department.path,
    name: department.name,
    description: department.description,
    avatarUrl: department.avatarUrl,
    memberCount: counts.memberCount,
    childCount: counts.childCount,
    version: department.version,
    updatedAt: department.updatedAt.toISOString(),
  };
}

function groupDto(
  group: Plain<KnowledgeTeamGroupDoc>,
  members: Array<{
    memberId: string;
    name: string;
    avatarUrl: string | null;
    role: 'owner' | 'admin' | 'member';
  }>,
) {
  return {
    groupId: group.groupId,
    name: group.name,
    avatarUrl: group.avatarUrl,
    ownerMemberId: group.ownerMemberId,
    members,
    version: group.version,
    updatedAt: group.updatedAt.toISOString(),
  };
}

export class KnowledgeTeamRepository {
  private readonly models;

  constructor(
    private readonly connection: Connection,
    private readonly options: TeamResolverOptions = {},
  ) {
    this.models = registerKnowledgeModels(connection);
  }

  private async team(workspaceId: string): Promise<Plain<KnowledgeTeamDoc> | null> {
    return this.models.KnowledgeTeam.findOne({
      workspaceId,
      status: 'active',
      deletedAt: null,
    }).lean() as Promise<Plain<KnowledgeTeamDoc> | null>;
  }

  private async ensureTeam(
    workspaceId: string,
    account: DshAccountIdentity,
    context: TenantContext,
    session?: ClientSession,
    allowExistingTeamJoin = false,
  ): Promise<{ team: Plain<KnowledgeTeamDoc>; member: Plain<KnowledgeTeamMemberDoc> }> {
    let createdTeam = false;
    let team = (await this.models.KnowledgeTeam.findOne({
      workspaceId,
      deletedAt: null,
    })
      .session(session ?? null)
      .lean()) as Plain<KnowledgeTeamDoc> | null;
    let member = (await this.models.KnowledgeTeamMember.findOne({
      workspaceId,
      accountId: account.accountId,
      deletedAt: null,
    })
      .session(session ?? null)
      .lean()) as Plain<KnowledgeTeamMemberDoc> | null;

    if (!team) {
      const ownerMemberId =
        this.options.bootstrapOwnerMemberId ?? resolvedMemberId(account.accountId);
      try {
        const created = await this.models.KnowledgeTeam.create(
          [
            {
              workspaceId,
              version: 1,
              deletedAt: null,
              createdByMemberId: ownerMemberId,
              updatedByMemberId: ownerMemberId,
              name: this.options.teamName?.trim() || `${account.name || '我的'}团队`,
              ownerMemberId,
              status: 'active',
            },
          ],
          { session, ordered: true },
        );
        team = created[0]!.toObject() as Plain<KnowledgeTeamDoc>;
        createdTeam = true;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        team = (await this.models.KnowledgeTeam.findOne({
          workspaceId,
          deletedAt: null,
        })
          .session(session ?? null)
          .lean()) as Plain<KnowledgeTeamDoc>;
      }
    }
    if (!team) validation(context, 'team');

    if (
      this.options.autoBootstrapOwner === true &&
      this.options.bootstrapOwnerMemberId !== undefined &&
      account.accountId === this.options.bootstrapOwnerMemberId &&
      team.ownerMemberId !== this.options.bootstrapOwnerMemberId
    ) {
      const previousOwnerMemberId = team.ownerMemberId;
      await this.models.KnowledgeTeam.updateOne(
        { _id: team._id, workspaceId },
        {
          $set: {
            ownerMemberId: this.options.bootstrapOwnerMemberId,
            updatedByMemberId: this.options.bootstrapOwnerMemberId,
          },
          $inc: { version: 1 },
        },
        { session },
      );
      await this.models.KnowledgeTeamMember.updateOne(
        { workspaceId, memberId: previousOwnerMemberId, accountId: previousOwnerMemberId },
        {
          $set: {
            status: 'leave',
            deletedAt: new Date(),
            updatedByMemberId: this.options.bootstrapOwnerMemberId,
          },
          $inc: { version: 1 },
        },
        { session },
      );
      team = {
        ...team,
        ownerMemberId: this.options.bootstrapOwnerMemberId,
        updatedByMemberId: this.options.bootstrapOwnerMemberId,
        version: team.version + 1,
      };
    }

    if (
      this.options.autoBootstrapOwner === true &&
      this.options.bootstrapOwnerMemberId !== undefined &&
      account.accountId === this.options.bootstrapOwnerMemberId &&
      team.ownerMemberId === this.options.bootstrapOwnerMemberId &&
      member !== null &&
      member.memberId !== this.options.bootstrapOwnerMemberId
    ) {
      await this.models.KnowledgeTeamMember.updateOne(
        { _id: member._id, workspaceId },
        {
          $set: {
            memberId: this.options.bootstrapOwnerMemberId,
            updatedByMemberId: this.options.bootstrapOwnerMemberId,
          },
          $inc: { version: 1 },
        },
        { session },
      );
      member = {
        ...member,
        memberId: this.options.bootstrapOwnerMemberId,
        updatedByMemberId: this.options.bootstrapOwnerMemberId,
        version: member.version + 1,
      };
    }

    if (!member) {
      const unboundBootstrap =
        this.options.autoBootstrapOwner === true &&
        team.ownerMemberId === this.options.bootstrapOwnerMemberId
          ? await this.models.KnowledgeTeamMember.findOne({
              workspaceId,
              memberId: team.ownerMemberId,
              accountId: team.ownerMemberId,
              deletedAt: null,
            })
              .session(session ?? null)
              .lean()
          : null;
      const requestedMemberId = unboundBootstrap
        ? team.ownerMemberId
        : resolvedMemberId(account.accountId);
      const mayCreateOwnerMember =
        createdTeam ||
        allowExistingTeamJoin ||
        (this.options.autoBootstrapOwner === true &&
          this.options.bootstrapOwnerMemberId === account.accountId &&
          team.ownerMemberId === this.options.bootstrapOwnerMemberId);
      if (!unboundBootstrap && !mayCreateOwnerMember) {
        failure(context, 'invitation_required');
      }
      if (unboundBootstrap) {
        member = (await this.models.KnowledgeTeamMember.findOneAndUpdate(
          { workspaceId, memberId: team.ownerMemberId, deletedAt: null },
          {
            $set: {
              accountId: account.accountId,
              name: account.name,
              avatarUrl: account.avatarUrl ?? null,
              updatedByMemberId: requestedMemberId,
            },
            $inc: { version: 1 },
          },
          { new: true, session },
        ).lean()) as Plain<KnowledgeTeamMemberDoc>;
      } else {
        try {
          const created = await this.models.KnowledgeTeamMember.create(
            [
              {
                workspaceId,
                version: 1,
                deletedAt: null,
                createdByMemberId: context.memberId,
                updatedByMemberId: context.memberId,
                memberId: requestedMemberId,
                accountId: account.accountId,
                name: account.name,
                avatarUrl: account.avatarUrl ?? null,
                status: 'active',
                joinedAt: new Date(),
              },
            ],
            { session, ordered: true },
          );
          member = created[0]!.toObject() as Plain<KnowledgeTeamMemberDoc>;
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) throw error;
          member = (await this.models.KnowledgeTeamMember.findOne({
            workspaceId,
            accountId: account.accountId,
            deletedAt: null,
          })
            .session(session ?? null)
            .lean()) as Plain<KnowledgeTeamMemberDoc>;
        }
      }
    }
    if (!member || member.status !== 'active') failure(context, 'member_inactive');
    return { team, member };
  }

  async resolveAccount(
    workspaceId: string,
    account: DshAccountIdentity,
    context: TenantContext,
    allowExistingTeamJoin = false,
  ): Promise<ResolvedKnowledgePrincipal> {
    const { member } = await this.ensureTeam(
      workspaceId,
      account,
      context,
      undefined,
      allowExistingTeamJoin,
    );
    if (member.name !== account.name || member.avatarUrl !== (account.avatarUrl ?? null)) {
      await this.models.KnowledgeTeamMember.updateOne(
        { workspaceId, memberId: member.memberId, deletedAt: null },
        {
          $set: {
            name: account.name,
            avatarUrl: account.avatarUrl ?? null,
            updatedByMemberId: member.memberId,
          },
          $inc: { version: 1 },
        },
      );
    }
    return this.principalContext(workspaceId, member.memberId, context);
  }

  async resolveExistingAccount(
    workspaceId: string,
    account: DshAccountIdentity,
    context: TenantContext,
  ): Promise<ResolvedKnowledgePrincipal | null> {
    const member = (await this.models.KnowledgeTeamMember.findOne({
      workspaceId,
      accountId: account.accountId,
      status: 'active',
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamMemberDoc> | null;
    if (!member) return null;
    if (member.name !== account.name || member.avatarUrl !== (account.avatarUrl ?? null)) {
      await this.models.KnowledgeTeamMember.updateOne(
        { workspaceId, memberId: member.memberId, status: 'active', deletedAt: null },
        {
          $set: {
            name: account.name,
            avatarUrl: account.avatarUrl ?? null,
            updatedByMemberId: member.memberId,
          },
          $inc: { version: 1 },
        },
      );
    }
    return this.principalContext(workspaceId, member.memberId, context);
  }

  async pendingInvitationIds(workspaceId: string, accountId: string): Promise<string[]> {
    const rows = (await this.models.KnowledgeTeamInvitation.find({
      workspaceId,
      accountId,
      status: 'pending',
      expiresAt: { $gt: new Date() },
      deletedAt: null,
    })
      .select({ invitationId: 1 })
      .lean()) as Array<{ invitationId: string }>;
    return rows.map((row) => row.invitationId);
  }

  async invitationBelongsToAccount(
    workspaceId: string,
    invitationId: string,
    accountId: string,
  ): Promise<boolean> {
    return Boolean(
      await this.models.KnowledgeTeamInvitation.exists({
        workspaceId,
        invitationId,
        accountId,
        status: 'pending',
        expiresAt: { $gt: new Date() },
        deletedAt: null,
      }),
    );
  }

  async principalContext(
    workspaceId: string,
    resolvedMemberId: string,
    context: TenantContext,
  ): Promise<ResolvedKnowledgePrincipal> {
    const [team, member, departmentLinks, groupLinks] = await Promise.all([
      this.team(workspaceId),
      this.models.KnowledgeTeamMember.findOne({
        workspaceId,
        memberId: resolvedMemberId,
        status: 'active',
        deletedAt: null,
      }).lean() as Promise<Plain<KnowledgeTeamMemberDoc> | null>,
      this.models.KnowledgeTeamDepartmentMember.find({
        workspaceId,
        memberId: resolvedMemberId,
        deletedAt: null,
      })
        .select({ departmentId: 1 })
        .lean() as Promise<Array<{ departmentId: string }>>,
      this.models.KnowledgeTeamGroupMember.find({
        workspaceId,
        memberId: resolvedMemberId,
        deletedAt: null,
      })
        .select({ groupId: 1 })
        .lean() as Promise<Array<{ groupId: string }>>,
    ]);
    if (!team || !member) failure(context, 'member_inactive');
    const directDepartmentIds = departmentLinks
      .map((entry) => entry.departmentId)
      .filter((departmentId) => departmentId !== TEAM_ROOT_DEPARTMENT_ID);
    const departments = directDepartmentIds.length
      ? ((await this.models.KnowledgeTeamDepartment.find({
          workspaceId,
          departmentId: { $in: directDepartmentIds },
          deletedAt: null,
        })
          .select({ path: 1 })
          .lean()) as Array<{ path: string[] }>)
      : [];
    return {
      workspaceId,
      memberId: member.memberId,
      accountId: member.accountId,
      memberName: member.name,
      avatarUrl: member.avatarUrl,
      isTeamOwner: team.ownerMemberId === member.memberId,
      departmentIds: [
        ...new Set([
          ...directDepartmentIds,
          ...departments.flatMap((department) => department.path),
        ]),
      ],
      groupIds: [...new Set(groupLinks.map((entry) => entry.groupId))],
    };
  }

  private async ensurePersonalTeam(account: DshAccountIdentity) {
    const workspaceId = personalTeamWorkspaceId(account.accountId);
    const memberId = resolvedMemberId(account.accountId);
    const existing = (await this.models.KnowledgeTeam.findOne({
      workspaceId,
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamDoc> | null;
    if (existing) return;
    const existingMembership = await this.models.KnowledgeTeamMember.findOne({
      accountId: account.accountId,
      status: 'active',
      deletedAt: null,
    })
      .select({ _id: 1 })
      .lean();
    if (existingMembership) return;

    const session = await this.connection.startSession();
    const now = new Date();
    try {
      await session.withTransaction(async () => {
        await this.models.KnowledgeTeam.updateOne(
          { workspaceId },
          {
            $setOnInsert: {
              workspaceId,
              version: 1,
              deletedAt: null,
              createdAt: now,
              updatedAt: now,
              createdByMemberId: memberId,
              updatedByMemberId: memberId,
              name: `${account.name.trim() || '我的'}团队`,
              ownerMemberId: memberId,
              status: 'active',
            },
          },
          { upsert: true, session, timestamps: false },
        );
        await this.models.KnowledgeTeamMember.updateOne(
          { workspaceId, memberId },
          {
            $setOnInsert: {
              workspaceId,
              version: 1,
              deletedAt: null,
              createdAt: now,
              updatedAt: now,
              createdByMemberId: memberId,
              updatedByMemberId: memberId,
              memberId,
              accountId: account.accountId,
              name: account.name.trim() || `DSH ${account.accountId.slice(-8)}`,
              avatarUrl: account.avatarUrl ?? null,
              status: 'active',
              joinedAt: now,
            },
          },
          { upsert: true, session, timestamps: false },
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async listTeams(account: DshAccountIdentity) {
    await this.ensurePersonalTeam(account);
    const accountId = account.accountId;
    const memberRows = (await this.models.KnowledgeTeamMember.find({
      accountId,
      status: 'active',
      deletedAt: null,
    })
      .sort({ joinedAt: 1, _id: 1 })
      .lean()) as Plain<KnowledgeTeamMemberDoc>[];
    if (memberRows.length === 0) return { items: [], invitations: [] };
    const workspaceIds = [...new Set(memberRows.map((entry) => entry.workspaceId))];
    const teams = (await this.models.KnowledgeTeam.find({
      workspaceId: { $in: workspaceIds },
      status: 'active',
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamDoc>[];
    const teamByWorkspace = new Map(teams.map((team) => [team.workspaceId, team]));
    const invitations = await this.pendingInvitations(accountId);
    return {
      items: memberRows.flatMap((member) => {
        const team = teamByWorkspace.get(member.workspaceId);
        return team ? [{ ...teamDto(team), memberId: member.memberId }] : [];
      }),
      invitations,
    };
  }

  private async pendingInvitations(accountId: string) {
    const now = new Date();
    const rows = (await this.models.KnowledgeTeamInvitation.find({
      accountId,
      status: 'pending',
      expiresAt: { $gt: now },
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamInvitationDoc>[];
    if (rows.length === 0) return [];
    const teams = (await this.models.KnowledgeTeam.find({
      workspaceId: { $in: rows.map((row) => row.workspaceId) },
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamDoc>[];
    const byWorkspace = new Map(teams.map((team) => [team.workspaceId, team]));
    return rows.flatMap((row) => {
      const team = byWorkspace.get(row.workspaceId);
      return team
        ? [
            {
              invitationId: row.invitationId,
              teamId: row.workspaceId,
              teamName: team.name,
              invitedName: row.invitedName,
              expiresAt: row.expiresAt.toISOString(),
            },
          ]
        : [];
    });
  }

  private async assertOwner(workspaceId: string, context: TenantContext) {
    const principal = await this.principalContext(workspaceId, context.memberId, context);
    if (!principal.isTeamOwner) failure(context, 'team_owner_required');
    return principal;
  }

  async listMembers(
    workspaceId: string,
    query: {
      keyword?: string;
      status?: string;
      limit?: number;
      cursor?: string;
    },
    context: TenantContext,
  ) {
    await this.principalContext(workspaceId, context.memberId, context);
    const team = await this.team(workspaceId);
    if (!team) failure(context, 'team_not_found');
    const keyword = query.keyword?.trim();
    const memberFilter: Record<string, unknown> = {
      workspaceId,
      deletedAt: null,
    };
    if (query.status && query.status !== 'pending') memberFilter.status = query.status;
    if (keyword) {
      const regex = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      memberFilter.$or = [{ name: regex }, { accountId: regex }];
    }
    if (query.cursor && !Types.ObjectId.isValid(query.cursor)) {
      validation(context, 'cursor', 'invalid');
    }
    const limit = Math.max(
      1,
      Math.min(Number.isFinite(query.limit) ? Number(query.limit) : 200, 500),
    );
    const rows =
      query.status === 'pending'
        ? []
        : ((await this.models.KnowledgeTeamMember.find({
            ...memberFilter,
            ...(query.cursor ? { _id: { $gt: new Types.ObjectId(query.cursor) } } : {}),
          })
            .sort({ _id: 1 })
            .limit(limit + 1)
            .lean()) as Plain<KnowledgeTeamMemberDoc>[]);
    const hasMore = rows.length > limit;
    const members = hasMore ? rows.slice(0, limit) : rows;
    const [departmentLinks, groupLinks] = await Promise.all([
      this.models.KnowledgeTeamDepartmentMember.find({
        workspaceId,
        memberId: { $in: members.map((member) => member.memberId) },
        deletedAt: null,
      }).lean() as Promise<Array<{ memberId: string; departmentId: string }>>,
      this.models.KnowledgeTeamGroupMember.find({
        workspaceId,
        memberId: { $in: members.map((member) => member.memberId) },
        deletedAt: null,
      }).lean() as Promise<Array<{ memberId: string; groupId: string }>>,
    ]);
    const deps = new Map<string, string[]>();
    const groups = new Map<string, string[]>();
    for (const link of departmentLinks)
      deps.set(link.memberId, [...(deps.get(link.memberId) ?? []), link.departmentId]);
    for (const link of groupLinks)
      groups.set(link.memberId, [...(groups.get(link.memberId) ?? []), link.groupId]);
    return {
      items: members.map((member) =>
        memberDto(member, team, deps.get(member.memberId), groups.get(member.memberId)),
      ),
      pageInfo: {
        nextCursor: hasMore ? members.at(-1)!._id.toHexString() : null,
        hasMore,
      },
    };
  }

  async inviteMember(workspaceId: string, input: Record<string, unknown>, context: TenantContext) {
    const owner = await this.assertOwner(workspaceId, context);
    const accountId = String(input.accountId ?? '').trim();
    const invitedName = cleanName(input.name, context, 'name');
    if (!accountId) validation(context, 'accountId');
    const existing = await this.models.KnowledgeTeamMember.findOne({
      workspaceId,
      accountId,
      status: 'active',
      deletedAt: null,
    });
    if (existing) conflict(context, 'already_member');
    const token = randomBytes(32).toString('base64url');
    const invitationId = `invite_${randomUUID()}`;
    const expiresAt = new Date(Date.now() + 7 * 86_400_000);
    await this.models.KnowledgeTeamInvitation.updateOne(
      {
        workspaceId,
        accountId,
        status: 'pending',
        deletedAt: null,
      },
      {
        $set: {
          status: 'revoked',
          deletedAt: new Date(),
          updatedByMemberId: owner.memberId,
        },
        $inc: { version: 1 },
      },
    );
    await this.models.KnowledgeTeamInvitation.create({
      workspaceId,
      version: 1,
      deletedAt: null,
      createdByMemberId: owner.memberId,
      updatedByMemberId: owner.memberId,
      invitationId,
      accountId,
      tokenHash: invitationHash(token),
      invitedName,
      status: 'pending',
      expiresAt,
      acceptedMemberId: null,
      acceptedAt: null,
    });
    return {
      invitationId,
      accountId,
      name: invitedName,
      token,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async revokeInvitation(workspaceId: string, invitationId: string, context: TenantContext) {
    const owner = await this.assertOwner(workspaceId, context);
    const result = await this.models.KnowledgeTeamInvitation.updateOne(
      {
        workspaceId,
        invitationId,
        status: 'pending',
        deletedAt: null,
      },
      {
        $set: {
          status: 'revoked',
          deletedAt: new Date(),
          updatedByMemberId: owner.memberId,
        },
        $inc: { version: 1 },
      },
    );
    if (result.modifiedCount !== 1) conflict(context, 'invitation_not_pending');
  }

  async acceptInvitation(
    workspaceId: string,
    invitationId: string,
    token: string,
    account: DshAccountIdentity,
    context: TenantContext,
  ) {
    const invitation = (await this.models.KnowledgeTeamInvitation.findOne({
      workspaceId,
      invitationId,
      ...(token ? { tokenHash: invitationHash(token) } : {}),
      status: 'pending',
      expiresAt: { $gt: new Date() },
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamInvitationDoc> | null;
    if (!invitation || invitation.accountId !== account.accountId) {
      failure(context, 'invitation_invalid');
    }
    const session = await this.connection.startSession();
    let accepted: Plain<KnowledgeTeamMemberDoc> | null = null;
    try {
      await session.withTransaction(async () => {
        const fresh = await this.models.KnowledgeTeamInvitation.findOneAndUpdate(
          {
            workspaceId,
            invitationId,
            status: 'pending',
            accountId: account.accountId,
            deletedAt: null,
          },
          { $set: { status: 'accepted', acceptedAt: new Date() }, $inc: { version: 1 } },
          { new: true, session },
        ).lean();
        if (!fresh) conflict(context, 'invitation_already_used');
        const id = resolvedMemberId(account.accountId);
        const created = await this.models.KnowledgeTeamMember.findOneAndUpdate(
          { workspaceId, accountId: account.accountId },
          {
            $set: {
              memberId: id,
              name: account.name,
              avatarUrl: account.avatarUrl ?? null,
              status: 'active',
              deletedAt: null,
              updatedByMemberId: context.memberId,
            },
            $setOnInsert: {
              workspaceId,
              version: 1,
              createdByMemberId: context.memberId,
              joinedAt: new Date(),
            },
          },
          { upsert: true, new: true, session },
        ).lean();
        accepted = created as Plain<KnowledgeTeamMemberDoc>;
        await this.models.KnowledgeTeamInvitation.updateOne(
          { _id: invitation._id },
          { $set: { acceptedMemberId: id } },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    return accepted ? memberDto(accepted, (await this.team(workspaceId))!) : null;
  }

  async rejectInvitation(
    workspaceId: string,
    invitationId: string,
    token: string,
    accountId: string,
    context: TenantContext,
  ) {
    const result = await this.models.KnowledgeTeamInvitation.updateOne(
      {
        workspaceId,
        invitationId,
        ...(token ? { tokenHash: invitationHash(token) } : {}),
        accountId,
        status: 'pending',
        deletedAt: null,
      },
      { $set: { status: 'rejected', deletedAt: new Date() }, $inc: { version: 1 } },
    );
    if (result.modifiedCount !== 1) failure(context, 'invitation_invalid');
  }

  async transferTeamOwnership(
    workspaceId: string,
    targetMemberId: string,
    expectedVersion: number,
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    if (targetMemberId === owner.memberId) validation(context, 'targetMemberId', 'already_owner');
    const target = await this.models.KnowledgeTeamMember.findOne({
      workspaceId,
      memberId: targetMemberId,
      status: 'active',
      deletedAt: null,
    });
    if (!target) validation(context, 'targetMemberId', 'member_not_active');
    const result = await this.models.KnowledgeTeam.updateOne(
      { workspaceId, version: expectedVersion, deletedAt: null },
      {
        $set: { ownerMemberId: targetMemberId, updatedByMemberId: owner.memberId },
        $inc: { version: 1 },
      },
    );
    if (result.modifiedCount !== 1) conflict(context, 'team_version_conflict');
    return teamDto((await this.team(workspaceId))!);
  }

  async removeMember(workspaceId: string, targetMemberId: string, context: TenantContext) {
    const owner = await this.assertOwner(workspaceId, context);
    if (targetMemberId === owner.memberId) conflict(context, 'cannot_remove_team_owner');
    const ownsGroup = await this.models.KnowledgeTeamGroup.findOne({
      workspaceId,
      ownerMemberId: targetMemberId,
      deletedAt: null,
    });
    if (ownsGroup) conflict(context, 'transfer_group_ownership_required');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const result = await this.models.KnowledgeTeamMember.updateOne(
          { workspaceId, memberId: targetMemberId, status: 'active', deletedAt: null },
          {
            $set: { status: 'leave', deletedAt: new Date(), updatedByMemberId: owner.memberId },
            $inc: { version: 1 },
          },
          { session },
        );
        if (result.modifiedCount !== 1) conflict(context, 'member_not_found');
        await this.models.KnowledgeTeamDepartmentMember.deleteMany(
          { workspaceId, memberId: targetMemberId },
          { session },
        );
        await this.models.KnowledgeTeamGroupMember.deleteMany(
          { workspaceId, memberId: targetMemberId },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async setMemberDepartments(
    workspaceId: string,
    targetMemberId: string,
    departmentIds: string[],
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    const unique = [...new Set(departmentIds.filter(Boolean))];
    const member = await this.models.KnowledgeTeamMember.findOne({
      workspaceId,
      memberId: targetMemberId,
      status: 'active',
      deletedAt: null,
    });
    if (!member) validation(context, 'memberId', 'member_not_active');
    const persistedDepartmentIds = unique.filter(
      (departmentId) => departmentId !== TEAM_ROOT_DEPARTMENT_ID,
    );
    if (persistedDepartmentIds.length) {
      const count = await this.models.KnowledgeTeamDepartment.countDocuments({
        workspaceId,
        departmentId: { $in: persistedDepartmentIds },
        deletedAt: null,
      });
      if (count !== persistedDepartmentIds.length) {
        validation(context, 'departmentIds', 'department_not_found');
      }
    }
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.models.KnowledgeTeamDepartmentMember.deleteMany(
          { workspaceId, memberId: targetMemberId, deletedAt: null },
          { session },
        );
        if (unique.length) {
          await this.models.KnowledgeTeamDepartmentMember.insertMany(
            unique.map((departmentId) => ({
              workspaceId,
              version: 1,
              deletedAt: null,
              createdByMemberId: owner.memberId,
              updatedByMemberId: owner.memberId,
              departmentId,
              memberId: targetMemberId,
            })),
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
  }

  async listDepartments(workspaceId: string, query: { keyword?: string }, context: TenantContext) {
    await this.principalContext(workspaceId, context.memberId, context);
    const filter: Record<string, unknown> = { workspaceId, deletedAt: null };
    if (query.keyword?.trim()) {
      filter.normalizedName = {
        $regex: normalizedName(query.keyword).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      };
    }
    const departments = (await this.models.KnowledgeTeamDepartment.find(filter)
      .sort({ path: 1, name: 1 })
      .lean()) as Plain<KnowledgeTeamDepartmentDoc>[];
    const ids = departments.map((department) => department.departmentId);
    const [memberCounts, childCounts] = await Promise.all([
      this.models.KnowledgeTeamDepartmentMember.aggregate([
        { $match: { workspaceId, departmentId: { $in: ids }, deletedAt: null } },
        { $group: { _id: '$departmentId', count: { $sum: 1 } } },
      ]) as Promise<Array<{ _id: string; count: number }>>,
      this.models.KnowledgeTeamDepartment.aggregate([
        { $match: { workspaceId, parentDepartmentId: { $in: ids }, deletedAt: null } },
        { $group: { _id: '$parentDepartmentId', count: { $sum: 1 } } },
      ]) as Promise<Array<{ _id: string; count: number }>>,
    ]);
    const memberMap = new Map(memberCounts.map((entry) => [entry._id, entry.count]));
    const childMap = new Map(childCounts.map((entry) => [entry._id, entry.count]));
    return {
      items: departments.map((department) =>
        departmentDto(department, {
          memberCount: memberMap.get(department.departmentId) ?? 0,
          childCount: childMap.get(department.departmentId) ?? 0,
        }),
      ),
    };
  }

  async createDepartment(
    workspaceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    const name = cleanName(input.name, context);
    const parentDepartmentId = input.parentDepartmentId ? String(input.parentDepartmentId) : null;
    const parent = parentDepartmentId
      ? ((await this.models.KnowledgeTeamDepartment.findOne({
          workspaceId,
          departmentId: parentDepartmentId,
          deletedAt: null,
        }).lean()) as Plain<KnowledgeTeamDepartmentDoc> | null)
      : null;
    if (parentDepartmentId && !parent) validation(context, 'parentDepartmentId', 'not_found');
    const departmentId = `dept_${randomUUID()}`;
    let created;
    try {
      created = await this.models.KnowledgeTeamDepartment.create({
        workspaceId,
        version: 1,
        deletedAt: null,
        createdByMemberId: owner.memberId,
        updatedByMemberId: owner.memberId,
        departmentId,
        parentDepartmentId,
        path: parent ? [...parent.path, parent.departmentId] : [],
        name,
        normalizedName: normalizedName(name),
        description: cleanDescription(input.description, context),
        avatarUrl: cleanDepartmentAvatarUrl(input.avatarUrl, context),
      });
    } catch (error) {
      if (duplicateName(error)) conflict(context, 'department_name_duplicate');
      throw error;
    }
    return departmentDto(created.toObject() as Plain<KnowledgeTeamDepartmentDoc>, {
      memberCount: 0,
      childCount: 0,
    });
  }

  async updateDepartment(
    workspaceId: string,
    departmentId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    if (departmentId === TEAM_ROOT_DEPARTMENT_ID) {
      validation(context, 'departmentId', 'team_root_immutable');
    }
    const name = cleanName(input.name, context);
    const expectedVersion = Number(input.version);
    let result;
    try {
      result = (await this.models.KnowledgeTeamDepartment.findOneAndUpdate(
        {
          workspaceId,
          departmentId,
          version: expectedVersion,
          deletedAt: null,
        },
        {
          $set: {
            name,
            normalizedName: normalizedName(name),
            description: cleanDescription(input.description, context),
            avatarUrl: cleanDepartmentAvatarUrl(input.avatarUrl, context),
            updatedByMemberId: owner.memberId,
          },
          $inc: { version: 1 },
        },
        { new: true },
      ).lean()) as Plain<KnowledgeTeamDepartmentDoc> | null;
    } catch (error) {
      if (duplicateName(error)) conflict(context, 'department_name_duplicate');
      throw error;
    }
    if (!result) conflict(context, 'department_version_conflict');
    return departmentDto(result, { memberCount: 0, childCount: 0 });
  }

  async moveDepartment(
    workspaceId: string,
    departmentId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    if (departmentId === TEAM_ROOT_DEPARTMENT_ID) {
      validation(context, 'departmentId', 'team_root_immutable');
    }
    const expectedVersion = Number(input.version);
    const department = (await this.models.KnowledgeTeamDepartment.findOne({
      workspaceId,
      departmentId,
      version: expectedVersion,
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamDepartmentDoc> | null;
    if (!department) conflict(context, 'department_version_conflict');
    const targetId = input.parentDepartmentId ? String(input.parentDepartmentId) : null;
    if (targetId === departmentId) conflict(context, 'department_cycle');
    const target = targetId
      ? ((await this.models.KnowledgeTeamDepartment.findOne({
          workspaceId,
          departmentId: targetId,
          deletedAt: null,
        }).lean()) as Plain<KnowledgeTeamDepartmentDoc> | null)
      : null;
    if (targetId && !target) validation(context, 'parentDepartmentId', 'not_found');
    if (target?.path.includes(departmentId)) conflict(context, 'department_cycle');
    const oldPath = [...department.path, department.departmentId];
    const newPath = target ? [...target.path, target.departmentId] : [];
    const descendants = (await this.models.KnowledgeTeamDepartment.find({
      workspaceId,
      path: departmentId,
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamDepartmentDoc>[];
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const moved = await this.models.KnowledgeTeamDepartment.updateOne(
          { workspaceId, departmentId, version: expectedVersion, deletedAt: null },
          {
            $set: {
              parentDepartmentId: targetId,
              path: newPath,
              updatedByMemberId: owner.memberId,
            },
            $inc: { version: 1 },
          },
          { session },
        );
        if (moved.modifiedCount !== 1) {
          conflict(context, 'department_version_conflict');
        }
        for (const descendant of descendants) {
          const suffix = descendant.path.slice(oldPath.length);
          await this.models.KnowledgeTeamDepartment.updateOne(
            { _id: descendant._id, workspaceId },
            {
              $set: {
                path: [...newPath, departmentId, ...suffix],
                updatedByMemberId: owner.memberId,
              },
              $inc: { version: 1 },
            },
            { session },
          );
        }
      });
    } catch (error) {
      if (duplicateName(error)) conflict(context, 'department_name_duplicate');
      throw error;
    } finally {
      await session.endSession();
    }
    return [departmentId, ...descendants.map((descendant) => descendant.departmentId)];
  }

  async deleteDepartment(
    workspaceId: string,
    departmentId: string,
    expectedVersion: number,
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    if (departmentId === TEAM_ROOT_DEPARTMENT_ID) {
      validation(context, 'departmentId', 'team_root_immutable');
    }
    const [child, member] = await Promise.all([
      this.models.KnowledgeTeamDepartment.countDocuments({
        workspaceId,
        parentDepartmentId: departmentId,
        deletedAt: null,
      }),
      this.models.KnowledgeTeamDepartmentMember.countDocuments({
        workspaceId,
        departmentId,
        deletedAt: null,
      }),
    ]);
    if (child > 0 || member > 0) conflict(context, 'department_not_empty');
    const result = await this.models.KnowledgeTeamDepartment.updateOne(
      {
        workspaceId,
        departmentId,
        version: expectedVersion,
        deletedAt: null,
      },
      {
        $set: { deletedAt: new Date(), updatedByMemberId: owner.memberId },
        $inc: { version: 1 },
      },
    );
    if (result.modifiedCount !== 1) conflict(context, 'department_version_conflict');
  }

  async setDepartmentMembers(
    workspaceId: string,
    departmentId: string,
    memberIds: string[],
    context: TenantContext,
  ) {
    const owner = await this.assertOwner(workspaceId, context);
    if (departmentId !== TEAM_ROOT_DEPARTMENT_ID) {
      const department = await this.models.KnowledgeTeamDepartment.findOne({
        workspaceId,
        departmentId,
        deletedAt: null,
      });
      if (!department) validation(context, 'departmentId', 'not_found');
    }
    const unique = [...new Set(memberIds)];
    const count = await this.models.KnowledgeTeamMember.countDocuments({
      workspaceId,
      memberId: { $in: unique },
      status: 'active',
      deletedAt: null,
    });
    if (count !== unique.length) validation(context, 'memberIds', 'member_not_active');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.models.KnowledgeTeamDepartmentMember.deleteMany(
          { workspaceId, departmentId },
          { session },
        );
        if (unique.length) {
          await this.models.KnowledgeTeamDepartmentMember.insertMany(
            unique.map((id) => ({
              workspaceId,
              version: 1,
              deletedAt: null,
              createdByMemberId: owner.memberId,
              updatedByMemberId: owner.memberId,
              departmentId,
              memberId: id,
            })),
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
  }

  async listGroups(workspaceId: string, context: TenantContext) {
    await this.principalContext(workspaceId, context.memberId, context);
    const groups = (await this.models.KnowledgeTeamGroup.find({
      workspaceId,
      deletedAt: null,
    })
      .sort({ name: 1 })
      .lean()) as Plain<KnowledgeTeamGroupDoc>[];
    const links = (await this.models.KnowledgeTeamGroupMember.find({
      workspaceId,
      groupId: { $in: groups.map((group) => group.groupId) },
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamGroupMemberDoc>[];
    const members = (await this.models.KnowledgeTeamMember.find({
      workspaceId,
      memberId: { $in: links.map((link) => link.memberId) },
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamMemberDoc>[];
    const memberMap = new Map(members.map((member) => [member.memberId, member]));
    return {
      items: groups.map((group) =>
        groupDto(
          group,
          links
            .filter((link) => link.groupId === group.groupId)
            .map((link) => {
              const member = memberMap.get(link.memberId);
              return {
                memberId: link.memberId,
                name: member?.name ?? 'Unknown',
                avatarUrl: member?.avatarUrl ?? null,
                role: link.role,
              };
            }),
        ),
      ),
    };
  }

  async createGroup(workspaceId: string, input: Record<string, unknown>, context: TenantContext) {
    const owner = await this.assertOwner(workspaceId, context);
    const name = cleanName(input.name, context);
    const groupId = `group_${randomUUID()}`;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.models.KnowledgeTeamGroup.create(
          [
            {
              workspaceId,
              version: 1,
              deletedAt: null,
              createdByMemberId: owner.memberId,
              updatedByMemberId: owner.memberId,
              groupId,
              name,
              normalizedName: normalizedName(name),
              ownerMemberId: owner.memberId,
              avatarUrl: input.avatarUrl ? String(input.avatarUrl) : null,
            },
          ],
          { session, ordered: true },
        );
        await this.models.KnowledgeTeamGroupMember.create(
          [
            {
              workspaceId,
              version: 1,
              deletedAt: null,
              createdByMemberId: owner.memberId,
              updatedByMemberId: owner.memberId,
              groupId,
              memberId: owner.memberId,
              role: 'owner',
            },
          ],
          { session, ordered: true },
        );
      });
    } catch (error) {
      if (duplicateName(error)) conflict(context, 'group_name_duplicate');
      throw error;
    } finally {
      await session.endSession();
    }
    return (await this.listGroups(workspaceId, context)).items.find(
      (group) => group.groupId === groupId,
    )!;
  }

  private async groupRole(
    workspaceId: string,
    groupId: string,
    memberIdValue: string,
  ): Promise<'owner' | 'admin' | 'member' | null> {
    const link = (await this.models.KnowledgeTeamGroupMember.findOne({
      workspaceId,
      groupId,
      memberId: memberIdValue,
      deletedAt: null,
    }).lean()) as Plain<KnowledgeTeamGroupMemberDoc> | null;
    return link?.role ?? null;
  }

  private async assertGroupManage(workspaceId: string, groupId: string, context: TenantContext) {
    const principal = await this.principalContext(workspaceId, context.memberId, context);
    if (principal.isTeamOwner) return principal;
    const role = await this.groupRole(workspaceId, groupId, principal.memberId);
    if (role !== 'owner' && role !== 'admin') failure(context, 'group_admin_required');
    return principal;
  }

  private async assertGroupOwner(workspaceId: string, groupId: string, context: TenantContext) {
    const principal = await this.principalContext(workspaceId, context.memberId, context);
    if (principal.isTeamOwner) return principal;
    const role = await this.groupRole(workspaceId, groupId, principal.memberId);
    if (role !== 'owner') failure(context, 'group_owner_required');
    return principal;
  }

  async updateGroup(
    workspaceId: string,
    groupId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const actor = await this.assertGroupManage(workspaceId, groupId, context);
    const expectedVersion = Number(input.version);
    const name = input.name === undefined ? undefined : cleanName(input.name, context);
    const result = await this.models.KnowledgeTeamGroup.findOneAndUpdate(
      { workspaceId, groupId, version: expectedVersion, deletedAt: null },
      {
        $set: {
          ...(name ? { name, normalizedName: normalizedName(name) } : {}),
          ...(input.avatarUrl !== undefined
            ? { avatarUrl: input.avatarUrl ? String(input.avatarUrl) : null }
            : {}),
          updatedByMemberId: actor.memberId,
        },
        $inc: { version: 1 },
      },
      { new: true },
    ).lean();
    if (!result) conflict(context, 'group_version_conflict');
    return (await this.listGroups(workspaceId, context)).items.find(
      (group) => group.groupId === groupId,
    )!;
  }

  async setGroupMembers(
    workspaceId: string,
    groupId: string,
    members: Array<{ memberId: string; role: 'owner' | 'admin' | 'member' }>,
    expectedVersion: number,
    context: TenantContext,
  ) {
    const actor = await this.assertGroupManage(workspaceId, groupId, context);
    const unique = new Map(members.map((member) => [member.memberId, member.role]));
    if ([...unique.values()].filter((role) => role === 'owner').length !== 1) {
      validation(context, 'members', 'exactly_one_owner');
    }
    const count = await this.models.KnowledgeTeamMember.countDocuments({
      workspaceId,
      memberId: { $in: [...unique.keys()] },
      status: 'active',
      deletedAt: null,
    });
    if (count !== unique.size) validation(context, 'members', 'member_not_active');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await this.models.KnowledgeTeamGroup.findOne({
          workspaceId,
          groupId,
          version: expectedVersion,
          deletedAt: null,
        }).session(session);
        if (!current) conflict(context, 'group_version_conflict');
        const ownerEntry = [...unique.entries()].find(([, role]) => role === 'owner')!;
        if (ownerEntry[0] !== current.ownerMemberId) {
          failure(context, 'group_owner_required');
        }
        const actorRole = actor.isTeamOwner
          ? 'owner'
          : await this.groupRole(workspaceId, groupId, actor.memberId);
        if (actorRole === 'admin') {
          const protectedLinks = (await this.models.KnowledgeTeamGroupMember.find({
            workspaceId,
            groupId,
            role: { $in: ['owner', 'admin'] },
            deletedAt: null,
          })
            .select({ memberId: 1, role: 1 })
            .session(session)
            .lean()) as Array<{ memberId: string; role: 'owner' | 'admin' | 'member' }>;
          if (protectedLinks.some((link) => unique.get(link.memberId) !== link.role)) {
            failure(context, 'group_owner_required');
          }
        }
        await this.models.KnowledgeTeamGroup.updateOne(
          { _id: current._id, workspaceId, version: expectedVersion },
          {
            $set: {
              ownerMemberId: current.ownerMemberId,
              updatedByMemberId: actor.memberId,
            },
            $inc: { version: 1 },
          },
          { session },
        );
        await this.models.KnowledgeTeamGroupMember.deleteMany(
          { workspaceId, groupId },
          { session },
        );
        await this.models.KnowledgeTeamGroupMember.insertMany(
          [...unique].map(([id, role]) => ({
            workspaceId,
            version: 1,
            deletedAt: null,
            createdByMemberId: actor.memberId,
            updatedByMemberId: actor.memberId,
            groupId,
            memberId: id,
            role,
          })),
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async transferGroupOwnership(
    workspaceId: string,
    groupId: string,
    targetMemberId: string,
    expectedVersion: number,
    context: TenantContext,
  ) {
    const group = await this.models.KnowledgeTeamGroup.findOne({
      workspaceId,
      groupId,
      version: expectedVersion,
      deletedAt: null,
    });
    if (!group) conflict(context, 'group_version_conflict');
    const principal = await this.principalContext(workspaceId, context.memberId, context);
    const currentRole = await this.groupRole(workspaceId, groupId, principal.memberId);
    if (!principal.isTeamOwner && currentRole !== 'owner') {
      failure(context, 'group_owner_required');
    }
    const targetRole = await this.groupRole(workspaceId, groupId, targetMemberId);
    if (!targetRole) validation(context, 'targetMemberId', 'group_member_required');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.models.KnowledgeTeamGroup.updateOne(
          { workspaceId, groupId, version: expectedVersion, deletedAt: null },
          {
            $set: { ownerMemberId: targetMemberId, updatedByMemberId: principal.memberId },
            $inc: { version: 1 },
          },
          { session },
        );
        await this.models.KnowledgeTeamGroupMember.updateOne(
          { workspaceId, groupId, memberId: group.ownerMemberId },
          { $set: { role: 'admin' } },
          { session },
        );
        await this.models.KnowledgeTeamGroupMember.updateOne(
          { workspaceId, groupId, memberId: targetMemberId },
          { $set: { role: 'owner' } },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async deleteGroup(workspaceId: string, groupId: string, context: TenantContext) {
    const actor = await this.assertGroupOwner(workspaceId, groupId, context);
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const result = await this.models.KnowledgeTeamGroup.updateOne(
          { workspaceId, groupId, deletedAt: null },
          {
            $set: { deletedAt: new Date(), updatedByMemberId: actor.memberId },
            $inc: { version: 1 },
          },
          { session },
        );
        if (result.modifiedCount !== 1) conflict(context, 'group_not_found');
        await this.models.KnowledgeTeamGroupMember.deleteMany(
          { workspaceId, groupId },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async searchPrincipals(
    workspaceId: string,
    type: 'member' | 'department' | 'group',
    keyword: string,
    context: TenantContext,
  ) {
    await this.principalContext(workspaceId, context.memberId, context);
    const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    if (type === 'member') {
      const rows = (await this.models.KnowledgeTeamMember.find({
        workspaceId,
        status: 'active',
        deletedAt: null,
        $or: [{ name: pattern }, { accountId: pattern }],
      })
        .limit(100)
        .lean()) as Plain<KnowledgeTeamMemberDoc>[];
      return {
        items: rows.map((row) => ({
          subjectType: 'member',
          subjectId: row.memberId,
          name: row.name,
          avatarUrl: row.avatarUrl,
        })),
      };
    }
    if (type === 'department') {
      const rows = (await this.models.KnowledgeTeamDepartment.find({
        workspaceId,
        deletedAt: null,
        normalizedName: { $regex: pattern },
      })
        .limit(100)
        .lean()) as Plain<KnowledgeTeamDepartmentDoc>[];
      return {
        items: rows.map((row) => ({
          subjectType: 'department',
          subjectId: row.departmentId,
          name: row.name,
          avatarUrl: row.avatarUrl,
        })),
      };
    }
    const rows = (await this.models.KnowledgeTeamGroup.find({
      workspaceId,
      deletedAt: null,
      normalizedName: { $regex: pattern },
    })
      .limit(100)
      .lean()) as Plain<KnowledgeTeamGroupDoc>[];
    return {
      items: rows.map((row) => ({
        subjectType: 'group',
        subjectId: row.groupId,
        name: row.name,
        avatarUrl: row.avatarUrl,
      })),
    };
  }

  async validateCollaboratorSubject(
    workspaceId: string,
    subjectType: 'member' | 'department' | 'group',
    subjectId: string,
    context: TenantContext,
  ) {
    if (subjectType === 'member') {
      const member = await this.models.KnowledgeTeamMember.findOne({
        workspaceId,
        memberId: subjectId,
        status: 'active',
        deletedAt: null,
      });
      if (!member) validation(context, 'subjectId', 'member_not_active');
      return { name: member.name, avatarUrl: member.avatarUrl };
    }
    if (subjectType === 'department') {
      const subject = await this.models.KnowledgeTeamDepartment.findOne({
        workspaceId,
        departmentId: subjectId,
        deletedAt: null,
      });
      if (!subject) validation(context, 'subjectId', 'department_not_found');
      return { name: subject.name, avatarUrl: subject.avatarUrl };
    }
    const subject = await this.models.KnowledgeTeamGroup.findOne({
      workspaceId,
      groupId: subjectId,
      deletedAt: null,
    });
    if (!subject) validation(context, 'subjectId', 'group_not_found');
    return { name: subject.name, avatarUrl: subject.avatarUrl };
  }

  async isActiveMember(workspaceId: string, resolvedMemberId: string): Promise<boolean> {
    return (
      (await this.models.KnowledgeTeamMember.countDocuments({
        workspaceId,
        memberId: resolvedMemberId,
        status: 'active',
        deletedAt: null,
      })) === 1
    );
  }

  async validatePrincipal(
    workspaceId: string,
    principalType: 'member' | 'group' | 'org',
    principalId: string,
  ): Promise<boolean> {
    if (principalType === 'member') return this.isActiveMember(workspaceId, principalId);
    if (principalType === 'group') {
      return Boolean(
        await this.models.KnowledgeTeamGroup.exists({
          workspaceId,
          groupId: principalId,
          deletedAt: null,
        }),
      );
    }
    return Boolean(
      await this.models.KnowledgeTeamDepartment.exists({
        workspaceId,
        departmentId: principalId,
        deletedAt: null,
      }),
    );
  }

  async resolvePrincipal(
    workspaceId: string,
    principalType: 'member' | 'group' | 'org',
    principalId: string,
  ): Promise<{ name: string; avatarUrl: string | null } | null> {
    if (principalType === 'member') {
      const member = await this.models.KnowledgeTeamMember.findOne({
        workspaceId,
        memberId: principalId,
        deletedAt: null,
      }).lean();
      return member ? { name: member.name, avatarUrl: member.avatarUrl } : null;
    }
    if (principalType === 'group') {
      const group = await this.models.KnowledgeTeamGroup.findOne({
        workspaceId,
        groupId: principalId,
        deletedAt: null,
      }).lean();
      return group ? { name: group.name, avatarUrl: group.avatarUrl } : null;
    }
    const department = await this.models.KnowledgeTeamDepartment.findOne({
      workspaceId,
      departmentId: principalId,
      deletedAt: null,
    }).lean();
    return department ? { name: department.name, avatarUrl: department.avatarUrl } : null;
  }

  async memberRegistrations(workspaceId: string, resolvedMemberId: string) {
    const [departments, groups] = await Promise.all([
      this.models.KnowledgeTeamDepartmentMember.find({
        workspaceId,
        memberId: resolvedMemberId,
        deletedAt: null,
      }).lean(),
      this.models.KnowledgeTeamGroupMember.find({
        workspaceId,
        memberId: resolvedMemberId,
        deletedAt: null,
      }).lean(),
    ]);
    return {
      departmentIds: departments.map((entry) => String(entry.departmentId)),
      groupIds: groups.map((entry) => String(entry.groupId)),
    };
  }

  async collaborators(
    workspaceId: string,
    subjects: Array<{
      principalType: 'member' | 'group' | 'org';
      principalId: string;
      permission: string;
    }>,
  ) {
    const memberIds = subjects
      .filter((entry) => entry.principalType === 'member')
      .map((entry) => entry.principalId);
    const departmentIds = subjects
      .filter((entry) => entry.principalType === 'org')
      .map((entry) => entry.principalId);
    const groupIds = subjects
      .filter((entry) => entry.principalType === 'group')
      .map((entry) => entry.principalId);
    const [members, departments, groups] = await Promise.all([
      this.models.KnowledgeTeamMember.find({
        workspaceId,
        memberId: { $in: memberIds },
      }).lean() as Promise<Plain<KnowledgeTeamMemberDoc>[]>,
      this.models.KnowledgeTeamDepartment.find({
        workspaceId,
        departmentId: { $in: departmentIds },
      }).lean() as Promise<Plain<KnowledgeTeamDepartmentDoc>[]>,
      this.models.KnowledgeTeamGroup.find({
        workspaceId,
        groupId: { $in: groupIds },
      }).lean() as Promise<Plain<KnowledgeTeamGroupDoc>[]>,
    ]);
    const byId = new Map<string, { name: string; avatarUrl: string | null }>();
    for (const member of members)
      byId.set(member.memberId, { name: member.name, avatarUrl: member.avatarUrl });
    for (const department of departments)
      byId.set(department.departmentId, { name: department.name, avatarUrl: department.avatarUrl });
    for (const group of groups)
      byId.set(group.groupId, { name: group.name, avatarUrl: group.avatarUrl });
    return subjects.map((entry) => {
      const info = byId.get(entry.principalId);
      return {
        subjectType: entry.principalType === 'org' ? 'department' : entry.principalType,
        subjectId: entry.principalId,
        name: info?.name ?? 'Unknown',
        avatarUrl: info?.avatarUrl ?? null,
        permission: entry.permission,
      };
    });
  }
}
