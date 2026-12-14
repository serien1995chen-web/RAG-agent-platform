import { createHash, randomUUID } from 'node:crypto';
import { createKnowledgeError } from '@kb/contracts';
import { Types, type ClientSession, type Connection, type Model } from 'mongoose';
import { registerKnowledgeModels } from '../../../shared/persistence/schemas/knowledge-index';
import type {
  KnowledgeDirectoryDoc,
  KnowledgeSourceDoc,
  KnowledgeSpaceDoc,
} from '../../../shared/persistence/schemas/knowledge-catalog.schemas';
import type { KnowledgeAuditEventDoc } from '../../../shared/persistence/schemas/knowledge-operations.schemas';
import type { KnowledgeResourcePermissionDoc } from '../../../shared/persistence/schemas/knowledge-access.schemas';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import { createKnowledgeOutboxEvent } from '../../../shared/persistence/knowledge/outbox';
import {
  objectIdOf,
  requireWorkspaceId,
  tenantError,
} from '../../../shared/persistence/knowledge/tenant';
import {
  effectivePermissionDecision,
  permissionAllows,
  transitionSourcePermission,
  type AclResourceType,
  type PermissionLevel,
  type SourcePermissionAction,
  type SourcePermissionState,
} from '../domain/permission';

type Plain<T> = T & { _id: Types.ObjectId };

interface ResourceAccess {
  resourceType: AclResourceType;
  resourceId: Types.ObjectId;
  workspaceId: string;
  knowledgeSpaceId: Types.ObjectId;
  ownershipMemberId: string;
  version: number;
  permissionRevision: number;
  snapshotVersion: number;
  permissionState: SourcePermissionState;
  parentDirectoryId: Types.ObjectId | null;
  parentSpaceId: Types.ObjectId | null;
  sourcePermissionEnabled: boolean;
  permissionSource?: {
    kind: 'member' | 'department' | 'group' | 'workspace';
    principalId: string;
  };
}

interface AclEntry {
  principalType: 'member' | 'group' | 'org' | 'workspace';
  principalId: string;
  permission: PermissionLevel;
}

function collaboratorSubject(value: string): {
  subjectType: 'member' | 'department' | 'group';
  subjectId: string;
} {
  const separator = value.indexOf(':');
  if (separator < 0) return { subjectType: 'member', subjectId: value };
  const subjectType = value.slice(0, separator);
  if (!['member', 'department', 'group'].includes(subjectType)) {
    return { subjectType: 'member', subjectId: value };
  }
  return {
    subjectType: subjectType as 'member' | 'department' | 'group',
    subjectId: value.slice(separator + 1),
  };
}

type PrincipalMembershipContext = TenantContext & {
  groupIds?: readonly string[];
  departmentIds?: readonly string[];
  orgIds?: readonly string[];
};

export interface KnowledgePrincipalDirectoryPort {
  isActiveMember(workspaceId: string, memberId: string): Promise<boolean>;
  validatePrincipal?(
    workspaceId: string,
    principalType: 'member' | 'group' | 'org',
    principalId: string,
  ): Promise<boolean>;
  resolvePrincipal?(
    workspaceId: string,
    principalType: 'member' | 'group' | 'org',
    principalId: string,
  ): Promise<{ name: string; avatarUrl: string | null } | null>;
}

export class StaticKnowledgePrincipalDirectory implements KnowledgePrincipalDirectoryPort {
  private readonly members: ReadonlySet<string>;

  constructor(entries: readonly { workspaceId: string; memberId: string }[]) {
    this.members = new Set(entries.map((entry) => `${entry.workspaceId}:${entry.memberId}`));
  }

  async isActiveMember(workspaceId: string, memberId: string): Promise<boolean> {
    return this.members.has(`${workspaceId}:${memberId}`);
  }

  async validatePrincipal(
    workspaceId: string,
    principalType: 'member' | 'group' | 'org',
    principalId: string,
  ): Promise<boolean> {
    return principalType === 'member' && this.isActiveMember(workspaceId, principalId);
  }

  async resolvePrincipal(
    _workspaceId: string,
    principalType: 'member' | 'group' | 'org',
    principalId: string,
  ) {
    return principalType === 'member' ? { name: principalId, avatarUrl: null } : null;
  }
}

function membershipIds(
  context: TenantContext,
  key: 'groupIds' | 'departmentIds' | 'orgIds',
): ReadonlySet<string> {
  const values = (context as PrincipalMembershipContext)[key];
  return new Set((values ?? []).map(String));
}

function permissionDto(document: Plain<KnowledgeResourcePermissionDoc>) {
  return {
    principalType: document.principalType,
    principalId: document.principalId,
    permission: document.permission,
  };
}

function auditEventId(): string {
  return randomUUID();
}

function duplicateKeyConflict(error: unknown, context: TenantContext): unknown {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  ) {
    return createKnowledgeError({
      code: 'KNOWLEDGE_CONFLICT',
      requestId: context.requestId,
      traceId: context.traceId,
      details: { reason: 'duplicate_collaborator' },
    });
  }
  return error;
}

export class KnowledgeAccessRepository {
  private readonly spaces: Model<KnowledgeSpaceDoc>;
  private readonly directories: Model<KnowledgeDirectoryDoc>;
  private readonly sources: Model<KnowledgeSourceDoc>;
  private readonly permissions: Model<KnowledgeResourcePermissionDoc>;
  private readonly audits: Model<KnowledgeAuditEventDoc>;

  constructor(
    private readonly connection: Connection,
    private readonly principalDirectory?: KnowledgePrincipalDirectoryPort,
  ) {
    const models = registerKnowledgeModels(connection);
    this.spaces = models.KnowledgeSpace as Model<KnowledgeSpaceDoc>;
    this.directories = models.KnowledgeDirectory as Model<KnowledgeDirectoryDoc>;
    this.sources = models.KnowledgeSource as Model<KnowledgeSourceDoc>;
    this.permissions = models.KnowledgeResourcePermission as Model<KnowledgeResourcePermissionDoc>;
    this.audits = models.KnowledgeAuditEvent as Model<KnowledgeAuditEventDoc>;
  }

