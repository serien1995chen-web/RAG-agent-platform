import type { Connection } from 'mongoose';
import { createKnowledgeError } from '@kb/contracts';
import type { LiteLlmKnowledgeCatalog } from '../../../shared/config/s5-litellm-config';
import { registerKnowledgeModels } from '../../../shared/persistence/schemas/knowledge-index';
import type {
  ModelCatalogItem,
  ModelCatalogMetadata,
  ModelCatalogPort,
  ModelDefaults,
  ModelSettingItem,
  ModelSettingsView,
} from '../application/s5-model-ports';
import { S5LiteLlmCatalogAdapter } from './s5-litellm.adapter';

function catalogItems(
  catalog: LiteLlmKnowledgeCatalog,
  allowed: ReadonlySet<string>,
): ModelCatalogItem[] {
  return S5LiteLlmCatalogAdapter.configuredModels(catalog, allowed);
}

function settingView(
  catalog: LiteLlmKnowledgeCatalog,
  allowed: ReadonlySet<string>,
  preferences: ReadonlyMap<string, boolean>,
): ModelSettingItem[] {
  return catalogItems(catalog, allowed).map((model) => ({
    modelId: model.modelId,
    displayName: model.displayName,
    provider: model.provider ?? 'LiteLLM',
    type: model.type,
    capabilities: model.capabilities,
    tags: model.tags ?? [],
    enabled: (preferences.get(model.modelId) ?? true) && model.authorized,
    dimension: model.dimension,
    ...(model.limits ? { limits: model.limits } : {}),
  }));
}

function preferencesOf(models: readonly ModelSettingItem[] | undefined): Map<string, boolean> {
  return new Map((models ?? []).map((model) => [model.modelId, model.enabled]));
}

function safeDefaults(catalog: LiteLlmKnowledgeCatalog, defaults: ModelDefaults): ModelDefaults {
  const ids = new Set(catalog.models.map((model) => model.id));
  return {
    embedding: defaults.embedding && ids.has(defaults.embedding) ? defaults.embedding : null,
    textLLM: defaults.textLLM && ids.has(defaults.textLLM) ? defaults.textLLM : null,
    imageLLM: defaults.imageLLM && ids.has(defaults.imageLLM) ? defaults.imageLLM : null,
  };
}

function validateDefaults(
  views: readonly ModelSettingItem[],
  defaults: ModelDefaults,
  requestId: string,
  traceId: string,
): void {
  const enabled = new Map(
    views.filter((model) => model.enabled).map((model) => [model.modelId, model]),
  );
  const checks = [
    ['embedding', 'embedding', 'text-embedding'],
    ['textLLM', 'llm', 'chat'],
    ['imageLLM', 'llm', 'vision'],
  ] as const;
  for (const [key, type, capability] of checks) {
    const id = defaults[key];
    if (!id) continue;
    const model = enabled.get(id);
    if (!model || model.type !== type || !model.capabilities.includes(capability)) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_VALIDATION_FAILED',
        requestId,
        traceId,
        details: { field: `defaults.${key}`, reason: 'model_not_compatible' },
      });
    }
  }
}

/**
 * Persists workspace preferences while keeping model type, capability and dimension
 * authority in the versioned server catalog.
 */
export class S5LiteLlmWorkspaceModelCatalogAdapter implements ModelCatalogPort {
  private readonly settingsModel: ReturnType<
    typeof registerKnowledgeModels
  >['KnowledgeModelSettings'];
  private readonly liveCatalog: S5LiteLlmCatalogAdapter;

  constructor(
    private readonly input: {
      connection: Connection;
      baseUrl: string;
      token: string;
      catalog: LiteLlmKnowledgeCatalog;
    },
  ) {
    this.settingsModel = registerKnowledgeModels(input.connection).KnowledgeModelSettings;
    this.liveCatalog = new S5LiteLlmCatalogAdapter({
      baseUrl: input.baseUrl,
      token: input.token,
      catalog: input.catalog,
    });
  }

  private async live(input: { workspaceId: string; requestId: string; traceId: string }) {
    return this.liveCatalog.listModels(input);
  }

