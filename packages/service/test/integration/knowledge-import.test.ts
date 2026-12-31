import { testAccountContext } from '../../../../test/support/usage-context';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { parseImportTemplate } from '../../../parse/src/import-template';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeImportRepository } from '../../src/modules/knowledge/repository/import.repository';
import { KnowledgeConnectorRepository } from '../../src/modules/knowledge/repository/connector.repository';
import { KnowledgeCredentialCipher } from '../../src/modules/knowledge/adapter/credential-cipher';
import {
  ensureKnowledgeCollections,
  registerKnowledgeModels,
} from '../../src/shared/persistence/schemas/knowledge-index';
import type { TenantContext } from '../../src/shared/persistence/knowledge/tenant';
import type { ImportSubmissionCommand } from '../../src/modules/knowledge/application/ingestion.ports';
import { requestHashOf, sha256Of } from '../../src/modules/knowledge/domain/import-submission';
import {
  FixtureQuotaGatePort,
  FixtureScopedAuthPort,
  S04IngestionApplication,
  type S04IngestionDependencies,
} from '../../src/modules/knowledge/application/operations/s04-ingestion';
import { KnowledgeIngestionContentAdapter } from '../../src/modules/knowledge/adapter/ingestion-content';
import type { ObjectRefView } from '../../src/modules/knowledge/application/ports';

const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
const workspaceId = `ws_s4_import_${suffix}`;
const context: TenantContext = testAccountContext({
  workspaceId,
  memberId: `mem_s4_${suffix}`,
  requestId: `req_s4_${suffix}`,
  traceId: suffix.padEnd(32, '0').slice(0, 32),
  scopes: ['knowledge:read', 'knowledge:write', 'knowledge:manage'],
});

let connection: mongoose.Connection;
let repository: KnowledgeImportRepository;
let spaceId: string;
const objectBytes = new Map<string, Uint8Array>();
const uploadRefs = new Map<string, ObjectRefView>();

interface IngestionCounters {
  puts: string[];
  deletes: string[];
  reads: string[];
  urlFetches: number;
  customApiCatalog: number;
  customApiContent: number;
  providerCatalog: number;
  providerContent: number;
}

function newCounters(): IngestionCounters {
  return {
    puts: [],
    deletes: [],
    reads: [],
    urlFetches: 0,
    customApiCatalog: 0,
    customApiContent: 0,
    providerCatalog: 0,
    providerContent: 0,
  };
}

interface IngestionFixtureOptions {
  counters?: IngestionCounters;
  failMaterializeOn?: number;
  dependencies?: Partial<
    Pick<
      S04IngestionDependencies,
      | 'access'
      | 'connectors'
      | 'customApi'
      | 'providers'
      | 'quotaGate'
      | 'templateParser'
      | 'urlImport'
      | 'queuePort'
    >
  >;
}

function id(): string {
  return new mongoose.Types.ObjectId().toString();
}

function command(input?: {
  key?: string;
  body?: Record<string, unknown>;
  sourceCount?: number;
}): ImportSubmissionCommand {
  const count = input?.sourceCount ?? 1;
  const requestBody = input?.body ?? { uploadIds: ['one'] };
  return {
    workspaceId,
    knowledgeSpaceId: spaceId,
    directoryId: null,
    importKind: 'files',
    idempotencyKey: input?.key ?? `idem-${suffix}-0001`,
    requestHash: requestHashOf(requestBody),
    configurationHash: requestHashOf({ chunking: 'auto' }),
    sourceDrafts: Array.from({ length: count }, (_, index) => ({
      id: id(),
      kind: 'text' as const,
      name: `source-${index}.txt`,
      directoryId: null,
      blobRefId: null,
      externalId: null,
      connectorId: null,
      mimeType: 'text/plain',
      sizeBytes: 5,
      contentHash: 'hash',
      parseProvider: 'liteparse' as const,
      metadata: { index },
    })),
    parseConfigSnapshot: {},
    chunkingConfigSnapshot: { mode: 'auto' },
    qaConfigSnapshot: {},
  };
}

