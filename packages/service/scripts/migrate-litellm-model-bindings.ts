import { resolve } from 'node:path';
import mongoose from 'mongoose';
import { loadS5LiteLlmConfig, resolveLiteLlmApiKey } from '../src/shared/config/s5-litellm-config';
import { S5LiteLlmWorkspaceModelCatalogAdapter } from '../src/modules/knowledge/adapter/s5-litellm-workspace-catalog.adapter';
import { S5ModelBindingRepository } from '../src/modules/knowledge/repository/s5-model-binding.repository';
import { registerKnowledgeModels } from '../src/shared/persistence/schemas/knowledge-index';
import type { TenantContext } from '../src/shared/persistence/knowledge/tenant';
import type {
  ModelBindingInput,
  ModelSettingItem,
} from '../src/modules/knowledge/application/s5-model-ports';

const workspaceId = 'ws_local';
const apply = process.argv.includes('--apply');
const mongoUriArgument = process.argv.indexOf('--mongo-uri');
const config = loadS5LiteLlmConfig(process.env);
if (config.mode !== 'real' || !config.baseUrl || !config.catalog) {
  throw new Error('migration requires KB_EXTERNAL_MODEL_MODE=real and a LiteLLM catalog');
}
const token = resolveLiteLlmApiKey(config, process.env);
const uri =
  mongoUriArgument >= 0
    ? process.argv[mongoUriArgument + 1]
    : 'mongodb://127.0.0.1:27017/rag_agent_platform?directConnection=true';

const connection = await mongoose.createConnection(uri).asPromise();
const models = registerKnowledgeModels(connection);
const repository = new S5ModelBindingRepository(connection);
const catalog = new S5LiteLlmWorkspaceModelCatalogAdapter({
  connection,
  baseUrl: config.baseUrl,
  token,
  catalog: config.catalog,
});
const requestId = `migration:litellm:${apply ? 'apply' : 'dry-run'}`;
const traceId = `migration:litellm:${Date.now()}`;
const context: TenantContext = {
  workspaceId,
  memberId: 'migration:litellm-model-gateway',
  requestId,
  traceId,
  scopes: ['knowledge:read', 'knowledge:write', 'knowledge:manage'],
  isWorkspaceOwner: true,
};

const targetLlm = 'llm.deepseek-flash';
const targetEmbedding = 'embedding.text-embedding-v4-1024';
const authorized = await catalog.listModels({ workspaceId, requestId, traceId });
for (const id of [targetLlm, targetEmbedding]) {
  if (!authorized.some((model) => model.modelId === id && model.authorized)) {
    throw new Error(`target model is not authorized by LiteLLM: ${id}`);
  }
}

const desiredBindings: ModelBindingInput[] = [
  {
    modelType: 'llm',
    modelId: targetLlm,
    displayName: 'DeepSeek Flash',
    requiredCapabilities: ['chat', 'vision'],
    status: 'active',
  },
  {
    modelType: 'embedding',
    modelId: targetEmbedding,
    displayName: 'Text Embedding v4 (1024)',
    requiredCapabilities: ['dimension:1024', 'text-embedding'],
    status: 'active',
  },
];

const oldBindings = await models.KnowledgeModelBinding.find({
  workspaceId,
  deletedAt: null,
  modelId: { $not: /^mock-/ },
})
  .select({
    knowledgeSpaceId: 1,
    modelId: 1,
    modelType: 1,
    gateway: 1,
    status: 1,
  })
  .lean();
const grouped = new Map<string, typeof oldBindings>();
for (const binding of oldBindings) {
  const spaceId = String(binding.knowledgeSpaceId);
  const current = grouped.get(spaceId) ?? [];
  current.push(binding);
  grouped.set(spaceId, current);
}

const candidateSpaceIds = [...grouped.keys()].map((id) => new mongoose.Types.ObjectId(id));
const activeSpaceIds = new Set(
  (
    await models.KnowledgeSpace.find({
      _id: { $in: candidateSpaceIds },
      workspaceId,
      deletedAt: null,
      status: 'active',
    })
      .select({ _id: 1 })
      .lean()
  ).map((space) => String(space._id)),
);
const activeGrouped = [...grouped.entries()].filter(([spaceId]) => activeSpaceIds.has(spaceId));
const planned = activeGrouped
  .map(([spaceId, bindings]) => ({
    spaceId,
    alreadyMigrated:
      bindings.length === desiredBindings.length &&
      bindings.every(
        (binding) =>
          binding.gateway === 'litellm' &&
          desiredBindings.some(
            (target) =>
              target.modelType === binding.modelType &&
              target.modelId === binding.modelId &&
              target.status === binding.status,
          ),
      ),
    oldModels: [...new Set(bindings.map((binding) => binding.modelId))].sort(),
  }))
  .filter((item) => !item.alreadyMigrated)
  .sort((left, right) => left.spaceId.localeCompare(right.spaceId));

const spaceIds = planned.map((item) => new mongoose.Types.ObjectId(item.spaceId));
const searchableSources = await models.KnowledgeSource.countDocuments({
  workspaceId,
  knowledgeSpaceId: { $in: spaceIds },
  deletedAt: null,
  searchEnabled: true,
  processingStatus: { $in: ['ready', 'partial'] },
});

console.log(
  JSON.stringify(
    {
      mode: apply ? 'apply' : 'dry-run',
      pendingSpaces: planned.length,
      activeRealSpaces: activeGrouped.length,
      inactiveRealSpacesSkipped: grouped.size - activeGrouped.length,
      alreadyMigratedSpaces: activeGrouped.length - planned.length,
      searchableSources,
      targetLlm,
      targetEmbedding,
      oldModelCounts: Object.fromEntries(
        Object.entries(
          planned
            .flatMap((item) => item.oldModels)
            .reduce<Record<string, number>>((counts, modelId) => {
              counts[modelId] = (counts[modelId] ?? 0) + 1;
              return counts;
            }, {}),
        ),
      ),
    },
    null,
    2,
  ),
);

if (!apply) {
  await connection.close();
  process.exit(0);
}

let migrated = 0;
for (const item of planned) {
  const space = await models.KnowledgeSpace.findOne({
    _id: new mongoose.Types.ObjectId(item.spaceId),
    workspaceId,
    deletedAt: null,
    status: 'active',
  })
    .select({ version: 1, createdByMemberId: 1 })
    .lean();
  if (!space) throw new Error(`migration space is unavailable: ${item.spaceId}`);
  await repository.replace(item.spaceId, space.version, desiredBindings, {
    ...context,
    memberId: space.createdByMemberId,
    requestId: `${requestId}:${item.spaceId}`,
  });
  migrated += 1;
  console.log(`migrated ${item.spaceId}`);
}

const settings = await catalog.getSettings({ workspaceId, requestId, traceId });
const desiredModels: ModelSettingItem[] = settings.models.map((model) => ({
  ...model,
  enabled: true,
}));
await catalog.updateSettings(
  { workspaceId, memberId: context.memberId, requestId, traceId },
  {
    version: settings.version,
    models: desiredModels,
    defaults: {
      textLLM: targetLlm,
      imageLLM: targetLlm,
      embedding: targetEmbedding,
    },
  },
);
console.log(JSON.stringify({ migratedSpaces: migrated, settingsUpdated: true }));
await connection.close();