  async listModels(input: {
    workspaceId: string;
    requestId: string;
    traceId: string;
  }): Promise<ModelCatalogItem[]> {
    const [models, settings] = await Promise.all([
      this.live(input),
      this.settingsModel
        .findOne({ workspaceId: input.workspaceId })
        .lean<{ models: ModelSettingItem[] }>(),
    ]);
    if (!settings) return models;
    const preferences = preferencesOf(settings.models);
    return models.map((model) => ({
      ...model,
      authorized: model.authorized && (preferences.get(model.modelId) ?? true),
    }));
  }

  async getMetadata(input: {
    workspaceId: string;
    requestId: string;
    traceId: string;
  }): Promise<ModelCatalogMetadata> {
    const settings = await this.settingsModel
      .findOne({ workspaceId: input.workspaceId })
      .lean<{ defaults: ModelDefaults }>();
    return {
      source: settings ? 'database' : 'environment',
      defaults: safeDefaults(this.input.catalog, settings?.defaults ?? this.input.catalog.defaults),
    };
  }

  async getSettings(input: {
    workspaceId: string;
    requestId: string;
    traceId: string;
  }): Promise<ModelSettingsView> {
    const settings = await this.settingsModel
      .findOne({ workspaceId: input.workspaceId })
      .lean<{ version: number; models: ModelSettingItem[]; defaults: ModelDefaults }>();
    let live: ModelCatalogItem[];
    try {
      live = await this.live(input);
    } catch {
      live = catalogItems(this.input.catalog, new Set());
    }
    return {
      version: settings?.version ?? 0,
      source: settings ? 'database' : 'environment',
      models: settingView(
        this.input.catalog,
        new Set(live.filter((model) => model.authorized).map((model) => model.modelId)),
        preferencesOf(settings?.models),
      ),
      defaults: safeDefaults(this.input.catalog, settings?.defaults ?? this.input.catalog.defaults),
    };
  }

  async updateSettings(
    input: { workspaceId: string; memberId: string; requestId: string; traceId: string },
    settings: Omit<ModelSettingsView, 'source'>,
  ): Promise<ModelSettingsView> {
    const live = await this.live(input);
    const allowed = new Set(live.filter((model) => model.authorized).map((model) => model.modelId));
    const incoming = new Map(settings.models.map((model) => [model.modelId, model]));
    const views = settingView(
      this.input.catalog,
      allowed,
      new Map([...incoming.values()].map((model) => [model.modelId, model.enabled])),
    );
    for (const model of incoming.values()) {
      if (
        model.enabled &&
        !views.some((candidate) => candidate.modelId === model.modelId && candidate.enabled)
      ) {
        throw createKnowledgeError({
          code: 'KNOWLEDGE_VALIDATION_FAILED',
          requestId: input.requestId,
          traceId: input.traceId,
          details: { field: 'models', reason: 'model_not_in_authorized_catalog' },
        });
      }
    }
    validateDefaults(views, settings.defaults, input.requestId, input.traceId);
    const existing = await this.settingsModel
      .findOne({ workspaceId: input.workspaceId })
      .lean<{ version: number }>();
    if ((existing?.version ?? 0) !== settings.version) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: input.requestId,
        traceId: input.traceId,
        details: { field: 'version', expected: existing?.version ?? 0 },
      });
    }
    const document = await this.settingsModel
      .findOneAndUpdate(
        { workspaceId: input.workspaceId, version: settings.version },
        {
          $set: {
            models: views,
            defaults: settings.defaults,
            updatedByMemberId: input.memberId,
          },
          $inc: { version: 1 },
          $setOnInsert: {
            workspaceId: input.workspaceId,
            createdByMemberId: input.memberId,
          },
        },
        { new: true, upsert: settings.version === 0 },
      )
      .lean<{ version: number; models: ModelSettingItem[]; defaults: ModelDefaults }>();
    if (!document) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_CONFLICT',
        requestId: input.requestId,
        traceId: input.traceId,
        details: { field: 'version' },
      });
    }
    return {
      version: document.version,
      source: 'database',
      models: document.models,
      defaults: document.defaults,
    };
  }
}