  private async resolveResource(
    resourceType: AclResourceType,
    resourceId: string,
    context: TenantContext,
  ): Promise<ResourceAccess> {
    requireWorkspaceId(context);
    const id = objectIdOf(resourceId, context, 'resourceId');
    if (resourceType === 'space') {
      const doc = await this.spaces.findOne({
        workspaceId: context.workspaceId,
        _id: id,
        deletedAt: null,
      });
      if (!doc) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
      return {
        resourceType,
        resourceId: id,
        workspaceId: doc.workspaceId,
        knowledgeSpaceId: doc._id,
        ownershipMemberId: doc.ownershipMemberId,
        version: doc.version,
        permissionRevision: doc.permissionRevision,
        snapshotVersion: doc.aclSnapshotVersion ?? 1,
        permissionState:
          doc.permissionState ?? (doc.accessMode === 'restricted' ? 'independent' : 'inherited'),
        parentDirectoryId: null,
        parentSpaceId: doc.parentSpaceId,
        sourcePermissionEnabled: doc.sourcePermissionEnabled,
      };
    }
    if (resourceType === 'directory') {
      const doc = await this.directories.findOne({
        workspaceId: context.workspaceId,
        _id: id,
        deletedAt: null,
      });
      if (!doc) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
      const knowledgeSpaceId = doc.knowledgeSpaceId;
      if (!knowledgeSpaceId) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
      return {
        resourceType,
        resourceId: id,
        workspaceId: doc.workspaceId,
        knowledgeSpaceId,
        ownershipMemberId: doc.ownershipMemberId,
        version: doc.version,
        permissionRevision: doc.permissionRevision,
        snapshotVersion: doc.aclSnapshotVersion ?? 1,
        permissionState: doc.aclMode === 'override' ? 'independent' : 'inherited',
        parentDirectoryId: doc.parentDirectoryId,
        parentSpaceId: null,
        sourcePermissionEnabled: true,
      };
    }
    const doc = await this.sources.findOne({
      workspaceId: context.workspaceId,
      _id: id,
      deletedAt: null,
    });
    if (!doc) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
    if (!doc.knowledgeSpaceId) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
    const space = await this.spaces.findOne({
      workspaceId: context.workspaceId,
      _id: doc.knowledgeSpaceId,
      deletedAt: null,
      status: 'active',
    });
    if (!space) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
    return {
      resourceType,
      resourceId: id,
      workspaceId: doc.workspaceId,
      knowledgeSpaceId: doc.knowledgeSpaceId,
      ownershipMemberId: doc.ownershipMemberId,
      version: doc.version,
      permissionRevision: doc.permissionRevision,
      snapshotVersion: doc.aclSnapshotVersion ?? 1,
      permissionState: space.sourcePermissionEnabled ? doc.permissionState : 'disabled',
      parentDirectoryId: doc.directoryId,
      parentSpaceId: null,
      sourcePermissionEnabled: space.sourcePermissionEnabled,
    };
  }

