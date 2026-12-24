import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KnowledgeSkillRepository, createKnowledgeMongoConnection } from '../../src';
import type { SkillRepositoryError } from '../../src';

const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
const actor = {
  workspaceId: `team_skill_test_${suffix}`,
  accountId: `account_skill_test_${suffix}`,
};
let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let repository: KnowledgeSkillRepository;

beforeAll(async () => {
  connection = await createKnowledgeMongoConnection(
    process.env.KB_TEST_MONGO_URI ?? 'mongodb://127.0.0.1:27017/kb_skill_lifecycle?replicaSet=rs0',
  );
  await connection.collection('knowledge_team_members').insertOne({
    workspaceId: actor.workspaceId,
    memberId: `member_${suffix}`,
    accountId: actor.accountId,
    name: 'Skill integration account',
    status: 'active',
    joinedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    version: 1,
  });
  repository = new KnowledgeSkillRepository(connection);
});

afterAll(async () => {
  await Promise.all([
    connection.collection('knowledge_team_members').deleteMany({ workspaceId: actor.workspaceId }),
    connection
      .collection('knowledge_skill_personal')
      .deleteMany({ workspaceId: actor.workspaceId }),
    connection
      .collection('knowledge_skill_installations')
      .deleteMany({ workspaceId: actor.workspaceId }),
    connection.collection('knowledge_skill_market').deleteOne({
      originKey: 'harness:test:bundle:office',
    }),
  ]);
  await connection.close();
});

describe('skill lifecycle persistence', () => {
  it('persists market install, disable, uninstall, and reinstall using CAS versions', async () => {
    const catalog = await repository.listCatalog(actor, {});
    const market = catalog[0]!;
    const installed = await repository.installMarket(actor, {
      skillId: market.id,
      expectedVersion: 0,
    });
    expect(installed).toMatchObject({ installed: true, enabled: true, version: 1 });
    expect((await repository.listSelectable(actor)).some((item) => item.id === market.id)).toBe(
      true,
    );
    const detail = await repository.getDetail(actor, {
      skillId: market.id,
      kind: 'market',
    });
    expect(detail.instructions).toContain('# ');
    const disabled = await repository.toggleMarket(actor, {
      skillId: market.id,
      enabled: false,
      expectedVersion: 1,
    });
    expect(disabled).toMatchObject({ installed: true, enabled: false, version: 2 });
    await repository.uninstallMarket(actor, { skillId: market.id, expectedVersion: 2 });
    const afterRemoval = (await repository.listCatalog(actor, {})).find(
      (item) => item.id === market.id,
    );
    expect(afterRemoval).toMatchObject({ installed: false, enabled: false, version: 3 });
    const reinstalled = await repository.toggleMarket(actor, {
      skillId: market.id,
      enabled: true,
      expectedVersion: 3,
    });
    expect(reinstalled).toMatchObject({ installed: true, enabled: true, version: 4 });
  });

  it('rejects deleting an enabled personal skill and revokes it after permanent deletion', async () => {
    const content = [
      '---',
      'name: integration-skill',
      'description: Verify persisted personal skill state.',
      '---',
      '# Integration skill',
    ].join('\n');
    const created = await repository.createPersonal(actor, {
      source: 'upload',
      files: [
        {
          path: 'SKILL.md',
          contentBase64: Buffer.from(content).toString('base64'),
        },
      ],
    });
    expect(created).toMatchObject({ enabled: true, version: 1 });
    const resolved = await repository.resolve(actor, [
      {
        id: created.id,
        kind: 'personal',
        version: created.sourceVersion,
      },
    ]);
    expect(resolved.items).toHaveLength(1);
    await expect(
      repository.deletePersonal(actor, {
        skillId: created.id,
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject<Partial<SkillRepositoryError>>({ code: 'SKILL_ENABLED' });
    await repository.togglePersonal(actor, {
      skillId: created.id,
      enabled: false,
      expectedVersion: 1,
    });
    await repository.deletePersonal(actor, {
      skillId: created.id,
      expectedVersion: 2,
    });
    expect(
      (
        await repository.resolve(actor, [
          {
            id: created.id,
            kind: 'personal',
            version: created.sourceVersion,
          },
        ])
      ).revoked,
    ).toEqual([created.id]);
  });

  it('keeps managed native defaults, disable decisions, and uninstall tombstones authoritative', async () => {
    const managedContent = [
      '---',
      'name: office',
      'description: Verify managed native access decisions.',
      '---',
      '# Managed office',
    ].join('\n');
    const [synced] = await repository.syncManagedMarketSkills([
      {
        originKey: 'harness:test:bundle:office',
        originKind: 'bundled',
        delivery: 'native',
        defaultInstalled: true,
        name: 'office',
        description: 'Managed Office skill',
        category: 'general-office',
        files: [
          {
            path: 'SKILL.md',
            contentBase64: Buffer.from(managedContent).toString('base64'),
          },
        ],
      },
    ]);
    expect(synced).toBeDefined();
    const initial = (await repository.listCatalog(actor, {})).find(
      (item) => item.id === synced!.id,
    );
    expect(initial).toMatchObject({ installed: true, enabled: true, runtimeName: 'office' });
    expect(
      (await repository.filterNativeAccess(actor, ['office', 'unknown-native'])).allowed,
    ).toEqual(['office', 'unknown-native']);

    const disabled = await repository.toggleMarket(actor, {
      skillId: synced!.id,
      enabled: false,
      expectedVersion: initial!.version,
    });
    expect((await repository.filterNativeAccess(actor, ['office'])).denied).toEqual(['office']);
    await repository.uninstallMarket(actor, {
      skillId: synced!.id,
      expectedVersion: disabled.version,
    });
    await repository.listCatalog(actor, {});
    expect((await repository.filterNativeAccess(actor, ['office'])).denied).toEqual(['office']);
  });
});
