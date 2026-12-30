import { testAccountContext } from '../support/usage-context';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { KnowledgeImportRepository } from '../../packages/service/src/modules/knowledge/repository/import.repository';
import {
  ensureKnowledgeCollections,
  registerKnowledgeModels,
} from '../../packages/service/src/shared/persistence/schemas/knowledge-index';
import type { TenantContext } from '../../packages/service/src/shared/persistence/knowledge/tenant';
import type { ImportSubmissionCommand } from '../../packages/service/src/modules/knowledge/application/ingestion.ports';
import { requestHashOf } from '../../packages/service/src/modules/knowledge/domain/import-submission';
import { createKnowledgeMongoConnection } from '../../packages/service/src/shared/runtime/knowledge-connections';

const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
const workspaceId = `ws_s4_concurrency_${suffix}`;
const context: TenantContext = testAccountContext({
  workspaceId,
  memberId: `mem_${suffix}`,
  requestId: `req_${suffix}`,
  traceId: suffix.padEnd(32, '0').slice(0, 32),
  scopes: ['knowledge:write'],
});

let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let repository: KnowledgeImportRepository;
let spaceId: string;

function command(key: string, body: string): ImportSubmissionCommand {
  return {
    workspaceId,
    knowledgeSpaceId: spaceId,
    directoryId: null,
    importKind: 'text',
    idempotencyKey: key,
    requestHash: requestHashOf({ body }),
    configurationHash: requestHashOf({ chunking: 'auto' }),
    sourceDrafts: [
      {
        id: new connection.base.Types.ObjectId().toString(),
        kind: 'text',
        name: `${body}.txt`,
        directoryId: null,
        blobRefId: null,
        externalId: null,
        connectorId: null,
        mimeType: 'text/plain',
        sizeBytes: body.length,
        contentHash: body,
        parseProvider: 'liteparse',
        metadata: {},
      },
    ],
    parseConfigSnapshot: {},
    chunkingConfigSnapshot: {},
    qaConfigSnapshot: {},
  };
}

beforeAll(async () => {
  connection = await createKnowledgeMongoConnection(
    (
      process.env.KB_TEST_MONGO_URI ??
      `mongodb://127.0.0.1:27017/kb_s4_concurrency_${suffix}?replicaSet=rs0&directConnection=true`
    ).toString(),
  );
  await ensureKnowledgeCollections(connection);
  repository = new KnowledgeImportRepository(connection);
}, 60_000);

beforeEach(async () => {
  for (const model of Object.values(registerKnowledgeModels(connection))) {
    await model.deleteMany({ workspaceId });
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
    name: `Concurrency ${suffix}`,
    normalizedName: `concurrency-${suffix}`,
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
    await model.deleteMany({ workspaceId });
  }
  await connection.close();
});