async function createSpace(): Promise<string> {
  registerKnowledgeModels(connection);
  const document = await connection.models.KnowledgeSpace.create({
    workspaceId,
    knowledgeSpaceId: null,
    version: 1,
    deletedAt: null,
    createdByMemberId: context.memberId,
    updatedByMemberId: context.memberId,
    kind: 'space',
    parentSpaceId: null,
    name: `Space ${randomUUID().slice(0, 8)}`,
    normalizedName: `space-${randomUUID()}`,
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
  return String(document._id);
}

function uploadRef(uploadId: string, fileName: string, mimeType: string): ObjectRefView {
  const now = new Date().toISOString();
  return {
    blobId: uploadId,
    workspaceId,
    createdByMemberId: context.memberId,
    knowledgeSpaceId: spaceId,
    provider: 'minio',
    bucket: 'kb-test',
    objectKey: `uploads/${uploadId}/${fileName}`,
    providerUploadId: null,
    uploadMode: 'single',
    uploadStatus: 'completed',
    pendingObjectKey: null,
    finalObjectKey: `uploads/${uploadId}/${fileName}`,
    finalizedAt: now,
    pendingUrlExpiresAt: null,
    originalName: fileName,
    purpose: 'source',
    sourceId: null,
    mimeType,
    sizeBytes: objectBytes.get(`uploads/${uploadId}/${fileName}`)?.byteLength ?? 0,
    etag: 'etag',
    sha256: 'sha256',
    state: 'active',
    expiresAt: null,
    version: 2,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

async function seedUploadRef(uploadId: string, fileName: string, mimeType: string) {
  const bytes = objectBytes.get(`uploads/${uploadId}/${fileName}`) ?? new Uint8Array();
  const reference = uploadRef(uploadId, fileName, mimeType);
  uploadRefs.set(uploadId, reference);
  await connection.models.KnowledgeObjectRef.create({
    _id: new mongoose.Types.ObjectId(uploadId),
    workspaceId,
    knowledgeSpaceId: new mongoose.Types.ObjectId(spaceId),
    version: 1,
    deletedAt: null,
    createdByMemberId: context.memberId,
    updatedByMemberId: context.memberId,
    provider: 'minio',
    bucket: 'kb-test',
    objectKey: reference.objectKey,
    purpose: 'source',
    sourceId: null,
    mimeType,
    sizeBytes: bytes.byteLength,
    etag: 'etag',
    sha256: reference.sha256,
    state: 'active',
    expiresAt: null,
    upload: {
      mode: 'single',
      status: 'completed',
      providerUploadId: null,
      pendingObjectKey: null,
      finalObjectKey: reference.objectKey,
      finalizedAt: new Date(),
      pendingUrlExpiresAt: null,
      partSizeBytes: bytes.byteLength || 1,
      partCount: 1,
      parts: [],
      originalName: fileName,
      completedAt: new Date(),
      abortedAt: null,
    },
  });
}

function ingestionApplication(
  rowMode: 'template' | 'backup' = 'template',
  options: IngestionFixtureOptions = {},
) {
  const counters = options.counters ?? newCounters();
  const objectStore = {
    provider: 'minio' as const,
    bucket: 'kb-test',
    async putObject(input: {
      key: string;
      body: Uint8Array;
      contentType: string;
      workspaceId: string;
      knowledgeSpaceId: string;
    }) {
      objectBytes.set(input.key, input.body);
      counters.puts.push(input.key);
      return {
        provider: 'minio' as const,
        bucket: 'kb-test',
        key: input.key,
        size: input.body.byteLength,
        etag: 'etag-created',
        sha256: sha256Of(input.body),
      };
    },
    async getObject(_bucket: string, key: string) {
      counters.reads.push(key);
      const bytes = objectBytes.get(key) ?? new Uint8Array();
      return {
        body: (async function* () {
          yield bytes;
        })(),
        size: bytes.byteLength,
        etag: 'etag',
        contentType: null,
      };
    },
    async deleteObject(key: string) {
      counters.deletes.push(key);
      objectBytes.delete(key);
      return { deleted: true };
    },
  };
  const content = new KnowledgeIngestionContentAdapter(objectStore);
  if (options.failMaterializeOn !== undefined) {
    const original = content.materializeProviderContent.bind(content);
    let calls = 0;
    content.materializeProviderContent = async (input) => {
      calls += 1;
      if (calls === options.failMaterializeOn) {
        throw new Error('injected-materialization-failure');
      }
      return original(input);
    };
  }
  return new S04IngestionApplication({
    imports: repository,
    connectors: options.dependencies?.connectors ?? ({} as never),
    objectRefs: {
      async findObjectRef(id) {
        return uploadRefs.get(id) ?? null;
      },
      async markDeleting(id, expectedVersion) {
        const object = uploadRefs.get(id);
        if (!object || object.version !== expectedVersion) {
          throw new Error('fixture upload version conflict');
        }
        const deleting = { ...object, state: 'deleting' as const, version: object.version + 1 };
        uploadRefs.set(id, deleting);
        return deleting;
      },
    },
    content,
    urlImport: options.dependencies?.urlImport ?? {
      async fetch(input) {
        counters.urlFetches += 1;
        return {
          finalUrl: input.url,
          safeUrl: input.url,
          urlHash: requestHashOf(input.url),
          title: 'Fetched page',
          contentType: 'text/html',
          bytes: Buffer.from('<html><title>Fetched page</title></html>'),
        };
      },
    },
    customApi: options.dependencies?.customApi ?? {
      async catalog() {
        counters.customApiCatalog += 1;
        return {
          provider: 'custom' as const,
          items: [{ id: 'file:1', name: 'API Doc', type: 'document' as const }],
        };
      },
      async detail(input) {
        return input.fileIds.map((fileId) => ({
          fileId,
          name: `API ${fileId}`,
          mimeType: 'text/plain',
          sizeBytes: 11,
          updatedAt: '2026-11-14T00:00:00.000Z',
        }));
      },
      async content(input) {
        counters.customApiContent += 1;
        return input.fileIds.map((externalId) => ({
          externalId,
          title: 'API Doc',
          mimeType: 'text/plain',
          bytes: Buffer.from('API content'),
        }));
      },
      async preview(input) {
        return input.fileIds.map((fileId) => ({
          fileId,
          mimeType: 'text/plain',
          previewText: `API preview ${fileId}`,
        }));
      },
    },
    providers:
      options.dependencies?.providers ??
      ({
        feishu: {
          async catalog() {
            counters.providerCatalog += 1;
            return {
              provider: 'feishu' as const,
              items: [{ id: 'doc_fixture', name: 'Fixture', type: 'document' as const }],
            };
          },
          async content(input: { externalIds: readonly string[] }) {
            counters.providerContent += 1;
            return input.externalIds.map((externalId) => ({
              externalId,
              title: `Fixture ${externalId}`,
              mimeType: 'text/plain',
              bytes: Buffer.from(`fixture ${externalId}`),
            }));
          },
        },
      } as never),
    access:
      options.dependencies?.access ??
      ({
        async assertPermission() {
          return undefined;
        },
      } as never),
    scopedAuth: new FixtureScopedAuthPort(),
    quotaGate: options.dependencies?.quotaGate ?? new FixtureQuotaGatePort(),
    templateParser: options.dependencies?.templateParser ?? {
      parse() {
        return {
          format: 'csv' as const,
          headers:
            rowMode === 'backup' ? ['q', 'a', 'index', 'metadata', 'schemaversion'] : ['q', 'a'],
          rows:
            rowMode === 'backup'
              ? [
                  {
                    rowNumber: 2,
                    question: 'Backup question',
                    answer: 'Backup answer',
                    indexes: [],
                    metadata: {},
                    schemaVersion: 1,
                  },
                ]
              : [
                  {
                    rowNumber: 2,
                    question: 'Template question',
                    answer: 'Template answer',
                    indexes: [],
                    metadata: {},
                    schemaVersion: 1,
                  },
                ],
          diagnostics: [],
        };
      },
    },
    ...(options.dependencies?.queuePort ? { queuePort: options.dependencies.queuePort } : {}),
  });
}

beforeAll(async () => {
  const uri = new URL(
    process.env.KB_TEST_MONGO_URI ??
      `mongodb://127.0.0.1:27017/kb_s4_import_${suffix}?replicaSet=rs0&directConnection=true`,
  );
  if (uri.hostname === '127.0.0.1' || uri.hostname === 'localhost') {
    uri.searchParams.set('directConnection', 'true');
  }
  connection = mongoose.createConnection(uri.toString(), {
    serverSelectionTimeoutMS: 5_000,
  });
  await connection.asPromise();
  await ensureKnowledgeCollections(connection);
  repository = new KnowledgeImportRepository(connection);
}, 60_000);

beforeEach(async () => {
  for (const model of Object.values(registerKnowledgeModels(connection))) {
    await model.deleteMany({ workspaceId });
  }
  objectBytes.clear();
  uploadRefs.clear();
  spaceId = await createSpace();
});

afterAll(async () => {
  if (!connection) return;
  for (const model of Object.values(registerKnowledgeModels(connection))) {
    await model.deleteMany({ workspaceId });
  }
  await connection.close();
});

describe('TEST-ING-001-BLOCK C1 import submission', () => {
  it('retrains every Source kind by creating a replacement and preserving display metadata', async () => {
    const kinds = [
      'file',
      'text',
      'url',
      'template',
      'backup',
      'api_library',
      'feishu',
      'yuque',
      'dingtalk',
      'image',
    ] as const;
    for (const kind of kinds) {
      const sourceId = id();
      const tagId = new mongoose.Types.ObjectId();
      await connection.models.KnowledgeSource.create({
        _id: new mongoose.Types.ObjectId(sourceId),
        workspaceId,
        knowledgeSpaceId: new mongoose.Types.ObjectId(spaceId),
        version: 1,
        deletedAt: null,
        createdByMemberId: context.memberId,
        updatedByMemberId: context.memberId,
        directoryId: null,
        kind,
        name: `中文来源-${kind}`,
        externalId: `external-${kind}`,
        connectorId: null,
        blobRefId: null,
        mimeType: 'text/plain',
        sizeBytes: 4,
        contentHash: 'hash',
        parseProvider: 'liteparse',
        processingStatus: 'ready',
        sourceVersion: 1,
        searchEnabled: true,
        permissionState: 'independent',
        permissionRevision: 2,
        aclSnapshotVersion: 3,
        ownershipMemberId: context.memberId,
        metadata: { chunkingConfigSnapshot: { trainingType: 'chunk' } },
        tagValues: [{ tagId, valueKey: 'cn', value: '中文标签' }],
      });
      await connection.models.KnowledgeResourcePermission.create({
        workspaceId,
        knowledgeSpaceId: new mongoose.Types.ObjectId(spaceId),
        version: 1,
        deletedAt: null,
        createdByMemberId: context.memberId,
        updatedByMemberId: context.memberId,
        resourceType: 'source',
        resourceId: new mongoose.Types.ObjectId(sourceId),
        principalType: 'member',
        principalId: context.memberId,
        permission: 'owner',
        inheritMode: 'override',
        snapshotVersion: 3,
      });
      const nextSourceId = id();
      const nextObjectId = id();
      const base = command({ key: `retrain-${kind}-${suffix}` });
      const result = await repository.retrain(
        {
          sourceId,
          expectedVersion: 1,
          command: {
            ...base,
            importKind: kind === 'image' ? 'images' : kind === 'file' ? 'files' : kind,
            sourceDrafts: [
              {
                id: nextSourceId,
                kind,
                name: `中文来源-${kind}`,
                directoryId: null,
                blobRefId: nextObjectId,
                externalId: `external-${kind}`,
                connectorId: null,
                mimeType: 'text/plain',
                sizeBytes: 4,
                contentHash: 'hash',
                parseProvider: 'liteparse',
                metadata: { importedFrom: 'retrain-test' },
                object: {
                  id: nextObjectId,
                  provider: 'minio',
                  bucket: 'kb-test',
                  objectKey: `retrain/${nextObjectId}`,
                  mimeType: 'text/plain',
                  sizeBytes: 4,
                  etag: 'etag',
                  sha256: 'hash',
                },
              },
            ],
          },
        },
        context,
      );
      expect(result.sourceIds, kind).toEqual([nextSourceId]);
      const previous = await connection.models.KnowledgeSource.findById(sourceId).lean();
      const replacement = await connection.models.KnowledgeSource.findById(nextSourceId).lean();
      expect(previous?.deletedAt, kind).toBeTruthy();
      expect(replacement, kind).toMatchObject({
        kind,
        name: `中文来源-${kind}`,
        searchEnabled: true,
        permissionState: 'independent',
        permissionRevision: 2,
        aclSnapshotVersion: 3,
      });
      expect(String(replacement?.tagValues[0]?.tagId), kind).toBe(String(tagId));
      const copiedPermission = await connection.models.KnowledgeResourcePermission.findOne({
        workspaceId,
        resourceType: 'source',
        resourceId: new mongoose.Types.ObjectId(nextSourceId),
      }).lean();
      expect(copiedPermission?.principalId, kind).toBe(context.memberId);
    }
  });

  it('writes one parent Job, N Sources, Audit and one pending Outbox in one transaction', async () => {
    const submission = await repository.submit(command({ sourceCount: 3 }), context);
    expect(submission.status).toBe('queued');
    expect(submission.sourceIds).toHaveLength(3);

    const jobs = await connection.models.KnowledgeJob.find({ workspaceId }).lean();
    const sources = await connection.models.KnowledgeSource.find({ workspaceId }).lean();
    const audits = await connection.models.KnowledgeAuditEvent.find({ workspaceId }).lean();
    const outbox = await connection.models.KnowledgeOutboxEvent.find({ workspaceId }).lean();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      kind: 'import',
      resourceType: 'space',
      status: 'queued',
    });
    expect(sources).toHaveLength(3);
    expect(sources.every((source) => source.processingStatus === 'queued')).toBe(true);
    expect(sources.every((source) => source.sourceVersion === 1 && source.version === 1)).toBe(
      true,
    );
    expect(audits).toHaveLength(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      eventType: 'import.submit',
      aggregateType: 'job',
      status: 'pending',
    });
    expect(
      await connection.models.KnowledgeJob.countDocuments({ workspaceId, kind: 'parse' }),
    ).toBe(0);
    expect(await connection.models.KnowledgeSegment.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-DOWN-004-U03/U04 replays identical key/body and rejects a mismatched body', async () => {
    const first = command();
    const one = await repository.submit(first, context);
    const replay = await repository.submit(first, context);
    expect(replay.replayed).toBe(true);
    expect(replay.parentJobId).toBe(one.parentJobId);
    expect(replay.sourceIds).toEqual(one.sourceIds);

    await expect(
      repository.submit(
        command({ key: first.idempotencyKey, body: { uploadIds: ['two'] } }),
        context,
      ),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_CONFLICT' } },
    });
  });

  it('TEST-X-S4-COMMIT-FAULT rolls back Source/Job/Audit when Outbox creation fails', async () => {
    const failing = new KnowledgeImportRepository(connection, {
      beforeOutbox() {
        throw new Error('injected-outbox-failure');
      },
    });
    await expect(failing.submit(command({ key: `idem-${suffix}-fault` }), context)).rejects.toThrow(
      'injected-outbox-failure',
    );
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
  });
});

describe('S4 import entry workflows', () => {
  it('L1-KB-CI-IMAGES-001 creates one named image Source bound to all uploads', async () => {
    const ingestion = ingestionApplication();
    const first = id();
    const second = id();
    objectBytes.set(
      `uploads/${first}/one.png`,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    objectBytes.set(
      `uploads/${second}/two.png`,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    await seedUploadRef(first, 'one.png', 'image/png');
    await seedUploadRef(second, 'two.png', 'image/png');

    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-IMAGES',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `named-images-${suffix}-001` },
      body: {
        name: '产品截图',
        uploadIds: [first, second],
      },
      context,
    });
    expect(result.status).toBe(202);

    const sources = await connection.models.KnowledgeSource.find({ workspaceId }).lean();
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      name: '产品截图',
      kind: 'image',
      blobRefId: new mongoose.Types.ObjectId(first),
      metadata: { imageCount: 2 },
    });
    expect(sources[0]?.metadata.imageBlobRefIds).toEqual([first, second]);
    const objects = await connection.models.KnowledgeObjectRef.find({
      workspaceId,
      _id: {
        $in: [new mongoose.Types.ObjectId(first), new mongoose.Types.ObjectId(second)],
      },
    }).lean();
    expect(objects).toHaveLength(2);
    expect(objects.every((object) => object.purpose === 'image')).toBe(true);
    expect(objects.every((object) => String(object.sourceId) === String(sources[0]?._id))).toBe(
      true,
    );
    const job = await connection.models.KnowledgeJob.findOne({
      workspaceId,
      kind: 'import',
    }).lean();
    expect(job).toMatchObject({ inputSnapshot: { importKind: 'images' } });
    expect(job?.inputSnapshot.sourceIds).toHaveLength(1);
  });

  it('L1-KB-CI-IMAGES-002 rejects a non-image upload in an image dataset', async () => {
    const ingestion = ingestionApplication();
    const imageUploadId = id();
    const textUploadId = id();
    objectBytes.set(`uploads/${imageUploadId}/image.png`, Buffer.from('image'));
    objectBytes.set(`uploads/${textUploadId}/note.txt`, Buffer.from('note'));
    await seedUploadRef(imageUploadId, 'image.png', 'image/png');
    await seedUploadRef(textUploadId, 'note.txt', 'text/plain');
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-IMAGES',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `mixed-images-${suffix}-001` },
        body: {
          name: '混合集合',
          uploadIds: [imageUploadId, textUploadId],
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_UNSUPPORTED_CONTENT' } },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-ING-001-U01/U02 rejects empty and cross-Space uploadRefs before writes', async () => {
    const ingestion = ingestionApplication();
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-FILES',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `empty-files-${suffix}-001` },
        body: {
          uploadIds: [],
          parseProvider: 'liteparse',
          parseConfig: {},
          chunking: { trainingType: 'chunk', chunkSettingMode: 'auto' },
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });

    const foreignUploadId = id();
    objectBytes.set(`uploads/${foreignUploadId}/foreign.txt`, Buffer.from('foreign'));
    uploadRefs.set(foreignUploadId, {
      ...uploadRef(foreignUploadId, 'foreign.txt', 'text/plain'),
      knowledgeSpaceId: id(),
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-FILES',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `foreign-files-${suffix}-1` },
        body: {
          uploadIds: [foreignUploadId],
          parseProvider: 'liteparse',
          parseConfig: {},
          chunking: { trainingType: 'chunk', chunkSettingMode: 'auto' },
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_NOT_FOUND' } },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-ING-002-U01/U02 validates text bounds and path/body Space consistency', async () => {
    const ingestion = ingestionApplication();
    const base = {
      operationId: 'API-IMPORT-TEXT' as const,
      params: { spaceId },
      query: {},
      context,
    };
    for (const [index, text] of [
      [1, ''],
      [2, 'x'.repeat(10_000_001)],
    ] as const) {
      await expect(
        ingestion.dispatch({
          ...base,
          headers: { 'idempotency-key': `text-bounds-${suffix}-000${index}` },
          body: {
            knowledgeSpaceId: spaceId,
            name: `bounds-${index}`,
            directoryId: null,
            text,
            chunking: { trainingType: 'chunk', chunkSettingMode: 'auto' },
          },
        }),
      ).rejects.toMatchObject({
        problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
      });
    }
    await expect(
      ingestion.dispatch({
        ...base,
        headers: { 'idempotency-key': `text-space-${suffix}-0001` },
        body: {
          knowledgeSpaceId: id(),
          name: 'mismatch',
          directoryId: null,
          text: 'body',
          chunking: { trainingType: 'chunk', chunkSettingMode: 'auto' },
        },
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-X-SECURITY-URL rejection never materializes Source/Job/Audit/Outbox', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: {
        urlImport: {
          async fetch() {
            throw Object.assign(new Error('private'), {
              problem: { error: { code: 'KNOWLEDGE_UNSUPPORTED_CONTENT' } },
            });
          },
        },
      },
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-URL',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `private-url-${suffix}-01` },
        body: {
          url: 'http://169.254.169.254/latest/meta-data',
          selector: 'body',
          directoryId: null,
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_UNSUPPORTED_CONTENT' } },
    });
    expect(counters.puts).toHaveLength(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-X-S4-NO-QUEUE leaves delivery in pending Outbox without enqueue', async () => {
    const queuePort = {
      enqueue: vi.fn(),
      remove: vi.fn(),
      close: vi.fn(),
    };
    const ingestion = ingestionApplication('template', {
      dependencies: { queuePort },
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-TEXT',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `no-queue-${suffix}-0001` },
        body: {
          knowledgeSpaceId: spaceId,
          name: 'No queue',
          directoryId: null,
          text: 'Outbox only',
          chunking: { trainingType: 'chunk', chunkSettingMode: 'auto' },
        },
        context,
      }),
    ).resolves.toMatchObject({ status: 202 });
    expect(queuePort.enqueue).toHaveBeenCalledTimes(0);
    const outbox = await connection.models.KnowledgeOutboxEvent.find({ workspaceId }).lean();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      status: 'pending',
      payload: expect.objectContaining({ queue: 'knowledge-import' }),
    });
  });

  it('TEST-ING-002-U03/TEST-DOWN-004-U03 replays text without a second PUT', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const input = {
      operationId: 'API-IMPORT-TEXT' as const,
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `text-replay-${suffix}-01` },
      body: {
        knowledgeSpaceId: spaceId,
        name: 'Replay note',
        directoryId: null,
        text: 'Replay me only once',
        chunking: { trainingType: 'chunk' as const, chunkSettingMode: 'auto' as const },
      },
      context,
    };
    const first = await ingestion.dispatch(input);
    const second = await ingestion.dispatch(input);
    expect(second.data).toMatchObject({ jobId: (first.data as { jobId: string }).jobId });
    expect(counters.puts).toHaveLength(1);
    expect(counters.deletes).toHaveLength(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(1);
  });

  it('TEST-DOWN-004-U03 replays URL and API library before provider/object calls', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const urlInput = {
      operationId: 'API-IMPORT-URL' as const,
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `url-replay-${suffix}-0001` },
      body: { url: 'https://example.com/docs', selector: 'body', directoryId: null },
      context,
    };
    await ingestion.dispatch(urlInput);
    await ingestion.dispatch(urlInput);
    expect(counters.urlFetches).toBe(1);
    expect(counters.puts).toHaveLength(1);

    const apiInput = {
      operationId: 'API-IMPORT-API-LIBRARY' as const,
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `api-replay-${suffix}-0001` },
      body: {
        config: {
          provider: 'custom_api',
          baseUrl: 'https://api.example.com',
          catalogPath: '/v1/file/list',
          detailPath: '/v1/file/detail',
          contentPath: '/v1/file/content',
          previewPath: '/v1/file/read',
          pageMode: 'cursor',
        },
        credentials: { provider: 'custom_api', authMode: 'none' },
        fileIds: ['file:1'],
        directoryId: null,
      },
      context,
    };
    await ingestion.dispatch(apiInput);
    await ingestion.dispatch(apiInput);
    expect(counters.customApiContent).toBe(1);
    expect(counters.puts).toHaveLength(2);
  });

  it('TEST-X-S4-FAULT compensates every earlier object when a later materialization fails', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      failMaterializeOn: 2,
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-API-LIBRARY',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `compensate-${suffix}-01` },
        body: {
          config: {
            provider: 'custom_api',
            baseUrl: 'https://api.example.com',
            catalogPath: '/v1/file/list',
            detailPath: '/v1/file/detail',
            contentPath: '/v1/file/content',
            previewPath: '/v1/file/read',
            pageMode: 'none',
          },
          credentials: { provider: 'custom_api', authMode: 'none' },
          fileIds: ['file:1', 'file:2'],
          directoryId: null,
        },
        context,
      }),
    ).rejects.toThrow('injected-materialization-failure');
    expect(counters.puts).toHaveLength(1);
    expect(counters.deletes).toEqual(counters.puts);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-DOWN-004-U05 returns quota failure before file drafts or object writes', async () => {
    const uploadId = id();
    objectBytes.set(`uploads/${uploadId}/quota.txt`, Buffer.from('quota'));
    uploadRefs.set(uploadId, uploadRef(uploadId, 'quota.txt', 'text/plain'));
    const counters = newCounters();
    const quotaGate = {
      async check() {
        throw Object.assign(new Error('quota'), {
          problem: { error: { code: 'KNOWLEDGE_QUOTA_EXCEEDED' } },
        });
      },
    };
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: { quotaGate },
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-FILES',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `quota-${suffix}-000001` },
        body: {
          uploadIds: [uploadId],
          parseProvider: 'liteparse',
          parseConfig: {},
          chunking: { trainingType: 'chunk', chunkSettingMode: 'auto' },
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_QUOTA_EXCEEDED' } },
    });
    expect(counters.puts).toHaveLength(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-DOWN-004-U01 blocks API catalog without read scope before provider access', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-API-CATALOG',
        params: { spaceId },
        query: {},
        headers: {},
        body: {
          config: {
            provider: 'custom_api',
            baseUrl: 'https://api.example.com',
            catalogPath: '/v1/file/list',
            detailPath: '/v1/file/detail',
            contentPath: '/v1/file/content',
            previewPath: '/v1/file/read',
            pageMode: 'none',
          },
          credentials: { provider: 'custom_api', authMode: 'none' },
          parentId: '',
        },
        context: { ...context, scopes: ['knowledge:write'] },
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
    });
    expect(counters.customApiCatalog).toBe(0);
  });

  it('TEST-X-TENANT-GUARD blocks an inaccessible target Space before provider writes', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: {
        access: {
          async assertPermission() {
            throw Object.assign(new Error('space hidden'), {
              problem: { error: { code: 'KNOWLEDGE_NOT_FOUND' } },
            });
          },
        } as never,
      },
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-API-CATALOG',
        params: { spaceId },
        query: {},
        headers: {},
        body: {
          config: {
            provider: 'custom_api',
            baseUrl: 'https://api.example.com',
            catalogPath: '/v1/file/list',
            detailPath: '/v1/file/detail',
            contentPath: '/v1/file/content',
            previewPath: '/v1/file/read',
            pageMode: 'none',
          },
          credentials: { provider: 'custom_api', authMode: 'none' },
          parentId: '',
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_NOT_FOUND' } },
    });
    expect(counters.customApiCatalog).toBe(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('S4-R2-05 replays sync before quota while a new sync key remains quota-gated', async () => {
    const connectorId = id();
    const replayJob = {
      jobId: id(),
      workspaceId,
      knowledgeSpaceId: spaceId,
      kind: 'sync',
      status: 'queued',
      priority: 5,
      attempts: 0,
      maxAttempts: 3,
      progress: { stage: 'queued', completed: 0, total: 1, percent: 0 },
      steps: [],
      error: null,
      result: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const connector = {
      id: connectorId,
      workspaceId,
      knowledgeSpaceId: spaceId,
      provider: 'feishu',
      name: 'Replay connector',
      status: 'syncing',
      syncEnabled: true,
      syncIntervalMinutes: 60,
      nextSyncAt: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      cursorVersion: 1,
      version: 2,
      config: { provider: 'feishu', folderToken: 'folder' },
      credentialMetadata: {
        provider: 'feishu',
        schemaVersion: 1,
        keyVersion: 1,
        configured: true,
        redactedFields: ['appSecret'],
      },
    };
    let quotaChecks = 0;
    let markCalls = 0;
    const existingKey = `sync-existing-${suffix}-01`;
    const connectors = {
      async get() {
        return connector;
      },
      async preflightSync(
        _connectorId: string,
        command: { requestHash: string; idempotencyKey: string },
      ) {
        return command.idempotencyKey === existingKey ? replayJob : null;
      },
      async markSyncing() {
        markCalls += 1;
        throw new Error('markSyncing must not run for replay');
      },
    };
    const ingestion = ingestionApplication('template', {
      dependencies: {
        connectors: connectors as never,
        quotaGate: {
          async check() {
            quotaChecks += 1;
            throw Object.assign(new Error('quota'), {
              problem: { error: { code: 'KNOWLEDGE_QUOTA_EXCEEDED' } },
            });
          },
        },
      },
    });
    const baseInput = {
      operationId: 'API-CONNECTOR-SYNC' as const,
      params: { connectorId },
      query: {},
      body: { full: false },
      context,
    };
    await expect(
      ingestion.dispatch({
        ...baseInput,
        headers: { 'idempotency-key': existingKey },
      }),
    ).resolves.toMatchObject({ status: 202, data: { jobId: replayJob.jobId } });
    expect(quotaChecks).toBe(0);
    expect(markCalls).toBe(0);
    await expect(
      ingestion.dispatch({
        ...baseInput,
        headers: { 'idempotency-key': `sync-new-${suffix}-000001` },
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_QUOTA_EXCEEDED' } },
    });
    expect(quotaChecks).toBe(1);
    expect(markCalls).toBe(0);
  });

  it('S4-R2-06 rejects duplicate API library fileIds before provider or object writes', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-API-LIBRARY',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `duplicate-api-${suffix}-01` },
        body: {
          config: {
            provider: 'custom_api',
            baseUrl: 'https://api.example.com',
            catalogPath: '/v1/file/list',
            detailPath: '/v1/file/detail',
            contentPath: '/v1/file/content',
            previewPath: '/v1/file/read',
            pageMode: 'none',
          },
          credentials: { provider: 'custom_api', authMode: 'none' },
          fileIds: ['file:1', 'file:1'],
          directoryId: null,
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: {
        error: {
          code: 'KNOWLEDGE_VALIDATION_FAILED',
          details: { field: 'fileIds' },
        },
      },
    });
    expect(counters.customApiContent).toBe(0);
    expect(counters.puts).toHaveLength(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('L1-B09-ING-006-P02 expands an explicitly selected API directory into its subtree only', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: {
        customApi: {
          async catalog(input) {
            counters.customApiCatalog += 1;
            if (input.parentId === 'folder:eng') {
              return {
                provider: 'custom',
                items: [
                  { id: 'file:a', name: 'A', type: 'document' },
                  { id: 'file:b', name: 'B', type: 'document' },
                ],
              };
            }
            return {
              provider: 'custom',
              items: [{ id: 'folder:eng', name: 'Engineering', type: 'directory' }],
            };
          },
          async detail(input) {
            return input.fileIds.map((fileId) => ({
              fileId,
              name: fileId === 'folder:eng' ? 'Engineering' : fileId,
              mimeType: 'text/plain',
            }));
          },
          async content(input) {
            counters.customApiContent += 1;
            return input.fileIds.map((externalId) => ({
              externalId,
              title: externalId,
              mimeType: 'text/plain',
              bytes: Buffer.from(`content:${externalId}`),
            }));
          },
          async preview(input) {
            return input.fileIds.map((fileId) => ({
              fileId,
              mimeType: 'text/plain',
              previewText: `preview:${fileId}`,
            }));
          },
        },
      },
    });
    const apiConfig = {
      provider: 'custom_api',
      baseUrl: 'https://api.example.com',
      catalogPath: '/v1/file/list',
      detailPath: '/v1/file/detail',
      contentPath: '/v1/file/content',
      previewPath: '/v1/file/read',
      pageMode: 'none',
    };

    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-API-LIBRARY',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `api-directory-${suffix}-01` },
      body: {
        config: apiConfig,
        credentials: { provider: 'custom_api', authMode: 'none' },
        fileIds: ['folder:eng'],
        directoryId: null,
      },
      context,
    });

    expect(result.status).toBe(202);
    const sources = await connection.models.KnowledgeSource.find({
      workspaceId,
      deletedAt: null,
    })
      .sort({ externalId: 1 })
      .lean();
    expect(sources.map((source) => source.externalId)).toEqual(['file:a', 'file:b']);
    expect(sources.map((source) => source.externalId)).not.toContain('file:outside');
    expect(sources.map((source) => source.externalId)).not.toContain('folder:eng');
  });

  it('L1-B09-API-002-A01/S01 exposes read-only catalog/detail/content/preview without business writes', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const readContext = { ...context, scopes: ['knowledge:read'] };
    const apiConfig = {
      provider: 'custom_api',
      baseUrl: 'https://api.example.com',
      catalogPath: '/v1/file/list',
      detailPath: '/v1/file/detail',
      contentPath: '/v1/file/content',
      previewPath: '/v1/file/read',
      pageMode: 'none',
    };
    const common = {
      params: { spaceId },
      query: {},
      headers: {},
      context: readContext,
    };

    const catalog = await ingestion.dispatch({
      ...common,
      operationId: 'API-IMPORT-API-CATALOG',
      body: {
        config: apiConfig,
        credentials: { provider: 'custom_api', authMode: 'none' },
        parentId: 'folder:eng',
      },
    });
    expect(catalog.status).toBe(200);

    for (const operationId of [
      'API-IMPORT-API-DETAIL',
      'API-IMPORT-API-CONTENT',
      'API-IMPORT-API-PREVIEW',
    ]) {
      const result = await ingestion.dispatch({
        ...common,
        operationId: operationId as never,
        body: {
          config: apiConfig,
          credentials: { provider: 'custom_api', authMode: 'none' },
          fileIds: ['file:1'],
        },
      });
      expect(result.status, operationId).toBe(200);
    }

    expect(counters.customApiCatalog).toBe(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(counters.puts).toHaveLength(0);
  });

  it('L1-B09-ING-007-S01/C01 propagates a confirmed remote deletion through one idempotent delete job', async () => {
    const connectorRepository = new KnowledgeConnectorRepository(
      connection,
      new KnowledgeCredentialCipher('b'.repeat(32)),
    );
    const connected = await connectorRepository.connect(
      spaceId,
      {
        provider: 'feishu',
        name: 'B09 delete propagation',
        credentials: {
          provider: 'feishu',
          appId: 'safe-app-id',
          appSecret: 'safe-app-secret',
        },
        config: { provider: 'feishu', folderToken: 'safe-folder' },
        syncEnabled: true,
        syncIntervalMinutes: 60,
      },
      context,
    );
    const sync = await connectorRepository.markSyncing(
      connected.id,
      {
        full: true,
        requestHash: `b09-delete-${suffix}`,
        idempotencyKey: `sync-b09-delete-${suffix}`,
      },
      context,
    );
    const keepSourceId = new mongoose.Types.ObjectId();
    const deletedSourceId = new mongoose.Types.ObjectId();
    const sourceBase = {
      workspaceId,
      knowledgeSpaceId: new mongoose.Types.ObjectId(spaceId),
      version: 1,
      deletedAt: null,
      createdByMemberId: context.memberId,
      updatedByMemberId: context.memberId,
      directoryId: null,
      kind: 'feishu',
      connectorId: new mongoose.Types.ObjectId(connected.id),
      blobRefId: null,
      originalUrl: null,
      mimeType: 'text/markdown',
      sizeBytes: 4,
      contentHash: 'hash',
      parseProvider: 'liteparse',
      processingStatus: 'ready',
      sourceVersion: 1,
      searchEnabled: true,
      permissionState: 'inherited',
      permissionRevision: 0,
      ownershipMemberId: context.memberId,
      metadata: {},
      tagValues: [],
    };
    await connection.models.KnowledgeSource.create([
      {
        ...sourceBase,
        _id: keepSourceId,
        name: 'Keep',
        externalId: 'feishu:docx:keep',
      },
      {
        ...sourceBase,
        _id: deletedSourceId,
        name: 'Delete',
        externalId: 'feishu:docx:delete',
      },
    ]);

    const applyInput = {
      connectorId: connected.id,
      knowledgeSpaceId: spaceId,
      externalRootId: 'safe-folder',
      provider: 'feishu' as const,
      syncRunId: sync.job.jobId,
      expectedCursorVersion: sync.connector.cursorVersion,
      changeSetHash: `b09-change-${suffix}`,
      cursor: { page: null },
      fullTraversalCompleted: true,
      sources: [
        {
          createdObjectKey: null,
          source: {
            id: String(keepSourceId),
            kind: 'feishu' as const,
            name: 'Keep renamed',
            directoryId: null,
            blobRefId: null,
            externalId: 'feishu:docx:keep',
            connectorId: connected.id,
            mimeType: 'text/markdown',
            sizeBytes: 11,
            contentHash: 'keep-new-hash',
            parseProvider: 'liteparse' as const,
            metadata: {},
            replaceSourceId: String(keepSourceId),
            replaceSourceVersion: 1,
          },
        },
      ],
    };
    await repository.applyConnectorChangeSet(applyInput, context);

    const renamed = await connection.models.KnowledgeSource.findById(keepSourceId).lean();
    expect(renamed).toMatchObject({
      externalId: 'feishu:docx:keep',
      name: 'Keep renamed',
      sourceVersion: 2,
    });
    const deleteJobs = await connection.models.KnowledgeJob.find({
      workspaceId,
      kind: 'delete',
      'inputSnapshot.sourceIds': String(deletedSourceId),
    }).lean();
    expect(deleteJobs).toHaveLength(1);
    expect(deleteJobs[0]?.status).toBe('queued');
    expect(
      await connection.models.KnowledgeSource.countDocuments({
        workspaceId,
        _id: deletedSourceId,
        deletedAt: null,
      }),
    ).toBe(1);

    await repository.applyConnectorChangeSet(applyInput, context);
    expect(
      await connection.models.KnowledgeJob.countDocuments({
        workspaceId,
        kind: 'delete',
        'inputSnapshot.sourceIds': String(deletedSourceId),
      }),
    ).toBe(1);
  });

  it('TEST-ING-007-BLOCK imports selected connector documents through Mongo C1', async () => {
    const connectorId = id();
    const connector = {
      id: connectorId,
      workspaceId,
      knowledgeSpaceId: spaceId,
      provider: 'feishu',
      name: 'Feishu fixture',
      status: 'active',
      syncEnabled: true,
      syncIntervalMinutes: 60,
      nextSyncAt: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      cursorVersion: 1,
      version: 1,
      config: { provider: 'feishu', folderToken: 'folder' },
      credentialMetadata: {
        provider: 'feishu',
        schemaVersion: 1,
        keyVersion: 1,
        configured: true,
        redactedFields: ['appSecret'],
      },
    };
    const providers = {
      feishu: {
        async catalog() {
          return {
            provider: 'feishu' as const,
            items: [{ id: 'doc:1', name: 'Selected Feishu doc', type: 'document' as const }],
          };
        },
        async content(input: { externalIds: readonly string[] }) {
          return input.externalIds.map((externalId) => ({
            externalId,
            title: `Selected ${externalId}`,
            mimeType: 'text/markdown',
            bytes: Buffer.from(`# ${externalId}`),
          }));
        },
      },
    };
    const ingestion = ingestionApplication('template', {
      dependencies: {
        connectors: {
          async findByProvider() {
            return connector;
          },
          async decryptCredentials() {
            return { provider: 'feishu', appId: 'app', appSecret: 'secret' };
          },
        } as never,
        providers: providers as never,
      },
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-CONNECTOR-IMPORT',
        params: { spaceId, provider: 'feishu' },
        query: {},
        headers: { 'idempotency-key': `connector-import-${suffix}-01` },
        body: {
          externalIds: ['doc:1'],
          directoryId: null,
        },
        context,
      }),
    ).resolves.toMatchObject({ status: 202 });
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(1);
    expect(
      await connection.models.KnowledgeJob.countDocuments({ workspaceId, kind: 'parse' }),
    ).toBe(0);
  });

  it('TEST-ING-003-BLOCK/TEST-ING-006-BLOCK submits URL and API imports without parsing', async () => {
    const ingestion = ingestionApplication();
    const url = await ingestion.dispatch({
      operationId: 'API-IMPORT-URL',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `url-${suffix}-00000001` },
      body: {
        url: 'https://example.com/docs',
        selector: 'main',
        directoryId: null,
      },
      context,
    });
    expect(url.status).toBe(202);
    const api = await ingestion.dispatch({
      operationId: 'API-IMPORT-API-LIBRARY',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `api-${suffix}-00000001` },
      body: {
        config: {
          provider: 'custom_api',
          baseUrl: 'https://example.com',
          catalogPath: '/v1/file/list',
          detailPath: '/v1/file/detail',
          contentPath: '/v1/file/content',
          previewPath: '/v1/file/read',
          pageMode: 'cursor',
        },
        credentials: { provider: 'custom_api', authMode: 'none' },
        fileIds: ['file:1'],
        directoryId: null,
      },
      context,
    });
    expect(api.status).toBe(202);
    expect(
      await connection.models.KnowledgeJob.countDocuments({ workspaceId, kind: 'import' }),
    ).toBe(2);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(2);
    expect(
      await connection.models.KnowledgeJob.countDocuments({ workspaceId, kind: 'parse' }),
    ).toBe(0);
  });

  it('TEST-ING-004-BLOCK/TEST-ING-005-U02/TEST-X-S4-BACKUP-DRYRUN keeps dry-run free of Source/Audit/Outbox', async () => {
    const templateUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${templateUpload}/template.csv`,
      Buffer.from('q,a\nTemplate question,Template answer\n'),
    );
    uploadRefs.set(templateUpload, uploadRef(templateUpload, 'template.csv', 'text/csv'));
    const template = ingestionApplication('template');
    const templateResult = await template.dispatch({
      operationId: 'API-IMPORT-TEMPLATE',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `template-${suffix}-0001` },
      body: { uploadId: templateUpload, directoryId: null },
      context,
    });
    expect(templateResult.status).toBe(202);

    const backupUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${backupUpload}/backup.csv`,
      Buffer.from('q,a,index,metadata,schemaVersion\nBackup question,Backup answer,,"{}",1\n'),
    );
    uploadRefs.set(backupUpload, uploadRef(backupUpload, 'backup.csv', 'text/csv'));
    const backup = ingestionApplication('backup');
    const before = await connection.models.KnowledgeSource.countDocuments({ workspaceId });
    const beforeAudit = await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId });
    const beforeOutbox = await connection.models.KnowledgeOutboxEvent.countDocuments({
      workspaceId,
    });
    const dryRun = await backup.dispatch({
      operationId: 'API-IMPORT-BACKUP',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `backup-${suffix}-0001` },
      body: {
        uploadId: backupUpload,
        directoryId: null,
        dryRun: true,
        conflictStrategy: 'fail',
      },
      context,
    });
    expect(dryRun.status).toBe(202);
    expect((dryRun.data as { status: string; result: { dryRun: boolean } }).status).toBe(
      'succeeded',
    );
    expect((dryRun.data as { result: { dryRun: boolean } }).result.dryRun).toBe(true);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(before);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(
      beforeAudit,
    );
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(
      beforeOutbox,
    );
  });

  it('L1-B08-ING-004-P01/S01 uses the real CSV parser and preserves duplicate questions through submission', async () => {
    const templateUpload = new mongoose.Types.ObjectId().toString();
    const bytes = Buffer.from(
      '\ufeffq,a,index,index,metadata\r\n' +
        'Same,One,first,second,"{""source"":""csv""}"\r\n' +
        'Same,Two,third,fourth,"{""source"":""csv""}"\r\n',
    );
    objectBytes.set(`uploads/${templateUpload}/template.csv`, bytes);
    uploadRefs.set(templateUpload, uploadRef(templateUpload, 'template.csv', 'text/csv'));
    const beforeSources = await connection.models.KnowledgeSource.countDocuments({ workspaceId });
    const ingestion = ingestionApplication('template', {
      dependencies: {
        templateParser: { parse: parseImportTemplate },
      },
    });

    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-TEMPLATE',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `template-real-${suffix}-0001` },
      body: { uploadId: templateUpload, directoryId: null },
      context,
    });

    expect(result.status).toBe(202);
    const sources = await connection.models.KnowledgeSource.find({ workspaceId }).lean();
    expect(sources).toHaveLength(beforeSources + 1);
    expect(sources.at(-1)?.metadata).toMatchObject({ rowCount: 2, importKind: 'template' });
    expect(
      await connection.models.KnowledgeJob.countDocuments({ workspaceId, kind: 'import' }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await connection.models.KnowledgeOutboxEvent.countDocuments({
        workspaceId,
        eventType: 'import.submit',
      }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('L1-B08-ING-005-P01 accepts FastGPT q,a backup content and records a recoverable plan', async () => {
    const backupUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${backupUpload}/backup.csv`,
      Buffer.from('\ufeffq,a\r\nBackup question,Backup answer\r\n'),
    );
    uploadRefs.set(backupUpload, uploadRef(backupUpload, 'backup.csv', 'text/csv'));
    const ingestion = ingestionApplication('backup', {
      dependencies: {
        templateParser: { parse: parseImportTemplate },
      },
    });

    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-BACKUP',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `backup-q-a-${suffix}-0001` },
      body: {
        uploadId: backupUpload,
        directoryId: null,
        dryRun: true,
        conflictStrategy: 'fail',
      },
      context,
    });

    expect(result.status).toBe(202);
    expect((result.data as { status: string }).status).toBe('succeeded');
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
  });

  it('L1-B08-ING-004-A01 rejects cross-Space and incomplete template uploads before writes', async () => {
    const crossSpaceUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${crossSpaceUpload}/cross.csv`,
      Buffer.from('q,a\nCross question,Cross answer\n'),
    );
    uploadRefs.set(crossSpaceUpload, {
      ...uploadRef(crossSpaceUpload, 'cross.csv', 'text/csv'),
      knowledgeSpaceId: new mongoose.Types.ObjectId().toString(),
    });
    const incompleteUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${incompleteUpload}/incomplete.csv`,
      Buffer.from('q,a\nIncomplete,Upload\n'),
    );
    uploadRefs.set(incompleteUpload, {
      ...uploadRef(incompleteUpload, 'incomplete.csv', 'text/csv'),
      uploadStatus: 'uploading',
    });
    const ingestion = ingestionApplication('template');

    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-TEMPLATE',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `template-cross-${suffix}-0001` },
        body: { uploadId: crossSpaceUpload, directoryId: null },
        context,
      }),
    ).rejects.toMatchObject({ problem: { error: { code: 'KNOWLEDGE_NOT_FOUND' } } });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-TEMPLATE',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `template-incomplete-${suffix}-0001` },
        body: { uploadId: incompleteUpload, directoryId: null },
        context,
      }),
    ).rejects.toMatchObject({ problem: { error: { code: 'KNOWLEDGE_NOT_FOUND' } } });

    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('L1-B08-ING-004/005-UI01 previews template and backup rows without business writes', async () => {
    const templateUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${templateUpload}/preview.csv`,
      Buffer.from('q,a,index,metadata\nPreview question,,preview-index,"{}"\n'),
    );
    uploadRefs.set(templateUpload, uploadRef(templateUpload, 'preview.csv', 'text/csv'));
    const backupUpload = new mongoose.Types.ObjectId().toString();
    objectBytes.set(
      `uploads/${backupUpload}/preview-backup.csv`,
      Buffer.from('q,a\nBackup preview,Backup answer\n'),
    );
    uploadRefs.set(backupUpload, uploadRef(backupUpload, 'preview-backup.csv', 'text/csv'));
    const ingestion = ingestionApplication('template', {
      dependencies: { templateParser: { parse: parseImportTemplate } },
    });

    const template = await ingestion.dispatch({
      operationId: 'API-IMPORT-TEMPLATE',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `template-preview-${suffix}-0001` },
      body: { uploadId: templateUpload, directoryId: null, previewOnly: true },
      context,
    });
    const backup = await ingestion.dispatch({
      operationId: 'API-IMPORT-BACKUP',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `backup-preview-${suffix}-0001` },
      body: {
        uploadId: backupUpload,
        directoryId: null,
        previewOnly: true,
        conflictStrategy: 'fail',
      },
      context,
    });

    expect(template).toMatchObject({
      status: 200,
      data: { rowCount: 1, rows: [{ question: 'Preview question', answer: '' }] },
    });
    expect(backup).toMatchObject({
      status: 200,
      data: { rowCount: 1, rows: [{ question: 'Backup preview', answer: 'Backup answer' }] },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('TEST-ING-005-U03 overwrite stores the real source version in the parent Job snapshot', async () => {
    const makeBackupUpload = () => {
      const id = new mongoose.Types.ObjectId().toString();
      objectBytes.set(
        `uploads/${id}/backup.csv`,
        Buffer.from('q,a,index,metadata,schemaVersion\nBackup question,Backup answer,,"{}",1\n'),
      );
      uploadRefs.set(id, uploadRef(id, 'backup.csv', 'text/csv'));
      return id;
    };
    const backupUpload = makeBackupUpload();
    const backup = ingestionApplication('backup');
    const first = await backup.dispatch({
      operationId: 'API-IMPORT-BACKUP',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `backup-overwrite-${suffix}-01` },
      body: {
        uploadId: backupUpload,
        directoryId: null,
        dryRun: false,
        conflictStrategy: 'fail',
      },
      context,
    });
    const firstSource = await connection.models.KnowledgeSource.findOne({ workspaceId }).lean();
    expect(firstSource).not.toBeNull();
    expect(firstSource?.sourceVersion).toBe(1);

    const overwriteUpload = makeBackupUpload();
    const overwrite = await backup.dispatch({
      operationId: 'API-IMPORT-BACKUP',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `backup-overwrite-${suffix}-02` },
      body: {
        uploadId: overwriteUpload,
        directoryId: null,
        dryRun: false,
        conflictStrategy: 'overwrite',
      },
      context,
    });
    const overwritten = await connection.models.KnowledgeSource.findById(firstSource!._id).lean();
    expect(overwritten).toMatchObject({ sourceVersion: 2, version: 2 });
    const job = await connection.models.KnowledgeJob.findById(
      (overwrite.data as { jobId: string }).jobId,
    ).lean();
    expect(job?.inputSnapshot.sourceVersions).toMatchObject({
      [String(firstSource!._id)]: 2,
    });
    expect(first.status).toBe(202);

    const concurrentUploadA = makeBackupUpload();
    const concurrentUploadB = makeBackupUpload();
    const concurrent = await Promise.allSettled([
      backup.dispatch({
        operationId: 'API-IMPORT-BACKUP',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `backup-overwrite-${suffix}-03` },
        body: {
          uploadId: concurrentUploadA,
          directoryId: null,
          dryRun: false,
          conflictStrategy: 'overwrite',
        },
        context,
      }),
      backup.dispatch({
        operationId: 'API-IMPORT-BACKUP',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `backup-overwrite-${suffix}-04` },
        body: {
          uploadId: concurrentUploadB,
          directoryId: null,
          dryRun: false,
          conflictStrategy: 'overwrite',
        },
        context,
      }),
    ]);
    expect(concurrent.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(concurrent.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    expect(await connection.models.KnowledgeSource.findById(firstSource!._id).lean()).toMatchObject(
      { version: 3, sourceVersion: 3 },
    );
  });

  it('L1-B05-ING-002-P01/S01 preserves raw text hash, Source, Job, Outbox, and audit facts', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const text = ['# 人工文本验收', '', '第一行中文 English', '第二行保持换行', 'emoji 🙌🚀'].join(
      '\n',
    );
    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-TEXT',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `b05-text-preserve-${suffix}-01` },
      body: {
        knowledgeSpaceId: spaceId,
        name: `B05 原文 ${suffix}.md`,
        directoryId: null,
        text,
        chunking: {
          trainingType: 'chunk',
          chunkSettingMode: 'custom',
          chunkSplitMode: 'paragraph',
          chunkSize: 512,
        },
      },
      context,
    });
    expect(result.status).toBe(202);
    expect(counters.puts).toHaveLength(1);
    const objectKey = counters.puts[0]!;
    expect(Buffer.from(objectBytes.get(objectKey) ?? new Uint8Array()).toString('utf8')).toBe(text);

    const source = await connection.models.KnowledgeSource.findOne({ workspaceId }).lean();
    expect(source).not.toBeNull();
    expect(source).toMatchObject({
      name: `B05 原文 ${suffix}.md`,
      kind: 'text',
      contentHash: sha256Of(text),
      sourceVersion: 1,
    });
    const objectRef = await connection.models.KnowledgeObjectRef.findById(source!.blobRefId).lean();
    expect(objectRef).toMatchObject({
      workspaceId,
      sourceId: source!._id,
      purpose: 'source',
      sha256: sha256Of(text),
      sizeBytes: Buffer.byteLength(text, 'utf8'),
      state: 'active',
    });

    const job = await connection.models.KnowledgeJob.findById(
      (result.data as { jobId: string }).jobId,
    ).lean();
    expect(job).toMatchObject({
      kind: 'import',
      resourceType: 'space',
      inputSnapshot: {
        importKind: 'text',
        chunkingConfigSnapshot: {
          trainingType: 'chunk',
          chunkSettingMode: 'custom',
          chunkSplitMode: 'paragraph',
          chunkSize: 512,
        },
      },
    });
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(1);
    expect(
      await connection.models.KnowledgeAuditEvent.countDocuments({
        workspaceId,
        resourceType: 'job',
        resourceId: (result.data as { jobId: string }).jobId,
      }),
    ).toBe(1);
  });

  it('L1-B05-ING-002-N01/C01 rejects invalid chunking and distinguishes content/name/idempotency cases', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const base = {
      operationId: 'API-IMPORT-TEXT' as const,
      params: { spaceId },
      query: {},
      context,
    };
    const invalid = await ingestion
      .dispatch({
        ...base,
        headers: { 'idempotency-key': `b05-text-invalid-${suffix}-01` },
        body: {
          knowledgeSpaceId: spaceId,
          name: 'invalid',
          directoryId: null,
          text: 'body',
          chunking: {
            trainingType: 'chunk',
            chunkSettingMode: 'custom',
            chunkSplitMode: 'paragraph',
            chunkSize: 1,
            paragraphChunkMinSize: 2048,
          },
        },
      })
      .catch((error) => error);
    expect(invalid).toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);

    const firstBody = {
      knowledgeSpaceId: spaceId,
      name: '同名内容 A',
      directoryId: null,
      text: '相同内容 kept exactly',
      chunking: { trainingType: 'chunk' as const, chunkSettingMode: 'auto' as const },
    };
    const firstKey = `b05-text-idem-${suffix}-0001`;
    const first = await ingestion.dispatch({
      ...base,
      headers: { 'idempotency-key': firstKey },
      body: firstBody,
    });
    const replay = await ingestion.dispatch({
      ...base,
      headers: { 'idempotency-key': firstKey },
      body: firstBody,
    });
    expect((replay.data as { jobId: string }).jobId).toBe((first.data as { jobId: string }).jobId);

    const sameContent = await ingestion.dispatch({
      ...base,
      headers: { 'idempotency-key': `b05-text-idem-${suffix}-0002` },
      body: { ...firstBody, name: '同名内容 B' },
    });
    expect((sameContent.data as { jobId: string }).jobId).not.toBe(
      (first.data as { jobId: string }).jobId,
    );
    const conflict = await ingestion
      .dispatch({
        ...base,
        headers: { 'idempotency-key': firstKey },
        body: { ...firstBody, text: 'different body' },
      })
      .catch((error) => error);
    expect(conflict).toMatchObject({ problem: { error: { code: 'KNOWLEDGE_CONFLICT' } } });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(2);
    expect(counters.puts).toHaveLength(2);
  });

  it('L1-B05-ING-002-UI01 returns deterministic text preview without persistence', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const text = '第一段\n\n第二段';
    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-TEXT',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `b05-text-preview-${suffix}-01` },
      body: {
        knowledgeSpaceId: spaceId,
        name: 'B05 Preview.md',
        directoryId: null,
        text,
        dryRun: true,
        chunking: {
          trainingType: 'chunk',
          chunkSettingMode: 'custom',
          chunkSplitMode: 'paragraph',
          chunkSize: 512,
        },
      },
      context,
    });
    expect(result).toMatchObject({
      status: 200,
      data: {
        name: 'B05 Preview.md',
        totalChunks: 1,
        chunks: [
          { index: 0, text: expect.stringContaining('第一段'), contentHash: expect.any(String) },
        ],
        truncated: false,
      },
    });
    expect(counters.puts).toHaveLength(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('L1-B05-ING-002-F01 rolls back Source, Job, audit, and Outbox on transaction failure', async () => {
    const failing = new KnowledgeImportRepository(connection, {
      beforeOutbox() {
        throw new Error('b05-injected-outbox-failure');
      },
    });
    await expect(
      failing.submit(
        command({
          key: `b05-text-rollback-${suffix}-01`,
          body: { text: 'rollback me' },
        }),
        context,
      ),
    ).rejects.toThrow('b05-injected-outbox-failure');
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });
});

