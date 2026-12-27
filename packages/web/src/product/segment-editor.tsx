'use client';

import { AddIcon, DeleteIcon } from '@chakra-ui/icons';
import { Spinner } from '@chakra-ui/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import {
  batchSegments,
  createSegment,
  createSegmentIndex,
  deleteSegmentIndex,
  productApi,
  updateSegment,
  updateSegmentIndex,
} from './api';
import { segmentDisplayContent, segmentModeForSource } from './dataset-detail-state';
import type { Segment, Source } from './types';
import {
  ProductButton,
  ProductError,
  ProductField,
  ProductIconButton,
  ProductModal,
  ProductSkeleton,
  ProductTextarea,
  useProductToast,
} from './ui';

type SegmentEditorMode = 'chunk' | 'qa' | 'image';

function modeForSegment(segment: Segment | null, source?: Source): SegmentEditorMode {
  if (source?.kind === 'image') return 'image';
  if (!segment) return segmentModeForSource(source);
  return segmentDisplayContent(segment).answer.trim() ? 'qa' : 'chunk';
}

function canWriteSource(source?: Source) {
  if (!source?.effectivePermission) return true;
  return ['write', 'manage', 'owner'].includes(source.effectivePermission);
}

function indexTypeLabel(type: Segment['indexes'][number]['type']) {
  const labels: Record<Segment['indexes'][number]['type'], string> = {
    default: '默认索引',
    custom: '自定义索引',
    question: '问题索引',
    summary: '摘要索引',
    image: '图片索引',
    image_caption: '图片描述索引',
  };
  return labels[type] ?? type;
}