describe('TEST-X-S4-IDEMPOTENCY', () => {
  it('TEST-X-S4-IDEMPOTENCY/TEST-DOWN-004-U03 coalesces 10 concurrent identical submissions', async () => {
    const shared = command(`concurrent-${suffix}`, 'same-body');
    const results = await Promise.all(
      Array.from({ length: 10 }, () => repository.submit(shared, context)),
    );
    expect(new Set(results.map((result) => result.parentJobId)).size).toBe(1);
    expect(new Set(results.map((result) => result.sourceIds[0])).size).toBe(1);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(1);
  });

  it('L1-B05-ING-002-C01 coalesces 10 concurrent custom-text confirmations into one business Job', async () => {
    const shared = command(`b05-text-concurrent-${suffix}`, 'B05 same raw text');
    const results = await Promise.all(
      Array.from({ length: 10 }, () => repository.submit(shared, context)),
    );
    expect(new Set(results.map((result) => result.parentJobId)).size).toBe(1);
    expect(new Set(results.map((result) => result.sourceIds[0])).size).toBe(1);
    expect(results.filter((result) => result.replayed)).toHaveLength(9);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(1);
  });

  it('TEST-DOWN-004-U04 allows only one side of a concurrent different-body conflict', async () => {
    const key = `different-${suffix}`;
    const outcomes = await Promise.allSettled([
      repository.submit(command(key, 'left'), context),
      repository.submit(command(key, 'right'), context),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
  });

  it('L1-B10-ING-003-C01/C04 keeps concurrent URL submissions isolated and idempotent', async () => {
    const urlCommand = (key: string, url: string, selector: string): ImportSubmissionCommand => ({
      workspaceId,
      knowledgeSpaceId: spaceId,
      directoryId: null,
      importKind: 'url',
      idempotencyKey: key,
      requestHash: requestHashOf({ url, selector }),
      configurationHash: requestHashOf({ chunking: 'auto' }),
      sourceDrafts: [
        {
          id: new connection.base.Types.ObjectId().toString(),
          kind: 'url',
          name: url,
          directoryId: null,
          blobRefId: null,
          externalId: null,
          connectorId: null,
          mimeType: 'text/html',
          sizeBytes: 20,
          contentHash: requestHashOf(url),
          parseProvider: 'liteparse',
          metadata: { originalUrl: url, selector, urlHash: requestHashOf(url) },
        },
      ],
      parseConfigSnapshot: {},
      chunkingConfigSnapshot: { mode: 'auto' },
      qaConfigSnapshot: {},
    });

    const same = urlCommand(
      `b10-concurrent-${suffix}-0001`,
      'https://public.example.test/one',
      'main',
    );
    const repeats = await Promise.all(
      Array.from({ length: 10 }, () => repository.submit(same, context)),
    );
    expect(new Set(repeats.map((entry) => entry.parentJobId)).size).toBe(1);
    expect(new Set(repeats.map((entry) => entry.sourceIds[0])).size).toBe(1);

    const [left, right] = await Promise.all([
      repository.submit(
        urlCommand(`b10-concurrent-${suffix}-0002`, 'https://public.example.test/left', 'main'),
        context,
      ),
      repository.submit(
        urlCommand(`b10-concurrent-${suffix}-0003`, 'https://public.example.test/right', '#doc'),
        context,
      ),
    ]);
    expect(left.sourceIds[0]).not.toBe(right.sourceIds[0]);
    const sources = await connection.models.KnowledgeSource.find({ workspaceId }).lean();
    expect(sources).toHaveLength(3);
    expect(
      sources.map((source) => ({
        name: source.name,
        url: source.metadata?.originalUrl,
        selector: source.metadata?.selector,
      })),
    ).toEqual(
      expect.arrayContaining([
        {
          name: 'https://public.example.test/one',
          url: 'https://public.example.test/one',
          selector: 'main',
        },
        {
          name: 'https://public.example.test/left',
          url: 'https://public.example.test/left',
          selector: 'main',
        },
        {
          name: 'https://public.example.test/right',
          url: 'https://public.example.test/right',
          selector: '#doc',
        },
      ]),
    );
  });
});

describe('TEST-X-S4-BACKUP-DRYRUN', () => {
  it('S4-R2-04 coalesces concurrent dry-run creation into one succeeded Job', async () => {
    const input = {
      knowledgeSpaceId: spaceId,
      idempotencyKey: `dry-run-${suffix}`,
      requestHash: requestHashOf({ dryRun: true, body: 'same' }),
      configurationHash: requestHashOf({ conflictStrategy: 'fail' }),
      importKind: 'backup' as const,
      dryRun: true,
      conflicts: [],
      actions: [],
    };
    const results = await Promise.all([
      repository.createDryRunJob(input, context),
      repository.createDryRunJob(input, context),
    ]);
    expect(new Set(results.map((result) => result.parentJobId)).size).toBe(1);
    expect(results.map((result) => result.status)).toEqual(['succeeded', 'succeeded']);
    expect(results.filter((result) => result.replayed)).toHaveLength(1);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });
});