  private async assertEligibleMember(memberId: string, context: TenantContext): Promise<void> {
    if (!this.principalDirectory) return;
    const eligible = await this.principalDirectory.isActiveMember(context.workspaceId, memberId);
    if (!eligible) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'memberId',
        reason: 'member_not_eligible',
      });
    }
  }

  private async localEntries(
    resourceType: AclResourceType,
    resourceId: Types.ObjectId,
    context: TenantContext,
  ): Promise<AclEntry[]> {
    const entries = await this.permissions
      .find({
        workspaceId: context.workspaceId,
        resourceType,
        resourceId,
        deletedAt: null,
      })
      .sort({ principalType: 1, principalId: 1 })
      .lean();
    return entries.map((entry) =>
      permissionDto(entry as unknown as Plain<KnowledgeResourcePermissionDoc>),
    );
  }

  private async parentEntries(
    resource: ResourceAccess,
    context: TenantContext,
  ): Promise<AclEntry[]> {
    if (resource.resourceType === 'space') return [];
    if (resource.resourceType === 'directory' && resource.parentDirectoryId) {
      const parent = await this.directories.findOne({
        workspaceId: context.workspaceId,
        _id: resource.parentDirectoryId,
        deletedAt: null,
      });
      if (parent?.aclMode === 'override') {
        return this.localEntries('directory', parent._id, context);
      }
    }
    if (resource.resourceType === 'source' && resource.parentDirectoryId) {
      const directory = await this.directories.findOne({
        workspaceId: context.workspaceId,
        _id: resource.parentDirectoryId,
        deletedAt: null,
      });
      if (directory?.aclMode === 'override') {
        return this.localEntries('directory', directory._id, context);
      }
    }
    return this.localEntries('space', resource.knowledgeSpaceId, context);
  }

  private async effectiveEntries(
    resource: ResourceAccess,
    context: TenantContext,
  ): Promise<AclEntry[]> {
    if (resource.resourceType === 'space') {
      return this.localEntries('space', resource.resourceId, context);
    }
    if (resource.permissionState === 'disabled') {
      return this.parentEntries(resource, context);
    }
    if (resource.permissionState === 'independent') {
      return this.localEntries(resource.resourceType, resource.resourceId, context);
    }
    return [...(await this.parentEntries(resource, context))];
  }

  async getAcl(resourceType: AclResourceType, resourceId: string, context: TenantContext) {
    const resource = await this.assertPermission(resourceType, resourceId, 'read', context);
    if (resource.resourceType === 'source' && !resource.sourcePermissionEnabled) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'permissionState', reason: 'source_permission_disabled' },
      });
    }
    const entries =
      resource.permissionState === 'independent'
        ? await this.localEntries(resourceType, resource.resourceId, context)
        : await this.effectiveEntries(resource, context);
    return {
      resourceType,
      resourceId,
      inheritMode: resource.permissionState === 'independent' ? 'override' : 'inherit',
      permissionState: resource.permissionState,
      permissionRevision: resource.permissionRevision,
      snapshotVersion: resource.snapshotVersion,
      entries,
    };
  }

  async exportAclSnapshot(
    resourceType: AclResourceType,
    resourceId: string,
    context: TenantContext,
  ) {
    const resource = await this.resolveResource(resourceType, resourceId, context);
    if (resource.resourceType === 'source' && !resource.sourcePermissionEnabled) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'permissionState', reason: 'source_permission_disabled' },
      });
    }
    const entries =
      resource.permissionState === 'independent'
        ? await this.localEntries(resourceType, resource.resourceId, context)
        : await this.effectiveEntries(resource, context);
    return {
      permissionState: resource.permissionState,
      permissionRevision: resource.permissionRevision,
      entries,
    };
  }

  async assertPermission(
    resourceType: AclResourceType,
    resourceId: string,
    required: PermissionLevel,
    context: TenantContext,
  ): Promise<ResourceAccess & { effectivePermission: PermissionLevel }> {
    const resource = await this.resolveResource(resourceType, resourceId, context);
    if (
      context.apiKeySpaceIds?.length &&
      !context.apiKeySpaceIds.includes(String(resource.knowledgeSpaceId))
    ) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_FORBIDDEN',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { reason: 'api_key_space_scope' },
      });
    }
    if (context.apiKeyId) {
      const scopeAllows =
        required === 'read'
          ? [
              'knowledge:read',
              'knowledge:search',
              'knowledge:write',
              'knowledge:manage',
              'knowledge:admin',
            ].some((scope) => context.scopes.includes(scope))
          : required === 'write'
            ? ['knowledge:write', 'knowledge:manage', 'knowledge:admin'].some((scope) =>
                context.scopes.includes(scope),
              )
            : required === 'manage'
              ? ['knowledge:manage', 'knowledge:admin'].some((scope) =>
                  context.scopes.includes(scope),
                )
              : false;
      if (!scopeAllows) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_FORBIDDEN',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { reason: 'api_key_scope', permission: required },
        });
      }
      if (resource.resourceType === 'space') {
        return { ...resource, effectivePermission: required };
      }
    }
    if (!context.apiKeyId && resource.ownershipMemberId === context.memberId) {
      return { ...resource, effectivePermission: 'owner' };
    }
    if (!context.apiKeyId && context.isWorkspaceOwner) {
      return { ...resource, effectivePermission: 'owner' };
    }
    if (context.isTeamOwner && !context.apiKeyId) {
      return { ...resource, effectivePermission: 'manage' };
    }
    const groupIds = membershipIds(context, 'groupIds');
    const orgIds = new Set([
      ...membershipIds(context, 'departmentIds'),
      ...membershipIds(context, 'orgIds'),
    ]);
    const entries = await this.effectiveEntries(resource, context);
    const decision = effectivePermissionDecision({
      entries,
      memberId: context.memberId,
      workspaceId: context.workspaceId,
      groupIds,
      departmentIds: orgIds,
    });
    if (!permissionAllows(decision?.permission ?? null, required)) {
      throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
    }
    return {
      ...resource,
      effectivePermission: decision!.permission,
      permissionSource: decision!.source,
    };
  }

  async batchAuthorizeSources(sourceIds: readonly string[], context: TenantContext) {
    const workspaceId = requireWorkspaceId(context);
    const uniqueIds = [...new Set(sourceIds)];
    if (uniqueIds.length === 0) return [];
    const objectIds = uniqueIds.map((sourceId) => objectIdOf(sourceId, context, 'sourceIds'));
    const sourceDocuments = (await this.sources
      .find({
        workspaceId,
        _id: { $in: objectIds },
        deletedAt: null,
      })
      .lean()) as unknown as Array<Plain<KnowledgeSourceDoc>>;
    const sourceById = new Map(sourceDocuments.map((source) => [String(source._id), source]));
    const authorized = await Promise.all(
      uniqueIds.map(async (sourceId) => {
        const source = sourceById.get(sourceId);
        if (!source || !source.searchEnabled) return undefined;
        try {
          const resource = await this.assertPermission('source', sourceId, 'read', context);
          return {
            sourceId,
            knowledgeSpaceId: String(source.knowledgeSpaceId),
            permissionRevision: resource.permissionRevision,
            permissionState: resource.permissionState,
            sourceVersion: source.sourceVersion,
            sourceVersionUpdatedAt: source.updatedAt,
            searchEnabled: true,
            allowed: true as const,
          };
        } catch (error) {
          const code =
            typeof error === 'object' && error !== null && 'problem' in error
              ? (error as { problem?: { error?: { code?: unknown } } }).problem?.error?.code
              : undefined;
          if (code === 'KNOWLEDGE_NOT_FOUND') return undefined;
          throw error;
        }
      }),
    );
    return authorized.filter(
      (item): item is NonNullable<(typeof authorized)[number]> => item !== undefined,
    );
  }

  private stateForMode(inheritMode: 'inherit' | 'override') {
    return inheritMode === 'override' ? 'independent' : 'inherited';
  }

  private async writeAudit(
    input: {
      workspaceId: string;
      knowledgeSpaceId: Types.ObjectId;
      action: string;
      resourceType: string;
      resourceId: string;
      outcome: 'allowed' | 'denied' | 'succeeded' | 'failed';
      safeDiff: Record<string, unknown>;
    },
    context: TenantContext,
    session: ClientSession,
  ): Promise<void> {
    const now = new Date();
    await this.audits.create(
      [
        {
          workspaceId: input.workspaceId,
          knowledgeSpaceId: input.knowledgeSpaceId,
          version: 1,
          deletedAt: null,
          createdByMemberId: context.memberId,
          updatedByMemberId: context.memberId,
          eventId: auditEventId(),
          action: input.action,
          actorMemberId: context.memberId,
          apiKeyId: context.apiKeyId ? new Types.ObjectId(context.apiKeyId) : null,
          apiKeyPrefix: context.apiKeyPrefix ?? null,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          outcome: input.outcome,
          traceId: context.traceId,
          requestId: context.requestId,
          ipHash: createHash('sha256').update(context.requestId).digest('hex'),
          userAgentHash: createHash('sha256').update(context.traceId).digest('hex'),
          safeDiff: input.safeDiff,
          occurredAt: now,
          expiresAt: new Date(now.getTime() + 730 * 86_400_000),
        },
      ],
      { session, ordered: true },
    );
  }

  private async updateResourceAclState(
    resource: ResourceAccess,
    permissionState: SourcePermissionState,
    expectedVersion: number,
    context: TenantContext,
    session: ClientSession,
  ): Promise<void> {
    const update =
      resource.resourceType === 'space'
        ? { permissionState }
        : resource.resourceType === 'directory'
          ? { aclMode: permissionState === 'independent' ? 'override' : 'inherited' }
          : { permissionState };
    const filter = {
      _id: resource.resourceId,
      workspaceId: context.workspaceId,
      version: expectedVersion,
      deletedAt: null,
    };
    const mutation = {
      $set: { ...update, updatedByMemberId: context.memberId },
      $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
    };
    const result =
      resource.resourceType === 'space'
        ? await this.spaces.updateOne(filter, mutation, { session })
        : resource.resourceType === 'directory'
          ? await this.directories.updateOne(filter, mutation, { session })
          : await this.sources.updateOne(filter, mutation, { session });
    if (result.modifiedCount !== 1) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { resourceId: String(resource.resourceId), expectedVersion },
      });
    }
  }

  private async replaceLocalEntries(
    resource: ResourceAccess,
    entries: readonly AclEntry[],
    snapshotVersion: number,
    context: TenantContext,
    session: ClientSession,
  ): Promise<void> {
    await this.permissions.deleteMany(
      {
        workspaceId: context.workspaceId,
        resourceType: resource.resourceType,
        resourceId: resource.resourceId,
      },
      { session },
    );
    if (entries.length === 0) return;
    await this.permissions.create(
      entries.map((entry) => ({
        workspaceId: context.workspaceId,
        knowledgeSpaceId: resource.knowledgeSpaceId,
        version: 1,
        deletedAt: null,
        createdByMemberId: context.memberId,
        updatedByMemberId: context.memberId,
        resourceType: resource.resourceType,
        resourceId: resource.resourceId,
        principalType: entry.principalType,
        principalId: entry.principalId,
        permission: entry.permission,
        inheritMode: 'override',
        snapshotVersion,
      })),
      { session, ordered: true },
    );
  }

  async updateAcl(
    resourceType: AclResourceType,
    resourceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission(resourceType, resourceId, 'manage', context);
    if (resource.resourceType === 'source') {
      if (!resource.sourcePermissionEnabled) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_CONFLICT',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { field: 'permissionState', reason: 'source_permission_disabled' },
        });
      }
      if (resource.permissionState === 'disabled') {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_CONFLICT',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { field: 'permissionState', reason: 'enable_required' },
        });
      }
    }
    const expectedVersion = Number(input.version);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw tenantError(context);
    if (!Array.isArray(input.entries)) throw tenantError(context);
    const entries = input.entries.map((raw) => {
      const entry = raw as Record<string, unknown>;
      const permission = entry.permission as PermissionLevel;
      const principalType = entry.principalType as AclEntry['principalType'];
      if (!['member', 'group', 'org', 'workspace'].includes(principalType)) {
        throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
          field: 'principalType',
        });
      }
      if (!['read', 'write', 'manage', 'owner'].includes(permission)) throw tenantError(context);
      return {
        principalType,
        principalId: String(entry.principalId),
        permission,
      };
    }) as AclEntry[];
    if (input.inheritMode !== 'override' && input.inheritMode !== 'inherit') {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', { field: 'inheritMode' });
    }
    const principalKeys = entries.map((entry) => `${entry.principalType}:${entry.principalId}`);
    if (new Set(principalKeys).size !== principalKeys.length) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'entries',
        reason: 'duplicate_principal',
      });
    }
    const inheritMode = input.inheritMode;
    const permissionState = this.stateForMode(inheritMode);
    if (
      permissionState === 'independent' &&
      !entries.some(
        (entry) =>
          entry.principalType === 'member' &&
          entry.principalId === resource.ownershipMemberId &&
          entry.permission === 'owner',
      )
    ) {
      entries.unshift({
        principalType: 'member',
        principalId: resource.ownershipMemberId,
        permission: 'owner',
      });
    }
    const snapshotVersion = resource.snapshotVersion + 1;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.replaceLocalEntries(
          resource,
          permissionState === 'independent' ? entries : [],
          snapshotVersion,
          context,
          session,
        );
        await this.updateResourceAclState(
          resource,
          permissionState,
          expectedVersion,
          context,
          session,
        );
        await this.writeAudit(
          {
            workspaceId: resource.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: 'acl.update',
            resourceType,
            resourceId,
            outcome: 'succeeded',
            safeDiff: { permissionState, entryCount: entries.length },
          },
          context,
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    return this.getAcl(resourceType, resourceId, context);
  }

  async resumeAcl(
    resourceType: AclResourceType,
    resourceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission(resourceType, resourceId, 'manage', context);
    if (resource.resourceType === 'source' && !resource.sourcePermissionEnabled) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'permissionState', reason: 'source_permission_disabled' },
      });
    }
    const expectedVersion = Number(input.version);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw tenantError(context);
    if (resourceType === 'space' && !resource.parentSpaceId) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'parentSpaceId', reason: 'no_inherited_parent' },
      });
    }
    if (resource.permissionState === 'inherited') {
      if (expectedVersion !== resource.version) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_CONFLICT',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { field: 'version' },
        });
      }
      return this.getAcl(resourceType, resourceId, context);
    }
    if (resource.permissionState !== 'independent') {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'permissionState', state: resource.permissionState },
      });
    }
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.permissions.deleteMany(
          {
            workspaceId: context.workspaceId,
            resourceType,
            resourceId: resource.resourceId,
          },
          { session },
        );
        await this.updateResourceAclState(resource, 'inherited', expectedVersion, context, session);
        await this.writeAudit(
          {
            workspaceId: resource.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: 'acl.resume',
            resourceType,
            resourceId,
            outcome: 'succeeded',
            safeDiff: { permissionState: 'inherited' },
          },
          context,
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    return this.getAcl(resourceType, resourceId, context);
  }

  async ensureOwnerAcl(
    resourceType: AclResourceType,
    resourceId: string,
    context: TenantContext,
    extraEntries: readonly AclEntry[] = [],
  ) {
    const resource = await this.resolveResource(resourceType, resourceId, context);
    const entries: AclEntry[] = [
      { principalType: 'member', principalId: resource.ownershipMemberId, permission: 'owner' },
      ...extraEntries,
    ];
    const unique = new Map(
      entries.map((entry) => [`${entry.principalType}:${entry.principalId}`, entry]),
    );
    await this.permissions.deleteMany({
      workspaceId: context.workspaceId,
      resourceType,
      resourceId: resource.resourceId,
    });
    await this.permissions.create(
      [...unique.values()].map((entry) => ({
        workspaceId: context.workspaceId,
        knowledgeSpaceId: resource.knowledgeSpaceId,
        version: 1,
        deletedAt: null,
        createdByMemberId: context.memberId,
        updatedByMemberId: context.memberId,
        resourceType,
        resourceId: resource.resourceId,
        principalType: entry.principalType,
        principalId: entry.principalId,
        permission: entry.permission,
        inheritMode: 'override',
        snapshotVersion: 1,
      })),
      { ordered: true },
    );
  }

  async transitionSourcePermission(
    sourceId: string,
    action: SourcePermissionAction,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission('source', sourceId, 'manage', context);
    if (!resource.sourcePermissionEnabled) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'permissionState', reason: 'source_permission_disabled' },
      });
    }
    if (Number(input.expectedPermissionRevision) !== resource.permissionRevision) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { field: 'expectedPermissionRevision' },
      });
    }
    if (action === 'resume' && resource.permissionState === 'inherited') {
      if (Number(input.version) !== resource.version) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_CONFLICT',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { field: 'version' },
        });
      }
      return this.getAcl('source', sourceId, context);
    }
    const next = transitionSourcePermission(resource.permissionState, action, context);
    const expectedVersion = Number(input.version);
    const source = await this.sources.findOne({
      workspaceId: context.workspaceId,
      _id: resource.resourceId,
      deletedAt: null,
    });
    if (!source) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        if (next === 'independent') {
          const inherited = await this.effectiveEntries(resource, context);
          await this.replaceLocalEntries(
            resource,
            inherited,
            resource.snapshotVersion + 1,
            context,
            session,
          );
        } else {
          await this.permissions.deleteMany(
            {
              workspaceId: context.workspaceId,
              resourceType: 'source',
              resourceId: resource.resourceId,
            },
            { session },
          );
        }
        const result = await this.sources.updateOne(
          {
            _id: resource.resourceId,
            workspaceId: context.workspaceId,
            version: expectedVersion,
            permissionRevision: resource.permissionRevision,
            deletedAt: null,
          },
          {
            $set: {
              permissionState: next,
              updatedByMemberId: context.memberId,
            },
            $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
          },
          { session },
        );
        if (result.modifiedCount !== 1) {
          throw createKnowledgeError({
            code: 'KNOWLEDGE_CONFLICT',
            requestId: context.requestId,
            traceId: context.traceId,
            details: { field: 'version' },
          });
        }
        await this.writeAudit(
          {
            workspaceId: resource.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: `source.permission.${action}`,
            resourceType: 'source',
            resourceId: sourceId,
            outcome: 'succeeded',
            safeDiff: { from: resource.permissionState, to: next },
          },
          context,
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    return this.getAcl('source', sourceId, context);
  }

  async listCollaborators(spaceId: string, context: TenantContext) {
    try {
      await this.assertPermission('space', spaceId, 'manage', context);
    } catch (error) {
      try {
        await this.assertPermission('space', spaceId, 'read', context);
      } catch {
        throw error;
      }
      throw createKnowledgeError({
        code: 'KNOWLEDGE_FORBIDDEN',
        requestId: context.requestId,
        traceId: context.traceId,
        details: { required: 'manage' },
      });
    }
    const resource = await this.resolveResource('space', spaceId, context);
    const entries = await this.localEntries('space', resource.resourceId, context);
    const visible = entries.filter(
      (entry) =>
        entry.principalType !== 'workspace' &&
        !(entry.principalType === 'member' && entry.principalId === resource.ownershipMemberId),
    );
    return {
      items: await Promise.all(
        visible.map(async (entry) => {
          const principalType = entry.principalType as 'member' | 'group' | 'org';
          const info =
            (await this.principalDirectory?.resolvePrincipal?.(
              context.workspaceId,
              principalType,
              entry.principalId,
            )) ?? null;
          return {
            subjectType: (principalType === 'org' ? 'department' : principalType) as
              | 'member'
              | 'department'
              | 'group',
            subjectId: entry.principalId,
            name: info?.name ?? entry.principalId,
            avatarUrl: info?.avatarUrl ?? null,
            permission: entry.permission,
          };
        }),
      ),
      permissionRevision: resource.permissionRevision,
    };
  }

  private async upsertCollaboratorPermission(
    resource: ResourceAccess,
    principalType: 'member' | 'group' | 'org',
    memberId: string,
    role: PermissionLevel,
    snapshotVersion: number,
    context: TenantContext,
    session: ClientSession,
  ) {
    await this.permissions.updateOne(
      {
        workspaceId: context.workspaceId,
        resourceType: 'space',
        resourceId: resource.resourceId,
        principalType,
        principalId: memberId,
      },
      {
        $set: {
          knowledgeSpaceId: resource.knowledgeSpaceId,
          permission: role,
          snapshotVersion,
          inheritMode: 'override',
          deletedAt: null,
          updatedByMemberId: context.memberId,
        },
        $setOnInsert: { createdByMemberId: context.memberId },
        $inc: { version: 1 },
      },
      { upsert: true, session },
    );
  }

  private async bumpSpacePermissionRevision(
    resource: ResourceAccess,
    expectedRevision: number,
    context: TenantContext,
    session: ClientSession,
  ) {
    const result = await this.spaces.updateOne(
      {
        _id: resource.resourceId,
        workspaceId: context.workspaceId,
        deletedAt: null,
        permissionRevision: expectedRevision,
      },
      {
        $set: { updatedByMemberId: context.memberId },
        $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
      },
      { session },
    );
    if (result.modifiedCount !== 1) {
      throw tenantError(context, 'KNOWLEDGE_CONFLICT', {
        reason: 'permission_revision_conflict',
        expectedPermissionRevision: expectedRevision,
      });
    }
  }

  private assertManageMutation(
    resource: ResourceAccess,
    context: TenantContext,
    before: ReadonlyArray<{
      principalType: string;
      principalId: string;
      permission: PermissionLevel;
    }>,
    after: ReadonlyArray<{
      principalType: string;
      principalId: string;
      permission: PermissionLevel;
    }>,
  ) {
    const isResourceOwner = resource.ownershipMemberId === context.memberId;
    if (!isResourceOwner && after.some((entry) => entry.permission === 'manage')) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'permission',
        reason: 'owner_required_to_assign_manage',
      });
    }

    const nextByKey = new Map(
      after.map((entry) => [`${entry.principalType}:${entry.principalId}`, entry.permission]),
    );
    if (!isResourceOwner) {
      const unchangedManager = before.some(
        (entry) =>
          entry.permission === 'manage' &&
          nextByKey.get(`${entry.principalType}:${entry.principalId}`) !== 'manage',
      );
      if (unchangedManager) {
        throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
          field: 'permission',
          reason: 'manager_is_immutable',
        });
      }
    }

    const selfBefore = before.find(
      (entry) =>
        entry.principalType === 'member' &&
        entry.principalId === context.memberId &&
        entry.permission === 'manage',
    );
    if (selfBefore && nextByKey.get(`member:${context.memberId}`) !== 'manage') {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'permission',
        reason: 'current_manager_is_immutable',
      });
    }
  }

  async createCollaborator(
    spaceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission('space', spaceId, 'manage', context);
    const subjectType = String(input.subjectType ?? 'member') as 'member' | 'department' | 'group';
    const principalType = (subjectType === 'department' ? 'org' : subjectType) as
      | 'member'
      | 'group'
      | 'org';
    const memberId = String(input.subjectId ?? input.memberId ?? '');
    const role = (input.permission ?? input.role) as PermissionLevel;
    if (
      !memberId ||
      !['member', 'group', 'org'].includes(principalType) ||
      !['read', 'write', 'manage'].includes(role)
    ) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        ...(!memberId ? { field: 'subjectId' } : { field: 'permission' }),
      });
    }
    if (
      input.expectedPermissionRevision !== undefined &&
      Number(input.expectedPermissionRevision) !== resource.permissionRevision
    ) {
      throw tenantError(context, 'KNOWLEDGE_CONFLICT', {
        reason: 'permission_revision_conflict',
        expectedPermissionRevision: input.expectedPermissionRevision,
      });
    }
    if (principalType === 'member' && resource.ownershipMemberId === memberId) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'subjectId',
        reason: 'owner_is_immutable',
      });
    }
    if (role === 'manage' && resource.ownershipMemberId !== context.memberId) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'permission',
        reason: 'owner_required_to_assign_manage',
      });
    }
    if (this.principalDirectory?.validatePrincipal) {
      const valid = await this.principalDirectory.validatePrincipal(
        context.workspaceId,
        principalType,
        memberId,
      );
      if (!valid) {
        throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
          field: 'subjectId',
          reason: 'principal_not_eligible',
        });
      }
    } else if (principalType === 'member') {
      await this.assertEligibleMember(memberId, context);
    }
    const session = await this.connection.startSession();
    try {
      const snapshotVersion = resource.snapshotVersion + 1;
      try {
        await session.withTransaction(async () => {
          const existing = await this.permissions
            .findOne({
              workspaceId: context.workspaceId,
              resourceType: 'space',
              resourceId: resource.resourceId,
              principalType,
              principalId: memberId,
              deletedAt: null,
            })
            .session(session);
          if (existing)
            throw tenantError(context, 'KNOWLEDGE_CONFLICT', {
              reason: 'duplicate_collaborator',
            });
          await this.upsertCollaboratorPermission(
            resource,
            principalType,
            memberId,
            role,
            snapshotVersion,
            context,
            session,
          );
          await this.bumpSpacePermissionRevision(
            resource,
            Number(input.expectedPermissionRevision ?? resource.permissionRevision),
            context,
            session,
          );
          await this.writeAudit(
            {
              workspaceId: context.workspaceId,
              knowledgeSpaceId: resource.knowledgeSpaceId,
              action: 'collaborator.create',
              resourceType: 'space',
              resourceId: spaceId,
              outcome: 'succeeded',
              safeDiff: { principalType, principalId: memberId, role },
            },
            context,
            session,
          );
        });
      } catch (error) {
        throw duplicateKeyConflict(error, context);
      }
    } finally {
      await session.endSession();
    }
    return { subjectType, subjectId: memberId, permission: role };
  }

  async updateCollaborator(
    spaceId: string,
    memberId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission('space', spaceId, 'manage', context);
    const { subjectType, subjectId } = collaboratorSubject(memberId);
    const principalType = (subjectType === 'department' ? 'org' : subjectType) as
      | 'member'
      | 'group'
      | 'org';
    const role = (input.permission ?? input.role) as PermissionLevel;
    const expectedRevision = Number(input.expectedPermissionRevision);
    if (
      !['member', 'group', 'org'].includes(principalType) ||
      !['read', 'write', 'manage'].includes(role) ||
      !Number.isInteger(expectedRevision)
    ) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        principalType,
        permission: role,
        expectedPermissionRevision: input.expectedPermissionRevision,
      });
    }
    if (principalType === 'member' && resource.ownershipMemberId === subjectId) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'memberId',
        reason: 'owner_is_immutable',
      });
    }
    const session = await this.connection.startSession();
    try {
      const snapshotVersion = resource.snapshotVersion + 1;
      await session.withTransaction(async () => {
        const before = (await this.permissions
          .find({
            workspaceId: context.workspaceId,
            resourceType: 'space',
            resourceId: resource.resourceId,
            deletedAt: null,
          })
          .session(session)
          .lean()) as Array<{
          principalType: string;
          principalId: string;
          permission: PermissionLevel;
        }>;
        this.assertManageMutation(
          resource,
          context,
          before,
          before.map((entry) =>
            entry.principalType === principalType && entry.principalId === subjectId
              ? { ...entry, permission: role }
              : entry,
          ),
        );
        const result = await this.permissions.updateOne(
          {
            workspaceId: context.workspaceId,
            resourceType: 'space',
            resourceId: resource.resourceId,
            principalType,
            principalId: subjectId,
            deletedAt: null,
          },
          {
            $set: { permission: role, updatedByMemberId: context.memberId },
            $inc: { version: 1 },
          },
          { session },
        );
        if (result.modifiedCount !== 1) {
          throw createKnowledgeError({
            code: 'KNOWLEDGE_CONFLICT',
            requestId: context.requestId,
            traceId: context.traceId,
            details: { principalType, principalId: subjectId, expectedRevision },
          });
        }
        await this.upsertCollaboratorPermission(
          resource,
          principalType,
          subjectId,
          role,
          snapshotVersion,
          context,
          session,
        );
        await this.bumpSpacePermissionRevision(resource, expectedRevision, context, session);
        await this.writeAudit(
          {
            workspaceId: context.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: 'collaborator.update',
            resourceType: 'space',
            resourceId: spaceId,
            outcome: 'succeeded',
            safeDiff: { principalType, principalId: subjectId, role },
          },
          context,
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    return { subjectType, subjectId, permission: role };
  }

  async deleteCollaborator(spaceId: string, memberId: string, context: TenantContext) {
    const resource = await this.assertPermission('space', spaceId, 'manage', context);
    const { subjectType, subjectId } = collaboratorSubject(memberId);
    const principalType = (subjectType === 'department' ? 'org' : subjectType) as
      | 'member'
      | 'group'
      | 'org';
    if (principalType === 'member' && resource.ownershipMemberId === subjectId) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'memberId',
        reason: 'owner_is_immutable',
      });
    }
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const target = await this.permissions.findOne(
          {
            workspaceId: context.workspaceId,
            resourceType: 'space',
            resourceId: resource.resourceId,
            principalType,
            principalId: subjectId,
            deletedAt: null,
          },
          null,
          { session },
        );
        if (!target) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
        const before = (await this.permissions
          .find({
            workspaceId: context.workspaceId,
            resourceType: 'space',
            resourceId: resource.resourceId,
            deletedAt: null,
          })
          .session(session)
          .lean()) as Array<{
          principalType: string;
          principalId: string;
          permission: PermissionLevel;
        }>;
        this.assertManageMutation(
          resource,
          context,
          before,
          before.filter(
            (entry) => entry.principalType !== principalType || entry.principalId !== subjectId,
          ),
        );
        const result = await this.permissions.deleteOne({ _id: target._id }, { session });
        if (result.deletedCount !== 1) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND');
        await this.bumpSpacePermissionRevision(
          resource,
          resource.permissionRevision,
          context,
          session,
        );
        await this.writeAudit(
          {
            workspaceId: context.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: 'collaborator.delete',
            resourceType: 'space',
            resourceId: spaceId,
            outcome: 'succeeded',
            safeDiff: { principalType, principalId: subjectId },
          },
          context,
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async replaceCollaborators(
    spaceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission('space', spaceId, 'manage', context);
    const expectedRevision = Number(input.expectedPermissionRevision);
    if (!Number.isInteger(expectedRevision) || !Array.isArray(input.collaborators)) {
      throw tenantError(context);
    }
    if (expectedRevision !== resource.permissionRevision) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: context.requestId,
        traceId: context.traceId,
        details: {
          reason: 'permission_revision_conflict',
          expectedPermissionRevision: expectedRevision,
        },
      });
    }
    const collaborators = input.collaborators.map((raw) => {
      const entry = raw as Record<string, unknown>;
      const subjectType = String(entry.subjectType ?? '') as 'member' | 'department' | 'group';
      const subjectId = String(entry.subjectId ?? '').trim();
      const permission = String(entry.permission ?? '') as PermissionLevel;
      if (
        !['member', 'department', 'group'].includes(subjectType) ||
        !subjectId ||
        !['read', 'write', 'manage'].includes(permission)
      ) {
        throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
          field: 'collaborators',
        });
      }
      if (subjectType === 'member' && subjectId === resource.ownershipMemberId) {
        throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
          field: 'collaborators',
          reason: 'owner_is_immutable',
        });
      }
      return {
        principalType: (subjectType === 'department' ? 'org' : subjectType) as
          | 'member'
          | 'group'
          | 'org',
        principalId: subjectId,
        permission,
      };
    });
    const keys = collaborators.map((entry) => `${entry.principalType}:${entry.principalId}`);
    if (new Set(keys).size !== keys.length) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'collaborators',
        reason: 'duplicate_principal',
      });
    }
    await Promise.all(
      collaborators.map(async (entry) => {
        if (this.principalDirectory?.validatePrincipal) {
          const valid = await this.principalDirectory.validatePrincipal(
            context.workspaceId,
            entry.principalType,
            entry.principalId,
          );
          if (!valid) {
            throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
              field: 'collaborators',
              reason: 'principal_not_eligible',
            });
          }
        } else if (entry.principalType === 'member') {
          await this.assertEligibleMember(entry.principalId, context);
        }
      }),
    );
    const snapshotVersion = resource.snapshotVersion + 1;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const before = (await this.permissions
          .find({
            workspaceId: context.workspaceId,
            resourceType: 'space',
            resourceId: resource.resourceId,
            deletedAt: null,
          })
          .session(session)
          .lean()) as Array<{
          principalType: string;
          principalId: string;
          permission: PermissionLevel;
        }>;
        this.assertManageMutation(resource, context, before, collaborators);
        await this.permissions.deleteMany(
          {
            workspaceId: context.workspaceId,
            resourceType: 'space',
            resourceId: resource.resourceId,
            deletedAt: null,
            principalType: { $in: ['member', 'group', 'org'] },
            $or: [
              { principalType: { $ne: 'member' } },
              { principalId: { $ne: resource.ownershipMemberId } },
            ],
          },
          { session },
        );
        if (collaborators.length > 0) {
          await this.permissions.insertMany(
            collaborators.map((entry) => ({
              workspaceId: context.workspaceId,
              knowledgeSpaceId: resource.knowledgeSpaceId,
              version: 1,
              deletedAt: null,
              createdByMemberId: context.memberId,
              updatedByMemberId: context.memberId,
              resourceType: 'space',
              resourceId: resource.resourceId,
              principalType: entry.principalType,
              principalId: entry.principalId,
              permission: entry.permission,
              inheritMode: 'override',
              snapshotVersion,
            })),
            { session, ordered: true },
          );
        }
        await this.bumpSpacePermissionRevision(resource, expectedRevision, context, session);
        await this.writeAudit(
          {
            workspaceId: context.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: 'collaborator.replace',
            resourceType: 'space',
            resourceId: spaceId,
            outcome: 'succeeded',
            safeDiff: {
              before: before
                .filter((entry) => entry.principalType !== 'workspace')
                .map((entry) => ({
                  principalType: entry.principalType,
                  principalId: entry.principalId,
                  permission: entry.permission,
                })),
              after: collaborators.map((entry) => ({
                principalType: entry.principalType,
                principalId: entry.principalId,
                permission: entry.permission,
              })),
            },
          },
          context,
          session,
        );
      });
    } catch (error) {
      throw duplicateKeyConflict(error, context);
    } finally {
      await session.endSession();
    }
    const listed = await this.listCollaborators(spaceId, context);
    return {
      items: listed.items,
      permissionRevision: resource.permissionRevision + 1,
    };
  }

  async permissionDecision(spaceId: string, required: PermissionLevel, context: TenantContext) {
    try {
      const resource = await this.assertPermission('space', spaceId, required, context);
      return {
        allowed: true as const,
        permission: resource.effectivePermission,
        isOwner: resource.ownershipMemberId === context.memberId,
        isTeamOwner: context.isTeamOwner === true,
        permissionRevision: resource.permissionRevision,
        source: context.apiKeyId
          ? { kind: 'api-key' as const, principalId: context.apiKeyId }
          : resource.ownershipMemberId === context.memberId
            ? { kind: 'resource-owner' as const }
            : context.isWorkspaceOwner
              ? { kind: 'workspace-owner' as const }
              : context.isTeamOwner
                ? { kind: 'team-owner' as const }
                : resource.permissionSource,
      };
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'problem' in error &&
        (error as { problem?: { error?: { code?: unknown } } }).problem?.error?.code ===
          'KNOWLEDGE_NOT_FOUND'
      ) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_FORBIDDEN',
          requestId: context.requestId,
          traceId: context.traceId,
          details: { resourceType: 'space', required },
        });
      }
      throw error;
    }
  }

  private async principalPermissions(
    principalType: 'member' | 'group' | 'org',
    principalId: string,
    context: TenantContext,
  ) {
    return this.permissions
      .find({
        workspaceId: context.workspaceId,
        principalType,
        principalId,
        deletedAt: null,
      })
      .lean() as Promise<Array<Plain<KnowledgeResourcePermissionDoc>>>;
  }

  private async touchOrDeletePrincipalPermissions(
    principalType: 'member' | 'group' | 'org',
    principalId: string,
    context: TenantContext,
    remove: boolean,
  ) {
    const entries = await this.principalPermissions(principalType, principalId, context);
    if (entries.length === 0) return 0;
    const grouped = new Map<
      string,
      {
        resourceType: AclResourceType;
        resourceId: Types.ObjectId;
        knowledgeSpaceId: Types.ObjectId;
      }
    >();
    for (const entry of entries) {
      const key = `${entry.resourceType}:${String(entry.resourceId)}`;
      if (!grouped.has(key)) {
        grouped.set(key, {
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          knowledgeSpaceId: entry.knowledgeSpaceId ?? entry.resourceId,
        });
      }
    }
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        if (remove) {
          await this.permissions.deleteMany(
            {
              workspaceId: context.workspaceId,
              principalType,
              principalId,
            },
            { session },
          );
        }
        for (const resource of grouped.values()) {
          const filter = {
            _id: resource.resourceId,
            workspaceId: context.workspaceId,
            deletedAt: null,
          };
          const update = {
            $set: { updatedByMemberId: context.memberId },
            $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
          };
          if (resource.resourceType === 'space') {
            await this.spaces.updateOne(filter, update, { session });
          } else if (resource.resourceType === 'directory') {
            await this.directories.updateOne(filter, update, { session });
          } else {
            await this.sources.updateOne(filter, update, { session });
          }
          await this.writeAudit(
            {
              workspaceId: context.workspaceId,
              knowledgeSpaceId: resource.knowledgeSpaceId,
              action: remove ? 'acl.principal.cleanup' : 'acl.principal.touch',
              resourceType: resource.resourceType,
              resourceId: String(resource.resourceId),
              outcome: 'succeeded',
              safeDiff: { principalType, principalId },
            },
            context,
            session,
          );
        }
      });
    } finally {
      await session.endSession();
    }
    return grouped.size;
  }

  deletePrincipalPermissions(
    principalType: 'member' | 'group' | 'org',
    principalId: string,
    context: TenantContext,
  ) {
    return this.touchOrDeletePrincipalPermissions(principalType, principalId, context, true);
  }

  touchPrincipalPermissions(
    principalType: 'member' | 'group' | 'org',
    principalId: string,
    context: TenantContext,
  ) {
    return this.touchOrDeletePrincipalPermissions(principalType, principalId, context, false);
  }

  async transferOwnership(
    resourceType: AclResourceType,
    resourceId: string,
    input: Record<string, unknown>,
    context: TenantContext,
  ) {
    const resource = await this.assertPermission(resourceType, resourceId, 'owner', context);
    const targetMemberId = String(input.targetMemberId ?? '');
    const expectedVersion = Number(input.version);
    if (!targetMemberId || !Number.isInteger(expectedVersion)) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: !targetMemberId ? 'targetMemberId' : 'version',
      });
    }
    if (targetMemberId === resource.ownershipMemberId) {
      throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
        field: 'targetMemberId',
        reason: 'already_owner',
      });
    }
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const eligible = await this.permissions
          .findOne({
            workspaceId: context.workspaceId,
            resourceType,
            resourceId: resource.resourceId,
            principalType: 'member',
            principalId: targetMemberId,
            permission: 'manage',
            deletedAt: null,
          })
          .session(session);
        if (!eligible) {
          throw tenantError(context, 'KNOWLEDGE_VALIDATION_FAILED', {
            field: 'targetMemberId',
            reason: 'member_not_eligible',
          });
        }
        const filter = {
          _id: resource.resourceId,
          workspaceId: context.workspaceId,
          version: expectedVersion,
          deletedAt: null,
        };
        const mutation = {
          $set: {
            ownershipMemberId: targetMemberId,
            updatedByMemberId: context.memberId,
          },
          $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
        };
        const result =
          resourceType === 'space'
            ? await this.spaces.updateOne(filter, mutation, { session })
            : resourceType === 'directory'
              ? await this.directories.updateOne(filter, mutation, { session })
              : await this.sources.updateOne(filter, mutation, { session });
        if (result.modifiedCount !== 1) {
          throw createKnowledgeError({
            code: 'KNOWLEDGE_CONFLICT',
            requestId: context.requestId,
            traceId: context.traceId,
            details: { field: 'version' },
          });
        }
        const descendantDirectories =
          resourceType === 'space'
            ? await this.directories
                .find({
                  workspaceId: context.workspaceId,
                  knowledgeSpaceId: resource.knowledgeSpaceId,
                  deletedAt: null,
                })
                .select({ _id: 1, aclMode: 1 })
                .session(session)
                .lean()
            : [];
        const descendantSources =
          resourceType === 'space'
            ? await this.sources
                .find({
                  workspaceId: context.workspaceId,
                  knowledgeSpaceId: resource.knowledgeSpaceId,
                  deletedAt: null,
                })
                .select({ _id: 1, permissionState: 1 })
                .session(session)
                .lean()
            : [];
        if (resourceType === 'space') {
          await this.directories.updateMany(
            {
              workspaceId: context.workspaceId,
              knowledgeSpaceId: resource.knowledgeSpaceId,
              deletedAt: null,
            },
            {
              $set: {
                ownershipMemberId: targetMemberId,
                updatedByMemberId: context.memberId,
              },
              $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
            },
            { session },
          );
          await this.sources.updateMany(
            {
              workspaceId: context.workspaceId,
              knowledgeSpaceId: resource.knowledgeSpaceId,
              deletedAt: null,
            },
            {
              $set: {
                ownershipMemberId: targetMemberId,
                updatedByMemberId: context.memberId,
              },
              $inc: { version: 1, permissionRevision: 1, aclSnapshotVersion: 1 },
            },
            { session },
          );
        }
        const ownerResourceTypes =
          resourceType === 'space' ? ['space', 'directory', 'source'] : [resourceType];
        await this.permissions.deleteMany(
          {
            workspaceId: context.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            resourceType: { $in: ownerResourceTypes },
            principalType: 'member',
            principalId: resource.ownershipMemberId,
            permission: 'owner',
          },
          { session },
        );
        const ownerTargets: Array<{
          resourceType: AclResourceType;
          resourceId: Types.ObjectId;
          snapshotVersion: number;
        }> = [
          {
            resourceType,
            resourceId: resource.resourceId,
            snapshotVersion: resource.snapshotVersion + 1,
          },
          ...descendantDirectories
            .filter((item) => item.aclMode === 'override')
            .map((item) => ({
              resourceType: 'directory' as const,
              resourceId: item._id,
              snapshotVersion: resource.snapshotVersion + 1,
            })),
          ...descendantSources
            .filter((item) => item.permissionState === 'independent')
            .map((item) => ({
              resourceType: 'source' as const,
              resourceId: item._id,
              snapshotVersion: resource.snapshotVersion + 1,
            })),
        ];
        if (ownerTargets.length > 0) {
          await this.permissions.bulkWrite(
            ownerTargets.map((target) => ({
              updateOne: {
                filter: {
                  workspaceId: context.workspaceId,
                  resourceType: target.resourceType,
                  resourceId: target.resourceId,
                  principalType: 'member',
                  principalId: targetMemberId,
                },
                update: {
                  $set: {
                    knowledgeSpaceId: resource.knowledgeSpaceId,
                    permission: 'owner',
                    inheritMode: 'override',
                    deletedAt: null,
                    updatedByMemberId: context.memberId,
                    snapshotVersion: target.snapshotVersion,
                  },
                  $setOnInsert: {
                    createdByMemberId: context.memberId,
                  },
                  $inc: { version: 1 },
                },
                upsert: true,
              },
            })),
            { session },
          );
        }
        await this.writeAudit(
          {
            workspaceId: context.workspaceId,
            knowledgeSpaceId: resource.knowledgeSpaceId,
            action: 'ownership.transfer',
            resourceType,
            resourceId,
            outcome: 'succeeded',
            safeDiff: { from: resource.ownershipMemberId, to: targetMemberId },
          },
          context,
          session,
        );
        await createKnowledgeOutboxEvent(
          this.connection,
          {
            workspaceId: context.workspaceId,
            knowledgeSpaceId: String(resource.knowledgeSpaceId),
            eventType: 'permission.ownership.transfer',
            aggregateType: resourceType,
            aggregateId: resourceId,
            queue: 'knowledge-index',
            payload: {
              resourceType,
              resourceId,
              fromMemberId: resource.ownershipMemberId,
              toMemberId: targetMemberId,
              permissionRevision: resource.permissionRevision + 1,
            },
          },
          context,
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }
}