describe('L1-B10 ING-003 single-page URL import lifecycle', () => {
  const chunking = {
    trainingType: 'chunk' as const,
    chunkSettingMode: 'custom' as const,
    chunkSplitMode: 'paragraph' as const,
    chunkSize: 512,
  };
  const pageHtml = [
    '<!doctype html>',
    '<html>',
    '  <head><title>B10 fixture title</title></head>',
    '  <body>',
    '    <main id="article"><h1>B10 selected heading</h1><p>B10 selected body</p></main>',
    '    <aside>B10 outside content</aside>',
    '  </body>',
    '</html>',
  ].join('');

  it('L1-B10-ING-003-P01/S01 returns real URL text/chunk preview without business writes', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: {
        urlImport: {
          async fetch(input) {
            counters.urlFetches += 1;
            return {
              finalUrl: input.url,
              safeUrl: input.url,
              urlHash: requestHashOf(input.url),
              title: 'B10 fixture title',
              contentType: 'text/html; charset=utf-8',
              bytes: Buffer.from(pageHtml),
              selector: 'main#article',
              markdown: '# B10 selected heading\n\nB10 selected body',
              contentHash: sha256Of('# B10 selected heading\n\nB10 selected body'),
            };
          },
        },
      },
    });

    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-URL',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `b10-url-preview-${suffix}-01` },
      body: {
        url: 'https://public.example.test/docs',
        selector: 'main#article',
        directoryId: null,
        dryRun: true,
        chunking,
      },
      context,
    });

    expect(result).toMatchObject({
      status: 200,
      data: {
        title: 'B10 fixture title',
        safeUrl: 'https://public.example.test/docs',
        selector: 'main#article',
        contentHash: expect.stringMatching(/^(sha256:)?[a-f0-9]{64}$/),
        totalChunks: expect.any(Number),
        chunks: expect.any(Array),
        truncated: expect.any(Boolean),
      },
    });
    expect(counters.urlFetches).toBe(1);
    expect(counters.puts).toHaveLength(0);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(0);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(0);
  });

  it('L1-B10-ING-003-P02/S02 persists one URL Source, selector and one import Job', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: {
        urlImport: {
          async fetch(input) {
            counters.urlFetches += 1;
            return {
              finalUrl: `${input.url}?private=query#fragment`,
              safeUrl: input.url,
              urlHash: requestHashOf(input.url),
              title: 'B10 fixture title',
              contentType: 'text/html; charset=utf-8',
              bytes: Buffer.from(pageHtml),
            };
          },
        },
      },
    });

    const result = await ingestion.dispatch({
      operationId: 'API-IMPORT-URL',
      params: { spaceId },
      query: {},
      headers: { 'idempotency-key': `b10-url-confirm-${suffix}-01` },
      body: {
        url: 'https://public.example.test/docs',
        selector: 'main#article',
        directoryId: null,
      },
      context,
    });

    expect(result.status).toBe(202);
    expect(counters.urlFetches).toBe(1);
    expect(counters.puts).toHaveLength(1);
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeAuditEvent.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeOutboxEvent.countDocuments({ workspaceId })).toBe(1);
    expect(await connection.models.KnowledgeSegment.countDocuments({ workspaceId })).toBe(0);

    const source = await connection.models.KnowledgeSource.findOne({ workspaceId }).lean();
    expect(source).toMatchObject({
      kind: 'url',
      metadata: {
        originalUrl: 'https://public.example.test/docs',
        selector: 'main#article',
        urlHash: requestHashOf('https://public.example.test/docs'),
      },
    });
    expect(JSON.stringify(source)).not.toContain('private=query');
  });

  it('L1-B10-ING-003-C02/C03 treats selector changes as a conflict and different keys as independent Sources', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', { counters });
    const key = `b10-url-idem-${suffix}-01`;
    const base = {
      operationId: 'API-IMPORT-URL' as const,
      params: { spaceId },
      query: {},
      context,
    };

    const first = await ingestion.dispatch({
      ...base,
      headers: { 'idempotency-key': key },
      body: {
        url: 'https://public.example.test/docs',
        selector: 'main',
        directoryId: null,
      },
    });
    const replay = await ingestion.dispatch({
      ...base,
      headers: { 'idempotency-key': key },
      body: {
        url: 'https://public.example.test/docs',
        selector: 'main',
        directoryId: null,
      },
    });
    expect((replay.data as { jobId: string }).jobId).toBe((first.data as { jobId: string }).jobId);
    expect(counters.urlFetches).toBe(1);

    await expect(
      ingestion.dispatch({
        ...base,
        headers: { 'idempotency-key': key },
        body: {
          url: 'https://public.example.test/docs',
          selector: 'article',
          directoryId: null,
        },
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_CONFLICT' } },
    });

    await ingestion.dispatch({
      ...base,
      headers: { 'idempotency-key': `b10-url-independent-${suffix}-02` },
      body: {
        url: 'https://public.example.test/docs',
        selector: 'main',
        directoryId: null,
      },
    });
    expect(await connection.models.KnowledgeSource.countDocuments({ workspaceId })).toBe(2);
    expect(await connection.models.KnowledgeJob.countDocuments({ workspaceId })).toBe(2);
  });

  it('L1-B10-ING-003-A01 denies write scope before fetching or materializing', async () => {
    const counters = newCounters();
    const ingestion = ingestionApplication('template', {
      counters,
      dependencies: {
        access: {
          async assertPermission() {
            throw Object.assign(new Error('forbidden'), {
              problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
            });
          },
        } as never,
      },
    });

    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-URL',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `b10-url-forbidden-${suffix}-01` },
        body: {
          url: 'https://public.example.test/docs',
          selector: 'body',
          directoryId: null,
        },
        context: { ...context, scopes: ['knowledge:read'] },
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
    });
    await expect(
      ingestion.dispatch({
        operationId: 'API-IMPORT-URL',
        params: { spaceId },
        query: {},
        headers: { 'idempotency-key': `b10-url-body-space-${suffix}-01` },
        body: {
          knowledgeSpaceId: id(),
          url: 'https://public.example.test/docs',
          selector: 'body',
          directoryId: null,
        },
        context,
      }),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    expect(counters.urlFetches).toBe(0);
    expect(counters.puts).toHaveLength(0);
  });
});
