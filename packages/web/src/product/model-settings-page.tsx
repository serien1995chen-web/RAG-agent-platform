'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { productApi, productSession } from './api';
import { ProductAppShell } from './shell';
import type { ModelSettings } from './types';
import {
  ProductButton,
  ProductError,
  ProductField,
  ProductPage,
  ProductPageHeader,
  ProductSelect,
  ProductSkeleton,
  useProductToast,
} from './ui';

export function ModelSettingsPage() {
  const toast = useProductToast();
  const session = useQuery({ queryKey: ['kb-product', 'session'], queryFn: productSession });
  const settings = useQuery({
    queryKey: ['kb-product', 'model-settings'],
    queryFn: productApi.getModelSettings,
    enabled:
      session.data?.isWorkspaceOwner === true ||
      session.data?.scopes.includes('knowledge:admin') === true,
  });
  const [draft, setDraft] = useState<ModelSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);

  useEffect(() => {
    if (settings.data) setDraft(structuredClone(settings.data));
  }, [settings.data]);

  const authorized =
    session.data?.isWorkspaceOwner === true ||
    session.data?.scopes.includes('knowledge:admin') === true;
  const editable = Boolean(draft && draft.source !== 'mock');

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await productApi.updateModelSettings({
        version: draft.version,
        models: draft.models,
        defaults: draft.defaults,
      });
      setDraft(updated);
      await settings.refetch();
      toast.success('模型配置已保存');
    } catch (error) {
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  };

  const modelsOfType = (type: 'embedding' | 'llm') =>
    draft?.models.filter((model) => model.enabled && model.type === type) ?? [];
  const imageModels =
    draft?.models.filter(
      (model) =>
        model.enabled &&
        (model.type === 'vlm' || (model.type === 'llm' && model.capabilities.includes('vision'))),
    ) ?? [];

  return (
    <ProductAppShell title="模型配置">
      <ProductPage>
        <ProductPageHeader
          title="模型配置"
          description="选择工作区默认模型和启用状态。模型类型、能力与向量维度由服务端模型目录维护。"
          actions={
            authorized && draft ? (
              <>
                <ProductButton
                  onClick={() => settings.data && setDraft(structuredClone(settings.data))}
                  disabled={saving}
                >
                  放弃修改
                </ProductButton>
                <ProductButton
                  tone="primary"
                  busy={saving}
                  disabled={!editable}
                  onClick={() => void save()}
                >
                  保存
                </ProductButton>
              </>
            ) : null
          }
        />
        {session.isLoading || settings.isLoading ? <ProductSkeleton rows={4} /> : null}
        <ProductError error={session.error ?? settings.error} />
        <ProductError error={saveError} />
        {!session.isLoading && !authorized ? (
          <div className="kb2-error-panel" role="alert">
            只有工作区所有者或知识库管理员可以修改模型配置。
          </div>
        ) : null}
        {draft && authorized ? (
          <>
            <section className="kb2-settings-section" aria-label="配置状态">
              <div className="kb2-settings-section__body">
                <dl className="kb2-folder-panel__meta">
                  <div>
                    <dt>配置来源</dt>
                    <dd>
                      {draft.source === 'database'
                        ? '平台数据库'
                        : draft.source === 'environment'
                          ? '部署环境'
                          : 'Mock 模式'}
                    </dd>
                  </div>
                  <div>
                    <dt>配置版本</dt>
                    <dd>{draft.version}</dd>
                  </div>
                  <div>
                    <dt>模型数量</dt>
                    <dd>{draft.models.length}</dd>
                  </div>
                </dl>
              </div>
            </section>
            {draft.source === 'mock' ? (
              <div className="kb2-note" role="status">
                当前运行实例使用 Mock 模型。模型配置为只读；切换到真实目录后可维护默认值和启用状态。
              </div>
            ) : null}
            <fieldset className="kb2-settings-fieldset" disabled={!editable}>
              <section className="kb2-settings-section" aria-label="默认模型">
                <h3>知识库默认模型</h3>
                <div className="kb2-settings-section__body kb2-form-stack">
                  {(
                    [
                      ['embedding', '默认索引模型', modelsOfType('embedding')],
                      ['textLLM', '默认文本理解模型', modelsOfType('llm')],
                      ['imageLLM', '默认图片理解模型', imageModels],
                    ] as const
                  ).map(([key, label, choices]) => (
                    <ProductField label={label} key={key}>
                      <ProductSelect
                        aria-label={label}
                        value={draft.defaults[key] ?? ''}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            defaults: {
                              ...draft.defaults,
                              [key]: event.target.value || null,
                            },
                          })
                        }
                      >
                        <option value="">不设置</option>
                        {choices.map((model) => (
                          <option key={model.modelId} value={model.modelId}>
                            {model.provider} · {model.displayName}
                          </option>
                        ))}
                      </ProductSelect>
                    </ProductField>
                  ))}
                </div>
              </section>
              <details className="kb2-settings-section" open>
                <summary>
                  <span>目录模型</span>
                  <span>{draft.models.length} 项</span>
                </summary>
                <div className="kb2-settings-section__body kb2-form-stack">
                  {draft.models.map((model, index) => (
                    <div className="kb2-model-setting-row" key={model.modelId}>
                      <dl className="kb2-folder-panel__meta">
                        <div>
                          <dt>模型</dt>
                          <dd>
                            {model.provider} · {model.displayName}
                          </dd>
                        </div>
                        <div>
                          <dt>逻辑别名</dt>
                          <dd>{model.modelId}</dd>
                        </div>
                        <div>
                          <dt>类型与能力</dt>
                          <dd>
                            {model.type} · {model.capabilities.join(', ')}
                            {model.dimension ? ` · ${model.dimension} 维` : ''}
                          </dd>
                        </div>
                      </dl>
                      <label className="kb2-check-row">
                        <input
                          type="checkbox"
                          checked={model.enabled}
                          onChange={(event) => {
                            const models = [...draft.models];
                            models[index] = { ...model, enabled: event.target.checked };
                            setDraft({ ...draft, models });
                          }}
                        />
                        启用
                      </label>
                    </div>
                  ))}
                </div>
              </details>
            </fieldset>
          </>
        ) : null}
      </ProductPage>
    </ProductAppShell>
  );
}
