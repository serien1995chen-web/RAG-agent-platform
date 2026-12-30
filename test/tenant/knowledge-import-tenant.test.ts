import { testAccountContext } from '../support/usage-context';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FixtureScopedAuthPort } from '../../packages/service/src/modules/knowledge/application/operations/s04-ingestion';
import { KnowledgeScopedAuthAdapter } from '../../packages/service/src/modules/knowledge/adapter/s10-scoped-auth.adapter';
import { KnowledgeImportRepository } from '../../packages/service/src/modules/knowledge/repository/import.repository';
import {
  ensureKnowledgeCollections,
  registerKnowledgeModels,
} from '../../packages/service/src/shared/persistence/schemas/knowledge-index';
import type { TenantContext } from '../../packages/service/src/shared/persistence/knowledge/tenant';
import { requestHashOf } from '../../packages/service/src/modules/knowledge/domain/import-submission';
import { createKnowledgeMongoConnection } from '../../packages/service/src/shared/runtime/knowledge-connections';

const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
const workspaceId = `ws_s4_tenant_${suffix}`;
const otherWorkspaceId = `ws_s4_tenant_other_${suffix}`;
const context: TenantContext = testAccountContext({
  workspaceId,
  memberId: `mem_${suffix}`,
  requestId: `req_${suffix}`,
  traceId: suffix.padEnd(32, '0').slice(0, 32),
  scopes: ['knowledge:read', 'knowledge:write'],
});

let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let repository: KnowledgeImportRepository;
let spaceId: string;

function command(targetWorkspaceId = workspaceId) {
  return {
    workspaceId: targetWorkspaceId,
    knowledgeSpaceId: spaceId,
    directoryId: null,
    importKind: 'text' as const,
    idempotencyKey: `tenant-idem-${suffix}-0001`,
    requestHash: requestHashOf({ text: 'tenant' }),
    configurationHash: requestHashOf({ chunking: 'auto' }),
    sourceDrafts: [
      {
        id: new connection.base.Types.ObjectId().toString(),
        kind: 'text' as const,
        name: 'tenant.txt',
        directoryId: null,
        blobRefId: null,
        externalId: null,
        connectorId: null,
        mimeType: 'text/plain',
        sizeBytes: 6,
        contentHash: 'hash',
        parseProvider: 'liteparse' as const,
        metadata: {},
      },
    ],
    parseConfigSnapshot: {},
    chunkingConfigSnapshot: {},
    qaConfigSnapshot: {},
  };
}

beforeAll(async () => {
  const uri = new URL(
    process.env.KB_TEST_MONGO_URI ??
      `mongodb://127.0.0.1:27017/kb_s4_tenant_${suffix}?replicaSet=rs0&directConnection=true`,
  );
  connection = await createKnowledgeMongoConnection(uri.toString());
  await ensureKnowledgeCollections(connection);
  repository = new KnowledgeImportRepository(connection);
}, 60_000);

beforeEach(async () => {
  for (const model of Object.values(registerKnowledgeModels(connection))) {
    await model.deleteMany({ workspaceId: { $in: [workspaceId, otherWorkspaceId] } });
  }
  const space = await connection.models.KnowledgeSpace.create({
    workspaceId,
    knowledgeSpaceId: null,
    version: 1,
    deletedAt: null,
    createdByMemberId: context.memberId,
    updatedByMemberId: context.memberId,
    kind: 'space',
    parentSpaceId: null,
    name: `Tenant ${suffix}`,
    normalizedName: `tenant-${suffix}`,
    description: '',
    iconKey: 'book-open',
    ownershipMemberId: context.memberId,
    accessMode: 'workspace',
    sourceAclMode: 'enforced',
    sourcePermissionEnabled: true,
    referenceRevision: 0,
    permissionRevision: 0,
    modelBindings: {},
    defaultChunking: {},
    status: 'active',
  });
  spaceId = String(space._id);
});

afterAll(async () => {
  if (!connection) return;
  for (const model of Object.values(registerKnowledgeModels(connection))) {
    await model.deleteMany({ workspaceId: { $in: [workspaceId, otherWorkspaceId] } });
  }
  await connection.close();
});

describe('TEST-X-TENANT-GUARD S4 import', () => {
  it('rejects another workspace target without Source/Job/Outbox writes', async () => {
    await expect(repository.submit(command(otherWorkspaceId), context)).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('rejects a scoped subject without knowledge:write', async () => {
    await expect(
      new FixtureScopedAuthPort().authorize({
        subject: {
          authType: 'api_key',
          memberId: context.memberId,
          workspaceIds: [workspaceId],
          scopes: ['knowledge:read'],
        },
        workspaceId,
        knowledgeSpaceId: spaceId,
        requiredScope: 'knowledge:write',
      }),
    ).rejects.toMatchObject({ problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } } });
  });

  it('L1-B09-API-002-A01 enforces API-key Space scope and read access for external reads', async () => {
    const checkedLevels: string[] = [];
    const scoped = new KnowledgeScopedAuthAdapter({
      async assertPermission(_resourceType: string, _resourceId: string, level: string) {
        checkedLevels.push(level);
      },
    } as never);
    const subject = {
      authType: 'api_key' as const,
      memberId: context.memberId,
      workspaceIds: [workspaceId],
      scopes: ['knowledge:read'],
    };

    await expect(
      scoped.authorize({
        subject,
        workspaceId,
        knowledgeSpaceId: spaceId,
        requiredScope: 'knowledge:read' as never,
        context: {
          ...context,
          apiKeySpaceIds: ['65f1e5b2a1c9d4b7e8f09999'],
        },
      }),
    ).rejects.toMatchObject({
      problem: {
        error: {
          code: 'KNOWLEDGE_FORBIDDEN',
          details: { reason: 'api_key_space_scope' },
        },
      },
    });
    expect(checkedLevels).toEqual([]);

    await scoped.authorize({
      subject,
      workspaceId,
      knowledgeSpaceId: spaceId,
      requiredScope: 'knowledge:read' as never,
      context: {
        ...context,
        apiKeySpaceIds: [spaceId],
      },
    });
    expect(checkedLevels).toEqual(['read']);
  });

  it('L1-B10-ING-003-A02/A04 rejects a cross-Workspace URL import without writes', async () => {
    const urlCommand = command(otherWorkspaceId);
    urlCommand.importKind = 'url';
    urlCommand.idempotencyKey = `b10-url-tenant-${suffix}-0001`;
    urlCommand.requestHash = requestHashOf({
      url: 'https://public.example.test/docs',
      selector: 'main',
    });
    urlCommand.sourceDrafts = [
      {
        id: new connection.base.Types.ObjectId().toString(),
        kind: 'url',
        name: 'URL tenant fixture',
        directoryId: null,
        blobRefId: null,
        externalId: null,
        connectorId: null,
        mimeType: 'text/html',
        sizeBytes: 64,
        contentHash: 'b10-url-tenant-hash',
        parseProvider: 'liteparse',
        metadata: {
          originalUrl: 'https://public.example.test/docs',
          selector: 'main',
          urlHash: requestHashOf('https://public.example.test/docs'),
        },
      },
    ];

    await expect(repository.submit(urlCommand, context)).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
    expect(
      await connection.models.KnowledgeSource.countDocuments({ workspaceId: otherWorkspaceId }),
    ).toBe(0);
  });
});
