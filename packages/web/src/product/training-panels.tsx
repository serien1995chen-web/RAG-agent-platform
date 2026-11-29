'use client';

import { CheckIcon, DeleteIcon, EditIcon, RepeatIcon } from '@chakra-ui/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorMessageKey, messages } from '../i18n';
import {
  batchSegments,
  controlJob,
  deleteSegment,
  deleteSource,
  listSourceTrainingErrors,
  listSpaceTrainingErrors,
  productApi,
  updateSegment,
} from './api';
import type {
  KnowledgeSpace,
  Job,
  Segment,
  Source,
  TrainingError,
  TrainingErrorGroup,
  TrainingStageMode,
  TrainingStage,
} from './types';
import {
  ProductButton,
  ProductEmpty,
  ProductError,
  ProductField,
  ProductIconButton,
  ProductModal,
  ProductSkeleton,
  ProductTextarea,
  StatusTag,
  useProductToast,
} from './ui';

const STAGE_LABELS: Record<TrainingStageMode, string> = {
  parse: '内容解析中',
  imageParse: '图片解析中',
  qa: '问答对提取',
  image: '图片索引生成',
  auto: '自动索引生成',
  index: '索引向量化',
  rebuild: '索引重建',
  ready: '已就绪',
};

function trainingErrorText(code: string) {
  const key = errorMessageKey(code as Parameters<typeof errorMessageKey>[0]);
  return messages['zh-CN'][key as keyof (typeof messages)['zh-CN']] ?? '训练失败，请重试。';
}

function stageText(stage: TrainingStage) {
  if (stage.status === 'error')
    return `异常${stage.errorCount > 0 ? ` (${stage.errorCount})` : ''}`;
  if (stage.trainingCount > 0) return `${stage.trainingCount} 条处理中`;
  if (stage.queuedCount > 0) return `需等待 ${stage.queuedCount} 组数据`;
  if (stage.status === 'ready') return '已完成';
  if (stage.status === 'not_started') return '等待处理';
  return '处理中';
}

function TrainingStageList(props: { stages: TrainingStage[]; trainedCount: number }) {
  const highlighted = (stage: TrainingStage) => stage.status !== 'not_started';
  return (
    <div className="kb2-training-steps" role="list" aria-label="训练阶段">
      {props.stages.map((stage, index) => (
        <div
          className={`kb2-training-step is-${stage.status}`}
          data-active={highlighted(stage) ? 'true' : undefined}
          role="listitem"
          key={stage.mode}
        >
          <span className="kb2-training-step__dot" aria-hidden="true">
            {stage.status === 'ready' ? <CheckIcon boxSize={3} /> : null}
          </span>
          <div>
            <strong>{STAGE_LABELS[stage.mode]}</strong>
            <span>
              {stage.mode === 'ready' && stage.status !== 'ready'
                ? `${props.trainedCount} 组`
                : stageText(stage)}
            </span>
          </div>
          {index < props.stages.length - 1 ? <span className="kb2-training-step__line" /> : null}
        </div>
      ))}
    </div>
  );
}