export function SegmentEditorModal(props: {
  open: boolean;
  spaceId: string;
  sourceId: string;
  segment?: Segment | null;
  onClose: () => void;
  onSaved?: (segment: Segment, kind: 'created' | 'updated') => void;
  onChanged?: (segment: Segment) => void;
}) {
  const toast = useProductToast();
  const queryClient = useQueryClient();
  const [currentSegment, setCurrentSegment] = useState<Segment | null>(props.segment ?? null);
  const [editorMode, setEditorMode] = useState<SegmentEditorMode>('chunk');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [searchEnabled, setSearchEnabled] = useState(true);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<unknown>(null);
  const [newIndexText, setNewIndexText] = useState('');
  const [indexCreateOpen, setIndexCreateOpen] = useState(false);
  const [createIndexes, setCreateIndexes] = useState<
    Array<{ indexId: string; type: 'custom'; text: string; modelId: string }>
  >([]);
  const [indexDrafts, setIndexDrafts] = useState<Record<string, string>>({});
  const [indexBusy, setIndexBusy] = useState(false);
  const [indexError, setIndexError] = useState<unknown>(null);
  const [failureDetailOpen, setFailureDetailOpen] = useState(false);

  const sourceQuery = useQuery({
    queryKey: ['kb-product', 'source', props.sourceId],
    queryFn: () => productApi.getSource(props.sourceId),
    enabled: props.open && Boolean(props.sourceId),
  });
  const modelsQuery = useQuery({
    queryKey: ['kb-product', 'models'],
    queryFn: () => productApi.listModels(),
    enabled: props.open,
  });
  const bindingsQuery = useQuery({
    queryKey: ['kb-product', 'model-bindings', props.spaceId],
    queryFn: () => productApi.getModelBindings(props.spaceId),
    enabled: props.open && Boolean(props.spaceId),
  });
  const failureJobsQuery = useQuery({
    queryKey: ['kb-product', 'jobs'],
    queryFn: () => productApi.listJobs(),
    enabled: failureDetailOpen && Boolean(currentSegment?.id),
  });

  const source = sourceQuery.data;
  const models = modelsQuery.data ?? [];
  const bindings = bindingsQuery.data?.items ?? [];
  const embeddingModelId =
    currentSegment?.indexes.find((index) => index.type === 'default')?.modelId ??
    currentSegment?.indexes[0]?.modelId ??
    bindings.find((binding) => binding.modelType === 'embedding' && binding.status === 'active')
      ?.modelId ??
    models.find((model) => model.type === 'embedding' && model.authorized)?.modelId ??
    '';
  const canWrite = canWriteSource(source);
  const canSubmit =
    canWrite &&
    Boolean(question.trim()) &&
    (editorMode !== 'qa' || Boolean(answer.trim())) &&
    !editorBusy &&
    !indexBusy;
  const failureJob = failureJobsQuery.data?.find(
    (job) => job.resourceType === 'segment' && job.resourceId === currentSegment?.id,
  );

  useEffect(() => {
    if (!props.open) return;
    const nextSegment = props.segment ?? null;
    setCurrentSegment(nextSegment);
    setEditorMode(modeForSegment(nextSegment, source));
    const display = nextSegment ? segmentDisplayContent(nextSegment) : null;
    setQuestion(display?.question ?? '');
    setAnswer(nextSegment?.answer ?? '');
    setSearchEnabled(nextSegment?.searchEnabled ?? true);
    setNewIndexText('');
    setCreateIndexes([]);
    setIndexDrafts(
      Object.fromEntries((nextSegment?.indexes ?? []).map((index) => [index.indexId, index.text])),
    );
    setIndexCreateOpen(false);
    setEditorError(null);
    setIndexError(null);
    setFailureDetailOpen(false);
  }, [props.open, props.segment?.id, props.sourceId]);

  useEffect(() => {
    if (!props.open || currentSegment) return;
    setEditorMode(segmentModeForSource(source));
  }, [currentSegment, props.open, source]);

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'source', props.sourceId] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'segments', props.sourceId] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'sources', props.spaceId] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'jobs'] }),
    ]);
  };

  const saveSegment = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setEditorBusy(true);
    setEditorError(null);
    try {
      if (currentSegment) {
        const updated = await updateSegment(currentSegment, {
          question,
          answer: editorMode === 'qa' ? answer : '',
          searchEnabled,
        });
        await batchSegments('reindex', [updated]);
        setCurrentSegment(updated);
        await invalidate();
        toast.success('数据与索引已更新');
        props.onSaved?.(updated, 'updated');
      } else {
        const created = await createSegment(props.sourceId, {
          question,
          answer: editorMode === 'qa' ? answer : '',
          segmentType: editorMode === 'qa' ? 'qa' : 'chunk',
          searchEnabled,
          indexes: createIndexes,
        });
        await invalidate();
        toast.success('数据已插入');
        props.onSaved?.(created, 'created');
      }
      props.onClose();
    } catch (caught) {
      setEditorError(caught);
    } finally {
      setEditorBusy(false);
    }
  };

  const addIndex = async () => {
    if (!currentSegment || !newIndexText.trim()) return;
    if (!embeddingModelId) {
      setIndexError(new Error('知识库未配置可用的向量模型，无法新增索引。'));
      return;
    }
    setIndexBusy(true);
    setIndexError(null);
    try {
      const updated = await createSegmentIndex(currentSegment, {
        indexId: `custom_${Date.now().toString(36)}`,
        text: newIndexText.trim(),
        modelId: embeddingModelId,
      });
      setCurrentSegment(updated);
      setIndexDrafts(
        Object.fromEntries(updated.indexes.map((index) => [index.indexId, index.text])),
      );
      setNewIndexText('');
      await invalidate();
      toast.success('索引已添加');
      props.onChanged?.(updated);
    } catch (caught) {
      setIndexError(caught);
    } finally {
      setIndexBusy(false);
    }
  };

  const addCreateIndex = () => {
    const text = newIndexText.trim();
    if (!text) return;
    if (!embeddingModelId) {
      setIndexError(new Error('知识库未配置可用的向量模型，无法新增索引。'));
      return;
    }
    setCreateIndexes((current) => [
      ...current,
      {
        indexId: `custom_${Date.now().toString(36)}`,
        type: 'custom',
        text,
        modelId: embeddingModelId,
      },
    ]);
    setNewIndexText('');
  };

  const saveIndex = async (index: Segment['indexes'][number]) => {
    if (!currentSegment) return;
    setIndexBusy(true);
    setIndexError(null);
    try {
      const updated = await updateSegmentIndex(
        currentSegment,
        index,
        indexDrafts[index.indexId] ?? index.text,
      );
      setCurrentSegment(updated);
      setIndexDrafts(Object.fromEntries(updated.indexes.map((item) => [item.indexId, item.text])));
      await invalidate();
      toast.success('索引已保存');
      props.onChanged?.(updated);
    } catch (caught) {
      setIndexError(caught);
    } finally {
      setIndexBusy(false);
    }
  };

  const removeIndex = async (indexId: string) => {
    if (!currentSegment) return;
    setIndexBusy(true);
    setIndexError(null);
    try {
      await deleteSegmentIndex(currentSegment, indexId);
      await invalidate();
      toast.success('索引已删除');
      props.onClose();
    } catch (caught) {
      setIndexError(caught);
    } finally {
      setIndexBusy(false);
    }
  };

  return (
    <>
      <ProductModal
        open={props.open}
        title={source?.name ?? '编辑数据'}
        description={currentSegment ? `数据 #${currentSegment.order + 1}` : undefined}
        width="800px"
        height="620px"
        bodyClassName="kb2-data-editor-modal-body"
        onClose={() => !editorBusy && props.onClose()}
      >
        <div className="kb2-data-editor">
          <form id="kb2-segment-form" className="kb2-data-editor__main" onSubmit={saveSegment}>
            {source?.kind !== 'image' ? (
              <div className="kb2-segment-tabs" role="tablist" aria-label="数据模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorMode === 'chunk'}
                  onClick={() => setEditorMode('chunk')}
                >
                  常规模式
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorMode === 'qa'}
                  onClick={() => setEditorMode('qa')}
                >
                  QA 模式
                </button>
              </div>
            ) : null}
            {currentSegment?.imageBlobRefId ? (
              <SegmentImage blobId={currentSegment.imageBlobRefId} alt="数据图片" />
            ) : null}
            <ProductField
              label={editorMode === 'qa' ? '问题' : editorMode === 'image' ? '图片描述' : '内容'}
            >
              <ProductTextarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                rows={editorMode === 'qa' ? 6 : 9}
                autoFocus
                readOnly={!canWrite}
              />
            </ProductField>
            {editorMode === 'qa' ? (
              <ProductField label="答案">
                <ProductTextarea
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                  rows={6}
                  readOnly={!canWrite}
                />
              </ProductField>
            ) : null}
            <ProductError error={editorError} />
            <div className="kb2-data-editor__actions">
              <ProductButton
                tone="primary"
                busy={editorBusy}
                disabled={!canSubmit}
                onClick={() =>
                  (
                    document.getElementById('kb2-segment-form') as HTMLFormElement | null
                  )?.requestSubmit()
                }
              >
                {currentSegment ? '更新索引' : '插入'}
              </ProductButton>
            </div>
          </form>
          <aside className="kb2-index-panel">
            <div className="kb2-index-panel__head">
              <h3>数据索引({currentSegment?.indexes.length ?? createIndexes.length})</h3>
              <ProductButton
                size="sm"
                disabled={!canWrite}
                onClick={() => setIndexCreateOpen((value) => !value)}
              >
                <AddIcon boxSize={3} /> 新增
              </ProductButton>
            </div>
            {currentSegment && ['error', 'rebuild_failed'].includes(currentSegment.indexStatus) ? (
              <section className="kb2-failure-panel" aria-labelledby="kb2-failure-title">
                <h3 id="kb2-failure-title">索引失败</h3>
                <code>{currentSegment.indexErrorCode ?? 'KNOWLEDGE_UNKNOWN_INDEX_FAILURE'}</code>
                <ProductButton size="sm" onClick={() => setFailureDetailOpen(true)}>
                  训练详情
                </ProductButton>
              </section>
            ) : null}
            {currentSegment?.indexes.map((index) => (
              <div className="kb2-index-row" key={index.indexId}>
                <div>
                  <strong>{indexTypeLabel(index.type)}</strong>
                  {index.type !== 'custom' ? <small>系统索引只读</small> : null}
                </div>
                {index.type === 'custom' ? (
                  <ProductTextarea
                    value={indexDrafts[index.indexId] ?? index.text}
                    onChange={(event) =>
                      setIndexDrafts((current) => ({
                        ...current,
                        [index.indexId]: event.target.value,
                      }))
                    }
                    rows={3}
                    readOnly={!canWrite}
                  />
                ) : (
                  <p>{index.text}</p>
                )}
                {index.type === 'custom' ? (
                  <div className="kb2-inline-actions">
                    <ProductButton
                      size="sm"
                      busy={indexBusy}
                      disabled={!canWrite}
                      onClick={() => void saveIndex(index)}
                    >
                      保存
                    </ProductButton>
                    <ProductIconButton
                      label="删除索引"
                      tone="danger"
                      disabled={!canWrite}
                      onClick={() => void removeIndex(index.indexId)}
                    >
                      <DeleteIcon boxSize={3.5} />
                    </ProductIconButton>
                  </div>
                ) : null}
              </div>
            ))}
            {!currentSegment
              ? createIndexes.map((index) => (
                  <div className="kb2-index-row" key={index.indexId}>
                    <div>
                      <strong>自定义索引</strong>
                    </div>
                    <p>{index.text}</p>
                    <div className="kb2-inline-actions">
                      <ProductIconButton
                        label="删除索引草稿"
                        tone="danger"
                        onClick={() =>
                          setCreateIndexes((current) =>
                            current.filter((entry) => entry.indexId !== index.indexId),
                          )
                        }
                      >
                        <DeleteIcon boxSize={3.5} />
                      </ProductIconButton>
                    </div>
                  </div>
                ))
              : null}
            {indexCreateOpen ? (
              <div className="kb2-index-create">
                <ProductField label="自定义索引">
                  <ProductTextarea
                    value={newIndexText}
                    onChange={(event) => setNewIndexText(event.target.value)}
                    rows={3}
                    readOnly={!canWrite}
                  />
                </ProductField>
                {!embeddingModelId ? (
                  <div className="kb2-field-error">知识库未配置可用的向量模型，无法新增索引。</div>
                ) : null}
                <ProductButton
                  size="sm"
                  busy={indexBusy}
                  disabled={!canWrite || !newIndexText.trim() || !embeddingModelId}
                  onClick={() => (currentSegment ? void addIndex() : addCreateIndex())}
                >
                  新增
                </ProductButton>
                <ProductError error={indexError} />
              </div>
            ) : null}
          </aside>
        </div>
      </ProductModal>

      <ProductModal
        open={failureDetailOpen}
        title="训练详情"
        description={currentSegment ? `数据 #${currentSegment.order + 1}` : undefined}
        onClose={() => setFailureDetailOpen(false)}
      >
        <ProductError
          error={failureJobsQuery.error}
          onRetry={() => void failureJobsQuery.refetch()}
        />
        {failureJobsQuery.isLoading ? (
          <ProductSkeleton rows={3} />
        ) : failureJob ? (
          <div className="kb2-job-detail">
            <div>
              <span>Job</span>
              <code>{failureJob.jobId}</code>
            </div>
            <div>
              <span>状态</span>
              <strong>{failureJob.status}</strong>
            </div>
            <div>
              <span>错误码</span>
              <code>{failureJob.error?.code ?? currentSegment?.indexErrorCode ?? '—'}</code>
            </div>
            <div>
              <span>更新时间</span>
              <strong>{new Date(failureJob.updatedAt).toLocaleString('zh-CN')}</strong>
            </div>
            <h3>执行步骤</h3>
            {failureJob.steps?.length ? (
              <ul>
                {failureJob.steps.map((step, index) => {
                  const error = step.error as { code?: unknown } | null | undefined;
                  return (
                    <li key={`${String(step.stepKey ?? index)}-${index}`}>
                      <strong>{String(step.stepKey ?? `步骤 ${index + 1}`)}</strong>
                      <span>{String(step.status ?? 'unknown')}</span>
                      {error?.code ? <code>{String(error.code)}</code> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="kb2-table-muted">该 Job 没有可展示的步骤记录。</p>
            )}
          </div>
        ) : (
          <p className="kb2-table-muted">暂无可展示的 Job 详情。</p>
        )}
      </ProductModal>
    </>
  );
}

export function SegmentImage(props: { blobId: string; alt: string }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const image = useQuery({
    queryKey: ['kb-product', 'authenticated-image', props.blobId],
    queryFn: async () => {
      const response = await fetch(
        `/v1/knowledge/files/${encodeURIComponent(props.blobId)}/content`,
        { credentials: 'same-origin', headers: { accept: 'image/png, image/jpeg' } },
      );
      if (!response.ok) {
        throw new Error(`图片读取失败（HTTP ${response.status}）`);
      }
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) {
        throw new Error('图片读取响应不是受支持的图片格式');
      }
      return blob;
    },
  });
  useEffect(() => {
    if (!image.data) {
      setObjectUrl(null);
      return;
    }
    const nextUrl = URL.createObjectURL(image.data);
    setObjectUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [image.data]);
  if (image.isLoading || (image.data && !objectUrl)) {
    return (
      <div className="kb2-center-state">
        <Spinner size="sm" />
        正在读取图片
      </div>
    );
  }
  if (image.error || !objectUrl) {
    return (
      <div role="alert">
        <ProductError error={image.error ?? new Error('图片读取失败')} />
        <ProductButton size="sm" onClick={() => void image.refetch()}>
          重试读取图片
        </ProductButton>
      </div>
    );
  }
  return <img className="kb2-data-image" src={objectUrl} alt={props.alt} />;
}
