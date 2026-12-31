import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_SCHEMA_REGISTRY,
  ensureKnowledgeCollections,
  registerKnowledgeModels,
} from '../../src/shared/persistence/schemas/knowledge-index';
import { KnowledgeJobExecutionRepository } from '../../src/modules/knowledge/repository/job-execution.repository';
import { createKnowledgeMongoConnection } from '../../src/shared/runtime/knowledge-connections';
import type { TenantContext } from '../../src/shared/persistence/knowledge/tenant';
import {
  accountUsagePrincipal,
  serviceUsagePrincipal,
} from '../../src/shared/persistence/knowledge/usage-principal';

const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
const workspaceId = `ws_usage_${suffix}`;
const knowledgeSpaceId = new mongoose.Types.ObjectId().toString();
const system: TenantContext = {
  workspaceId,
  memberId: 'system:knowledge-worker',
  requestId: `worker-${suffix}`,
  traceId: suffix.padEnd(32, '0').slice(0, 32),
  scopes: ['knowledge:admin'],
};
const account = accountUsagePrincipal({
  workspaceId,
  accountId: `account-${suffix}`,
  memberId: `member-${suffix}`,
  requestId: `request-${suffix}`,
});
const service = serviceUsagePrincipal({ workspaceId, serviceId: 'knowledge:connector-scheduler' });

let connection: ReturnType<typeof createKnowledgeMongoConnection>;
let repository: KnowledgeJobExecutionRepository;

function input(key: string, parent?: { jobId: string }) {
  return {
    kind: 'index' as const,
    resourceType: 'segment' as const,
    resourceId: new mongoose.Types.ObjectId().toString(),
    knowledgeSpaceId,
    inputSnapshot: { operation: 'test', key },
    priority: 5,
    idempotencyKey: `${suffix}-${key}`,
    ...(parent ? { rootJobId: parent.jobId, parentJobId: parent.jobId } : {}),
  };
}

beforeAll(async () => {
  const uri = new URL(process.env.KB_TEST_MONGO_URI!);
  if (uri.hostname === '127.0.0.1' || uri.hostname === 'localhost') {
    uri.searchParams.set('directConnection', 'true');
  }
  connection = await createKnowledgeMongoConnection(uri.toString());
  await ensureKnowledgeCollections(connection);
  repository = new KnowledgeJobExecutionRepository(connection);
}, 60_000);

afterAll(async () => {
  if (!connection) return;
  for (const entry of KNOWLEDGE_SCHEMA_REGISTRY) {
    await connection.models[entry.modelName]?.deleteMany({ workspaceId });
  }
  await connection.close();
});

describe('immutable job usage principals', () => {
  it('persists an account on the root and copies it unchanged to children', async () => {
    const root = await repository.create(input('root'), system, account);
    const child = await repository.createChild(input('child', root), system);
    const models = registerKnowledgeModels(connection);
    const stored = await models.KnowledgeJob.find({
      workspaceId,
      _id: {
        $in: [new mongoose.Types.ObjectId(root.jobId), new mongoose.Types.ObjectId(child.jobId)],
      },
    }).lean();
    expect(stored).toHaveLength(2);
    for (const job of stored) {
      expect(job.usagePrincipalSchemaVersion).toBe(1);
      expect(job.usagePrincipal).toEqual(account);
      expect(JSON.stringify(job.usagePrincipal)).not.toContain('system:knowledge-worker');
    }
    const outbox = await models.KnowledgeOutboxEvent.find({
      workspaceId,
      aggregateId: { $in: [root.jobId, child.jobId] },
    }).lean();
    for (const event of outbox) {
      expect(event.payload).toEqual({ jobId: event.aggregateId, queue: 'knowledge-index' });
      expect(JSON.stringify(event.payload)).not.toContain(account.accountId);
    }
  });

  it('persists explicit service identity and rejects a changed account for the same idempotent request', async () => {
    const serviceJob = await repository.create(input('service'), system, service);
    const models = registerKnowledgeModels(connection);
    const stored = await models.KnowledgeJob.findById(serviceJob.jobId).lean();
    expect(stored?.usagePrincipal).toEqual(service);
    expect(stored?.usagePrincipal).not.toHaveProperty('accountId');

    const payload = input('idem');
    const first = await repository.create(payload, system, account);
    await expect(repository.create(payload, system, service)).rejects.toMatchObject({
      problem: { error: { details: { reason: 'usage_principal_mismatch' } } },
    });
    expect(
      await models.KnowledgeJob.countDocuments({
        workspaceId,
        idempotencyKey: payload.idempotencyKey,
      }),
    ).toBe(1);
    expect(first.jobId).toMatch(/^[a-f0-9]{24}$/);
  });

  it('never revives a legacy empty principal for a child job', async () => {
    const root = await repository.create(input('legacy-root'), system, account);
    const models = registerKnowledgeModels(connection);
    await models.KnowledgeJob.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(root.jobId), workspaceId },
      {
        $set: { usagePrincipalSchemaVersion: 0, usagePrincipal: null },
        $unset: { originAccountId: '' },
      },
    );
    await expect(repository.createChild(input('legacy-child', root), system)).rejects.toMatchObject(
      {
        problem: { error: { details: { reason: 'parent_missing' } } },
      },
    );
    const stored = await models.KnowledgeJob.findById(root.jobId).lean();
    expect(stored?.usagePrincipal).toBeNull();
  });
});