function SourceTrainingErrorTable(props: {
  source: Source;
  items: TrainingError[];
  loading?: boolean;
  onRetry: (item: TrainingError) => Promise<void>;
  onEdit: (item: TrainingError) => void;
  onDelete: (item: TrainingError) => void;
}) {
  return (
    <div className="kb2-training-error-table-wrap">
      <table className="kb2-table kb2-training-error-table">
        <thead>
          <tr>
            <th>分块号</th>
            <th>训练状态</th>
            <th>报错信息</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {props.items.map((item) => (
            <tr key={item.id}>
              <td>{item.chunkIndex === null ? '-' : item.chunkIndex + 1}</td>
              <td>
                <StatusTag
                  value={STAGE_LABELS[item.stage]}
                  tone={item.status === 'rebuild_failed' ? 'warning' : 'danger'}
                />
              </td>
              <td title={item.error.code}>{trainingErrorText(item.error.code)}</td>
              <td>
                <div className="kb2-training-error-row__actions">
                  <ProductIconButton
                    label="重试"
                    disabled={!item.error.retryable}
                    busy={props.loading}
                    onClick={() => void props.onRetry(item)}
                  >
                    <RepeatIcon boxSize={3.5} />
                  </ProductIconButton>
                  {item.editable ? (
                    <ProductIconButton label="编辑" onClick={() => props.onEdit(item)}>
                      <EditIcon boxSize={3.5} />
                    </ProductIconButton>
                  ) : null}
                  {item.deletable ? (
                    <ProductIconButton
                      label="删除"
                      tone="danger"
                      onClick={() => props.onDelete(item)}
                    >
                      <DeleteIcon boxSize={3.5} />
                    </ProductIconButton>
                  ) : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {props.items.length === 0 && !props.loading ? (
        <ProductEmpty title="暂无训练异常" description="当前来源没有待处理训练异常。" />
      ) : null}
    </div>
  );
}

function useTrainingErrorActions(props: {
  spaceId: string;
  sources: Source[];
  onRefresh: () => void;
}) {
  const toast = useProductToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<{ error: TrainingError; segment: Segment } | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<TrainingError | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const findSegment = async (item: TrainingError) => {
    if (!item.dataId) return null;
    const segments = await productApi.listSegments(item.sourceId);
    return segments.find((segment) => segment.id === item.dataId) ?? null;
  };

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'training-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'training-errors'] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'segments'] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'jobs'] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'sources', props.spaceId] }),
    ]);
    props.onRefresh();
  };

  const retry = async (item: TrainingError) => {
    setBusyId(item.id);
    setError(null);
    try {
      await productApi.retryTrainingErrors(item.sourceId, [item.id]);
      await invalidate();
      toast.success('已提交重试');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusyId(null);
    }
  };

  const retryAll = async (sourceId: string) => {
    setBusyId(`all:${sourceId}`);
    setError(null);
    try {
      const result = await productApi.retryTrainingErrors(sourceId);
      await invalidate();
      if (result.failed > 0) toast.warning('部分训练异常未能提交重试');
      else toast.success('已提交全部重试');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusyId(null);
    }
  };

  const startEdit = async (item: TrainingError) => {
    setBusyId(item.id);
    setError(null);
    try {
      const segment = await findSegment(item);
      if (!segment) throw new Error('训练数据已不存在');
      setEditing({ error: item, segment });
      setQuestion(segment.question || segment.content);
      setAnswer(segment.answer);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusyId(null);
    }
  };

  const saveEdit = async () => {
    if (!editing || !question.trim()) return;
    setBusyId(editing.error.id);
    setError(null);
    try {
      const updated = await updateSegment(editing.segment, {
        question: question.trim(),
        answer: answer.trim(),
      });
      await batchSegments('reindex', [updated]);
      setEditing(null);
      await invalidate();
      toast.success('数据已更新并提交重新训练');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setError(null);
    try {
      if (deleteTarget.dataId) {
        const segment = await findSegment(deleteTarget);
        if (segment) await deleteSegment(segment);
      } else {
        const source = props.sources.find((candidate) => candidate.id === deleteTarget.sourceId);
        if (!source) throw new Error('来源已不存在');
        await deleteSource(source);
      }
      setDeleteTarget(null);
      await invalidate();
      toast.success('删除任务已提交');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusyId(null);
    }
  };

  const modals = (
    <>
      <ProductModal
        open={Boolean(editing)}
        title="编辑训练数据"
        description={editing ? `分块 #${(editing.error.chunkIndex ?? 0) + 1}` : undefined}
        width="800px"
        height="620px"
        onClose={() => !busyId && setEditing(null)}
        footer={
          <>
            <ProductButton onClick={() => setEditing(null)} disabled={Boolean(busyId)}>
              取消
            </ProductButton>
            <ProductButton
              tone="primary"
              busy={Boolean(busyId)}
              disabled={!question.trim()}
              onClick={() => void saveEdit()}
            >
              保存并重试
            </ProductButton>
          </>
        }
      >
        <ProductError error={error} />
        <div className="kb2-form-grid">
          <div className="kb2-form-grid__full">
            <ProductField label="内容">
              <ProductTextarea
                value={question}
                rows={10}
                autoFocus
                onChange={(event) => setQuestion(event.target.value)}
              />
            </ProductField>
          </div>
          {editing?.segment.answer ? (
            <div className="kb2-form-grid__full">
              <ProductField label="答案">
                <ProductTextarea
                  value={answer}
                  rows={6}
                  onChange={(event) => setAnswer(event.target.value)}
                />
              </ProductField>
            </div>
          ) : null}
        </div>
      </ProductModal>
      <ProductModal
        open={Boolean(deleteTarget)}
        title="删除训练异常"
        description={deleteTarget?.dataId ? '删除该分块及其索引。' : '删除该来源及其全部训练数据。'}
        onClose={() => !busyId && setDeleteTarget(null)}
        footer={
          <>
            <ProductButton onClick={() => setDeleteTarget(null)} disabled={Boolean(busyId)}>
              取消
            </ProductButton>
            <ProductButton
              tone="danger"
              busy={Boolean(busyId)}
              onClick={() => void confirmDelete()}
            >
              确认删除
            </ProductButton>
          </>
        }
      >
        <ProductError error={error} />
        <p className="kb2-confirm-copy">删除后会创建真实清理任务，无法自动恢复。</p>
      </ProductModal>
    </>
  );

  return {
    busyId,
    error,
    retry,
    retryAll,
    startEdit,
    requestDelete: setDeleteTarget,
    modals,
  };
}

export function TrainingDialog(props: {
  open: boolean;
  source: Source | null;
  job?: Job;
  space?: KnowledgeSpace;
  sources: Source[];
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<'states' | 'errors'>('states');
  const [jobActionBusy, setJobActionBusy] = useState(false);
  const [jobActionError, setJobActionError] = useState<unknown>(null);
  const [extraSourceErrors, setExtraSourceErrors] = useState<TrainingError[]>([]);
  const [sourceErrorsCursor, setSourceErrorsCursor] = useState<string | null | undefined>(
    undefined,
  );
  const detailQuery = useQuery({
    queryKey: ['kb-product', 'training-detail', props.source?.id],
    queryFn: () => productApi.getTrainingDetail(props.source!.id),
    enabled: props.open && Boolean(props.source),
    refetchInterval: (data) =>
      data?.stages.some((stage) => ['waiting', 'running'].includes(stage.status)) ? 5_000 : false,
  });
  const errorsQuery = useQuery({
    queryKey: ['kb-product', 'training-errors', 'source', props.source?.id],
    queryFn: () => listSourceTrainingErrors(props.source!.id),
    enabled: props.open && tab === 'errors' && Boolean(props.source),
  });
  const actions = useTrainingErrorActions({
    spaceId: props.space?.id ?? '',
    sources: props.sources,
    onRefresh: async () => {
      await Promise.all([detailQuery.refetch(), errorsQuery.refetch()]);
      setExtraSourceErrors([]);
      setSourceErrorsCursor(undefined);
      props.onRefresh();
    },
  });
  useEffect(() => {
    setExtraSourceErrors([]);
    setSourceErrorsCursor(undefined);
  }, [props.source?.id]);
  const errorCount =
    detailQuery.data?.totalErrors ??
    detailQuery.data?.stages.reduce((sum, stage) => sum + stage.errorCount, 0) ??
    0;
  const runJobAction = async () => {
    if (!props.job) return;
    setJobActionBusy(true);
    setJobActionError(null);
    try {
      await controlJob(
        ['leased', 'running'].includes(props.job.status) ? 'pause' : 'retry',
        props.job,
      );
      await detailQuery.refetch();
      props.onRefresh();
    } catch (caught) {
      setJobActionError(caught);
    } finally {
      setJobActionBusy(false);
    }
  };

  return (
    <>
      <ProductModal
        open={props.open}
        title="训练状态"
        description={props.source?.name}
        width="712px"
        height="620px"
        bodyClassName="kb2-training-modal-body"
        onClose={props.onClose}
        footer={
          tab === 'errors' ? (
            <>
              <ProductButton onClick={props.onClose}>取消</ProductButton>
              {props.source && errorCount > 0 ? (
                <ProductButton
                  tone="primary"
                  busy={actions.busyId === `all:${props.source.id}`}
                  onClick={() => void actions.retryAll(props.source!.id)}
                >
                  全部重试
                </ProductButton>
              ) : null}
            </>
          ) : props.job ? (
            <ProductButton tone="primary" busy={jobActionBusy} onClick={() => void runJobAction()}>
              {['leased', 'running'].includes(props.job.status) ? '暂停' : '重试任务'}
            </ProductButton>
          ) : undefined
        }
      >
        <ProductError
          error={actions.error ?? jobActionError ?? detailQuery.error ?? errorsQuery.error}
        />
        <div className="kb2-training-view">
          <div className="kb2-segment-tabs" role="tablist" aria-label="训练状态视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'states'}
              onClick={() => setTab('states')}
            >
              训练状态
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'errors'}
              onClick={() => setTab('errors')}
            >
              异常 ({errorCount})
            </button>
          </div>
          {tab === 'states' ? (
            detailQuery.isLoading ? (
              <ProductSkeleton rows={4} />
            ) : detailQuery.data ? (
              <TrainingStageList
                stages={detailQuery.data.stages}
                trainedCount={detailQuery.data.trainedCount}
              />
            ) : (
              <ProductEmpty title="暂无训练状态" description="当前来源没有可展示的训练阶段。" />
            )
          ) : props.source ? (
            <>
              <SourceTrainingErrorTable
                source={props.source}
                items={[...(errorsQuery.data?.items ?? []), ...extraSourceErrors]}
                loading={errorsQuery.isLoading || Boolean(actions.busyId)}
                onRetry={actions.retry}
                onEdit={(item) => void actions.startEdit(item)}
                onDelete={actions.requestDelete}
              />
              {(
                sourceErrorsCursor === undefined
                  ? errorsQuery.data?.pageInfo?.hasMore
                  : Boolean(sourceErrorsCursor)
              ) ? (
                <ProductButton
                  size="sm"
                  disabled={Boolean(actions.busyId)}
                  onClick={async () => {
                    const cursor =
                      sourceErrorsCursor === undefined
                        ? errorsQuery.data?.pageInfo?.nextCursor
                        : sourceErrorsCursor;
                    if (!cursor) return;
                    const page = await listSourceTrainingErrors(props.source!.id, cursor);
                    setExtraSourceErrors((current) => [...current, ...page.items]);
                    setSourceErrorsCursor(page.pageInfo?.nextCursor ?? null);
                  }}
                >
                  加载更多
                </ProductButton>
              ) : null}
            </>
          ) : null}
        </div>
      </ProductModal>
      {actions.modals}
    </>
  );
}

export function TrainingErrorDialog(props: {
  open: boolean;
  spaceId: string;
  sources: Source[];
  onClose: () => void;
  onRefresh: () => void;
}) {
  const queryClient = useQueryClient();
  const groupsQuery = useQuery({
    queryKey: ['kb-product', 'training-errors', 'space', props.spaceId],
    queryFn: () => listSpaceTrainingErrors(props.spaceId),
    enabled: props.open && Boolean(props.spaceId),
  });
  const [extraGroups, setExtraGroups] = useState<TrainingErrorGroup[]>([]);
  const [nextGroupCursor, setNextGroupCursor] = useState<string | null | undefined>(undefined);
  const [groupLoadBusy, setGroupLoadBusy] = useState(false);
  const actions = useTrainingErrorActions({
    spaceId: props.spaceId,
    sources: props.sources,
    onRefresh: async () => {
      setExtraGroups([]);
      setNextGroupCursor(undefined);
      await queryClient.invalidateQueries({
        queryKey: ['kb-product', 'training-errors', 'space', props.spaceId],
      });
      props.onRefresh();
    },
  });
  const groups = [...(groupsQuery.data?.items ?? []), ...extraGroups].reduce<TrainingErrorGroup[]>(
    (result, group) => {
      const index = result.findIndex((candidate) => candidate.source.id === group.source.id);
      if (index >= 0) result[index] = group;
      else result.push(group);
      return result;
    },
    [],
  );

  const loadMoreGroups = async () => {
    const cursor =
      nextGroupCursor === undefined ? groupsQuery.data?.pageInfo?.nextCursor : nextGroupCursor;
    if (!cursor) return;
    setGroupLoadBusy(true);
    try {
      const page = await listSpaceTrainingErrors(props.spaceId, cursor);
      setExtraGroups((current) => [...current, ...page.items]);
      setNextGroupCursor(page.pageInfo?.nextCursor ?? null);
    } finally {
      setGroupLoadBusy(false);
    }
  };

  const retryAllGroups = async () => {
    const bySource = new Map(groups.map((group) => [group.source.id, group]));
    let cursor =
      nextGroupCursor === undefined ? groupsQuery.data?.pageInfo?.nextCursor : nextGroupCursor;
    while (cursor) {
      const page = await listSpaceTrainingErrors(props.spaceId, cursor);
      for (const group of page.items) bySource.set(group.source.id, group);
      cursor = page.pageInfo?.nextCursor;
    }
    for (const sourceId of bySource.keys()) {
      await actions.retryAll(sourceId);
    }
  };

  return (
    <>
      <ProductModal
        open={props.open}
        title="训练异常列表"
        description="按来源查看失败分块和可执行操作"
        width="800px"
        bodyClassName="kb2-training-errors-modal-body"
        onClose={props.onClose}
        footer={
          <>
            <ProductButton onClick={props.onClose}>关闭</ProductButton>
            {groups.length > 0 ? (
              <ProductButton
                tone="primary"
                busy={Boolean(actions.busyId)}
                onClick={() => void retryAllGroups()}
              >
                全部重试
              </ProductButton>
            ) : null}
          </>
        }
      >
        <ProductError error={actions.error ?? groupsQuery.error} />
        {groupsQuery.isLoading ? (
          <ProductSkeleton rows={4} />
        ) : groups.length === 0 ? (
          <ProductEmpty title="暂无训练异常" description="当前知识库没有待处理训练异常。" />
        ) : (
          <div className="kb2-training-error-groups">
            {groups.map((group, index) => {
              const source = props.sources.find((item) => item.id === group.source.id);
              return (
                <section className="kb2-training-error-group" key={group.source.id}>
                  <header>
                    <strong>
                      {index + 1}. {group.source.name}
                    </strong>
                    <StatusTag value={`${group.errorCount} 条异常`} tone="danger" dot />
                  </header>
                  {source ? (
                    <SourceTrainingErrorTable
                      source={source}
                      items={group.items}
                      loading={Boolean(actions.busyId)}
                      onRetry={actions.retry}
                      onEdit={(item) => void actions.startEdit(item)}
                      onDelete={actions.requestDelete}
                    />
                  ) : null}
                  {group.hasMoreItems && group.nextItemCursor ? (
                    <ProductButton
                      size="sm"
                      disabled={Boolean(actions.busyId)}
                      onClick={async () => {
                        const page = await listSourceTrainingErrors(
                          group.source.id,
                          group.nextItemCursor ?? undefined,
                        );
                        await queryClient.invalidateQueries({
                          queryKey: ['kb-product', 'training-errors', 'space', props.spaceId],
                        });
                        setExtraGroups((current) => {
                          const next = current.filter(
                            (candidate) => candidate.source.id !== group.source.id,
                          );
                          return [
                            ...next,
                            {
                              ...group,
                              items: [...group.items, ...page.items],
                              hasMoreItems: page.pageInfo?.hasMore ?? false,
                              nextItemCursor: page.pageInfo?.nextCursor ?? null,
                            },
                          ];
                        });
                      }}
                    >
                      加载更多
                    </ProductButton>
                  ) : null}
                </section>
              );
            })}
            {(
              nextGroupCursor === undefined
                ? groupsQuery.data?.pageInfo?.hasMore
                : Boolean(nextGroupCursor)
            ) ? (
              <ProductButton busy={groupLoadBusy} onClick={() => void loadMoreGroups()}>
                加载更多来源
              </ProductButton>
            ) : null}
          </div>
        )}
      </ProductModal>
      {actions.modals}
    </>
  );
}
