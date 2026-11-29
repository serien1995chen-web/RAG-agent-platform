'use client';

import {
  AddIcon,
  CheckIcon,
  ChevronLeftIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  RepeatIcon,
  WarningIcon,
} from '@chakra-ui/icons';
import { Spinner } from '@chakra-ui/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { S7MarkdownRenderer } from '../components/s7-markdown-renderer';
import { batchSegments, batchUpsertSegments, deleteSegment, productApi } from './api';
import {
  segmentDisplayContent,
  processingModelLabel,
  sourceKindLabel,
  sourceStatusView,
} from './dataset-detail-state';
import { SegmentEditorModal, SegmentImage } from './segment-editor';
import type { BatchResult, KnowledgeSpace, Segment, Source } from './types';
import {
  ProductButton,
  ProductCheckbox,
  ProductEmpty,
  ProductError,
  ProductField,
  ProductIconButton,
  ProductModal,
  ProductInput,
  ProductPage,
  ProductPageHeader,
  ProductSearchBox,
  ProductSkeleton,
  ProductTextarea,
  ProductTypeIcon,
  StatusTag,
  formatBytes,
  productTypeOf,
  useProductToast,
} from './ui';

const PAGE_SIZE = 20;

export function DataWorkspace(props: {
  space?: KnowledgeSpace;
  sourceId: string;
  onBack: () => void;
  onRetrain: () => void;
}) {
  const toast = useProductToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSegment, setEditingSegment] = useState<Segment | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Segment | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState<unknown>(null);
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const [batchUpsertOpen, setBatchUpsertOpen] = useState(false);
  const [batchUpsertText, setBatchUpsertText] = useState('');
  const [batchRetryTexts, setBatchRetryTexts] = useState<string[]>([]);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleteText, setBatchDeleteText] = useState('');
  const [capabilityMessage, setCapabilityMessage] = useState('');

  const sourceQuery = useQuery({
    queryKey: ['kb-product', 'source', props.sourceId],
    queryFn: () => productApi.getSource(props.sourceId),
    enabled: Boolean(props.sourceId),
  });
  const segmentsQuery = useQuery({
    queryKey: ['kb-product', 'segments', props.sourceId],
    queryFn: () => productApi.listSegments(props.sourceId),
    enabled: Boolean(props.sourceId),
    refetchInterval: (data) =>
      data?.some((segment) =>
        ['pending', 'indexing', 'rebuilding', 'rebuild_failed'].includes(segment.indexStatus),
      )
        ? 10_000
        : false,
    refetchIntervalInBackground: false,
  });
  const tagsQuery = useQuery({
    queryKey: ['kb-product', 'tags', props.space?.id],
    queryFn: () => productApi.listTags(props.space!.id),
    enabled: Boolean(props.space?.id),
  });
  const source = sourceQuery.data;
  const sourceMetadata = source?.metadata ?? {};
  const originalUrl =
    typeof sourceMetadata.originalUrl === 'string' ? sourceMetadata.originalUrl : null;
  const pageSelector = typeof sourceMetadata.selector === 'string' ? sourceMetadata.selector : null;
  const extractedContentHash =
    typeof sourceMetadata.extractedContentHash === 'string'
      ? sourceMetadata.extractedContentHash
      : typeof source?.contentHash === 'string'
        ? source.contentHash
        : null;
  const segments = segmentsQuery.data ?? [];
  const tags = tagsQuery.data ?? [];
  const tagById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);
  const filteredSegments = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase('zh-CN');
    if (!keyword) return segments;
    return segments.filter((segment) => {
      const display = segmentDisplayContent(segment);
      return `${display.question} ${display.answer} ${segment.content}`
        .toLocaleLowerCase('zh-CN')
        .includes(keyword);
    });
  }, [search, segments]);
  const visibleSegments = filteredSegments.slice(0, visibleCount);
  const selectedSegments = segments.filter((segment) => selectedIds.includes(segment.id));
  const indexedCount = segments.filter((segment) => segment.indexStatus === 'indexed').length;
  const status = sourceStatusView(source?.processingStatus ?? '');
  const canRetrain =
    source?.effectivePermission === 'write' ||
    source?.effectivePermission === 'manage' ||
    source?.effectivePermission === 'owner';

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'source', props.sourceId] }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'segments', props.sourceId] }),
      queryClient.invalidateQueries({
        queryKey: ['kb-product', 'sources', source?.knowledgeSpaceId],
      }),
      queryClient.invalidateQueries({ queryKey: ['kb-product', 'jobs'] }),
    ]);
  };

  const openCreate = () => {
    if (source?.kind === 'image') {
      setCapabilityMessage(
        '当前 Segment 合同没有新增图片的分块接口。请在 Import 的“图片集合”来源中上传图片。',
      );
      return;
    }
    setEditingSegment(null);
    setEditorOpen(true);
  };

  const openEdit = (segment: Segment) => {
    if (['pending', 'indexing', 'rebuilding'].includes(segment.indexStatus)) {
      toast.warning('数据索引中，暂不可更改');
      return;
    }
    setEditingSegment(segment);
    setEditorOpen(true);
  };

  const removeSegment = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteSegment(deleteTarget);
      await invalidate();
      setDeleteTarget(null);
      toast.success('删除成功');
    } catch (caught) {
      setDeleteError(caught);
    } finally {
      setDeleteBusy(false);
    }
  };

  const runBatch = async (action: 'delete' | 'reindex') => {
    if (selectedSegments.length === 0) return;
    setBatchBusy(true);
    setBatchError(null);
    try {
      const result = await batchSegments(action, selectedSegments);
      setBatchResult(result);
      const failedIds = result.items.filter((item) => !item.success).map((item) => item.id);
      setSelectedIds(failedIds);
      await invalidate();
      if (result.failed === 0) {
        setBatchMode(false);
        toast.success(action === 'delete' ? '删除成功' : '已提交重建索引');
      } else {
        toast.warning('批量操作部分失败');
      }
    } catch (caught) {
      setBatchError(caught);
    } finally {
      setBatchBusy(false);
    }
  };

  const runBatchUpsert = async (retryTexts?: string[]) => {
    const texts = (retryTexts ?? batchUpsertText.split(/\r?\n/))
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (texts.length === 0 || texts.length > 200) return;
    setBatchBusy(true);
    setBatchError(null);
    setBatchResult(null);
    try {
      const result = await batchUpsertSegments(
        props.sourceId,
        texts.map((text) => ({
          question: text,
          answer: '',
          segmentType: 'chunk' as const,
          searchEnabled: true,
        })),
      );
      setBatchResult(result);
      const failedIndexes = result.items
        .filter((item) => !item.success)
        .map((item) => item.index)
        .filter((index): index is number => index !== undefined);
      setBatchRetryTexts(
        failedIndexes
          .map((index) => texts[index])
          .filter((value): value is string => Boolean(value)),
      );
      await invalidate();
      if (result.failed === 0) {
        toast.success(`已提交 ${result.succeeded} 项`);
        setBatchUpsertText('');
      } else {
        toast.warning('批量插入部分失败');
      }
    } catch (caught) {
      setBatchError(caught);
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <ProductPage className="kb2-data-page">
      <ProductPageHeader
        breadcrumbs={
          <button type="button" onClick={props.onBack}>
            {props.space?.name ?? '知识库'}
          </button>
        }
        title={
          <div className="kb2-data-title">
            <ProductTypeIcon kind={productTypeOf(source?.kind).kind} />
            <span>{source?.name ?? '数据'}</span>
            <StatusTag value={status.label} tone={status.tone} dot />
          </div>
        }
        description={source ? sourceKindLabel(source.kind) : ''}
        actions={
          <>
            <ProductButton onClick={props.onBack}>
              <ChevronLeftIcon boxSize={3.5} />
              返回
            </ProductButton>
            <ProductButton
              onClick={() => {
                setCapabilityMessage(
                  '当前后端没有分块 CSV 导出接口。此按钮保留设计，但不会用原文件下载冒充分块导出。',
                );
              }}
            >
              <DownloadIcon boxSize={3.5} />
              导出分块
            </ProductButton>
            {canRetrain ? (
              <ProductButton onClick={props.onRetrain}>
                <RepeatIcon boxSize={3.5} />
                调整训练参数
              </ProductButton>
            ) : null}
            <ProductButton tone="primary" onClick={openCreate}>
              <AddIcon boxSize={3.5} />
              插入
            </ProductButton>
          </>
        }
      />

      <ProductError
        error={sourceQuery.error ?? segmentsQuery.error ?? batchError}
        onRetry={() => {
          void sourceQuery.refetch();
          void segmentsQuery.refetch();
        }}
      />
      {capabilityMessage ? (
        <div className="kb2-error-panel" role="alert">
          <WarningIcon boxSize={4} />
          <div>
            <strong>后端能力未实现</strong>
            <span>{capabilityMessage}</span>
          </div>
          <ProductButton size="sm" onClick={() => setCapabilityMessage('')}>
            关闭
          </ProductButton>
        </div>
      ) : null}

      <div className="kb2-data-layout">
        <section className="kb2-data-panel" aria-label="Data 列表">
          <div className="kb2-data-head">
            <div>
              <strong>{segments.length}</strong>
              <span>条数据</span>
              <strong>{indexedCount}</strong>
              <span>条已索引</span>
            </div>
            <div className="kb2-toolbar__controls">
              <ProductSearchBox
                value={search}
                onChange={(value) => {
                  setSearch(value);
                  setVisibleCount(PAGE_SIZE);
                }}
                placeholder="搜索数据块"
              />
              <ProductButton
                tone={batchMode ? 'primary' : 'secondary'}
                onClick={() => {
                  setBatchMode((value) => !value);
                  setSelectedIds([]);
                }}
              >
                <CheckIcon boxSize={3.5} />
                批量管理
              </ProductButton>
            </div>
          </div>

          {segmentsQuery.isLoading ? (
            <div className="kb2-data-skeleton">
              <ProductSkeleton rows={3} />
            </div>
          ) : filteredSegments.length === 0 ? (
            <ProductEmpty
              title={search ? '没有匹配的数据块' : '这个集合还没有数据'}
              description={
                search ? '清空搜索条件后查看全部数据。' : '通过“插入”或 Import 添加数据。'
              }
            />
          ) : (
            <div className="kb2-data-list">
              {visibleSegments.map((segment, index) => {
                const display = segmentDisplayContent(segment);
                const status = segmentStatusView(segment.indexStatus);
                const selected = selectedIds.includes(segment.id);
                return (
                  <article
                    key={segment.id}
                    className={`kb2-data-card kb2-data-card--${index % 2 === 0 ? 'a' : 'b'}${selected ? ' is-selected' : ''}`}
                    onClick={() => {
                      if (batchMode) {
                        setSelectedIds((current) =>
                          selected
                            ? current.filter((id) => id !== segment.id)
                            : [...current, segment.id],
                        );
                        return;
                      }
                      openEdit(segment);
                    }}
                  >
                    <div className="kb2-data-card__meta">
                      {batchMode ? (
                        <span onClick={(event) => event.stopPropagation()}>
                          <ProductCheckbox
                            checked={selected}
                            onChange={(checked) =>
                              setSelectedIds((current) =>
                                checked
                                  ? [...new Set([...current, segment.id])]
                                  : current.filter((id) => id !== segment.id),
                              )
                            }
                            label={`选择数据块 ${segment.order + 1}`}
                          />
                        </span>
                      ) : (
                        <span className="kb2-data-order">#{segment.order + 1}</span>
                      )}
                      <span className="kb2-inline-code">{segment.id}</span>
                      <StatusTag value={status.label} tone={status.tone} dot />
                    </div>
                    {segment.imageBlobRefId ? (
                      <SegmentImage
                        blobId={segment.imageBlobRefId}
                        alt={`数据块 ${segment.order + 1}`}
                      />
                    ) : null}
                    <S7MarkdownRenderer className="kb2-data-content kb2-chunk-markdown">
                      {display.question}
                    </S7MarkdownRenderer>
                    {display.answer ? (
                      <div className="kb2-data-answer">
                        <span>答案</span>
                        <S7MarkdownRenderer className="kb2-chunk-markdown">
                          {display.answer}
                        </S7MarkdownRenderer>
                      </div>
                    ) : null}
                    <div className="kb2-data-card__footer">
                      <span>
                        {segment.content.replace(/\s+/g, ' ').length} 字符 · 版本 {segment.version}
                      </span>
                      {!batchMode ? (
                        <span
                          className="kb2-row-actions"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <ProductIconButton
                            label={`编辑数据块 ${segment.order + 1}`}
                            onClick={() => openEdit(segment)}
                          >
                            <EditIcon boxSize={3.5} />
                          </ProductIconButton>
                          <ProductIconButton
                            label={`删除数据块 ${segment.order + 1}`}
                            tone="danger"
                            onClick={() => setDeleteTarget(segment)}
                          >
                            <DeleteIcon boxSize={3.5} />
                          </ProductIconButton>
                        </span>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {visibleCount < filteredSegments.length ? (
            <div className="kb2-load-more">
              <ProductButton onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}>
                加载更多（剩余 {filteredSegments.length - visibleCount}）
              </ProductButton>
            </div>
          ) : null}
        </section>

        <aside className="kb2-meta-panel" aria-label="数据元信息">
          <h2>元数据</h2>
          <InfoRow label="集合 ID" value={source?.id ?? props.sourceId} />
          <InfoRow label="数据来源" value={source ? sourceMetadataSourceLabel(source.kind) : '-'} />
          <InfoRow label="数据集名称" value={source?.name ?? '-'} />
          {source?.kind !== 'image' ? (
            <InfoRow label="来源大小" value={source ? formatBytes(source.sizeBytes) : '-'} />
          ) : null}
          <InfoRow label="创建时间" value={formatSourceMetadataTime(source?.createdAt)} />
          <InfoRow label="更新时间" value={formatSourceMetadataTime(source?.updatedAt)} />
          {source?.kind !== 'image' ? (
            <>
              <InfoRow
                label="PDF增强解析"
                value={formatBooleanMetadata(source?.parseConfig?.customPdfParse)}
              />
              <InfoRow
                label="原文长度"
                value={
                  typeof source?.rawTextLength === 'number' ? String(source.rawTextLength) : '-'
                }
              />
            </>
          ) : null}
          <InfoRow
            label="处理模式"
            value={source ? processingModelLabel(source.processingModel) : '-'}
          />
          {source?.kind !== 'image' ? (
            <>
              <InfoRow
                label="将标题加入索引"
                value={formatBooleanMetadata(source?.chunkSettings?.indexPrefixTitle)}
              />
              <InfoRow
                label="图片索引"
                value={formatBooleanMetadata(source?.chunkSettings?.imageIndex)}
              />
              <InfoRow
                label="自动生成补充索引"
                value={formatBooleanMetadata(source?.chunkSettings?.autoIndexes)}
              />
              <InfoRow
                label="分块大小"
                value={formatMetadataNumber(source?.chunkSettings?.chunkSize)}
              />
              <InfoRow
                label="索引大小"
                value={formatMetadataNumber(source?.chunkSettings?.indexSize)}
              />
            </>
          ) : null}
          <InfoRow
            label="集合标签"
            value={
              source?.tagValues?.length
                ? source.tagValues
                    .map((tag) => {
                      const label = tagById.get(tag.tagId)?.label ?? tag.tagId;
                      return `${label}:${formatTagValue(tag.value)}`;
                    })
                    .join(', ')
                : '-'
            }
            wrap
          />
          {source?.kind === 'url' ? (
            <div className="kb2-info-group">
              <h3>网页来源</h3>
              <InfoRow label="原始网页 URL" value={originalUrl ?? '—'} wrap />
              <InfoRow label="网页选择器" value={pageSelector ?? '—'} wrap />
              <InfoRow label="抽取正文 hash" value={extractedContentHash ?? '—'} wrap />
            </div>
          ) : null}
          <div className="kb2-info-group">
            <h3>Source 权限</h3>
            <ProductButton size="sm" className="kb2-full-button" onClick={props.onBack}>
              返回 Collection 管理权限
            </ProductButton>
          </div>
        </aside>
      </div>

      {batchMode && selectedIds.length > 0 ? (
        <div className="kb2-batch-bar" role="region" aria-label="Data 批量操作">
          <span className="kb2-batch-bar__count">已选择 {selectedIds.length} 条数据</span>
          <ProductButton
            busy={batchBusy}
            onClick={() => {
              setBatchError(null);
              setBatchResult(null);
              setBatchRetryTexts([]);
              setBatchUpsertOpen(true);
            }}
          >
            批量插入
          </ProductButton>
          <ProductButton busy={batchBusy} onClick={() => void runBatch('reindex')}>
            重建索引
          </ProductButton>
          <ProductButton
            tone="danger"
            busy={batchBusy}
            onClick={() => {
              setBatchDeleteText('');
              setBatchDeleteOpen(true);
            }}
          >
            批量删除
          </ProductButton>
          <ProductButton tone="secondary" onClick={() => setSelectedIds([])}>
            清空选择
          </ProductButton>
        </div>
      ) : null}
      {batchResult ? (
        <div className="kb2-note" role="status">
          批量操作结果：成功 {batchResult.succeeded} 项，失败 {batchResult.failed} 项。
        </div>
      ) : null}

      <SegmentEditorModal
        open={editorOpen}
        spaceId={props.space?.id ?? ''}
        sourceId={props.sourceId}
        segment={editingSegment}
        onClose={() => setEditorOpen(false)}
        onSaved={() => void invalidate()}
        onChanged={() => void invalidate()}
      />

      <ProductModal
        open={Boolean(deleteTarget)}
        title="删除数据"
        description="删除后无法自动恢复。"
        onClose={() => !deleteBusy && setDeleteTarget(null)}
        footer={
          <>
            <ProductButton onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
              取消
            </ProductButton>
            <ProductButton tone="danger" busy={deleteBusy} onClick={() => void removeSegment()}>
              确认删除
            </ProductButton>
          </>
        }
      >
        <p className="kb2-confirm-copy">
          确认删除数据块 <strong>#{deleteTarget?.order ? deleteTarget.order + 1 : ''}</strong>？
        </p>
        <ProductError error={deleteError} />
      </ProductModal>

      <ProductModal
        open={batchUpsertOpen}
        title="批量插入数据"
        description={`目标：${source?.name ?? props.sourceId}`}
        size="lg"
        onClose={() => !batchBusy && setBatchUpsertOpen(false)}
        footer={
          <>
            <ProductButton disabled={batchBusy} onClick={() => setBatchUpsertOpen(false)}>
              关闭
            </ProductButton>
            {batchRetryTexts.length > 0 ? (
              <ProductButton busy={batchBusy} onClick={() => void runBatchUpsert(batchRetryTexts)}>
                重试失败项（{batchRetryTexts.length}）
              </ProductButton>
            ) : null}
            <ProductButton
              tone="primary"
              busy={batchBusy}
              disabled={
                batchUpsertText
                  .split(/\r?\n/)
                  .map((entry) => entry.trim())
                  .filter(Boolean).length === 0
              }
              onClick={() => void runBatchUpsert()}
            >
              提交批量插入
            </ProductButton>
          </>
        }
      >
        <div className="kb2-batch-upsert">
          <ProductField label="批量分块内容（每行一条）">
            <ProductTextarea
              value={batchUpsertText}
              onChange={(event) => {
                setBatchUpsertText(event.target.value);
                setBatchResult(null);
                setBatchRetryTexts([]);
              }}
              rows={8}
            />
          </ProductField>
          {batchBusy ? (
            <div role="status" className="kb2-note">
              <Spinner size="sm" /> 正在向目标 Source 提交批量请求…
            </div>
          ) : null}
          <ProductError error={batchError} />
          {batchResult ? (
            <section aria-label="批量插入结果">
              <div className="kb2-info-group">
                <div className="kb2-info-line">
                  <span>处理结果</span>
                  <strong>
                    共 {batchResult.requested} 项，成功 {batchResult.succeeded}，失败{' '}
                    {batchResult.failed}
                  </strong>
                </div>
              </div>
              <div className="kb2-table" role="table" aria-label="批量插入逐项结果">
                {batchResult.items.map((item, index) => (
                  <div
                    className="kb2-catalog-row"
                    role="row"
                    key={`${item.id}-${item.index ?? index}`}
                  >
                    <span role="cell">第 {(item.index ?? index) + 1} 项</span>
                    <StatusTag
                      value={item.success ? '已提交索引' : (item.code ?? '失败')}
                      tone={item.success ? 'success' : 'danger'}
                      dot
                    />
                    {item.jobIds?.length || item.jobId ? (
                      <small role="cell">
                        Job {(item.jobIds ?? [item.jobId]).filter(Boolean).join(', ')}
                      </small>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </ProductModal>

      <ProductModal
        open={batchDeleteOpen}
        title="批量删除数据"
        description={`将删除 ${selectedSegments.length} 条数据`}
        onClose={() => !batchBusy && setBatchDeleteOpen(false)}
        footer={
          <>
            <ProductButton onClick={() => setBatchDeleteOpen(false)} disabled={batchBusy}>
              取消
            </ProductButton>
            <ProductButton
              tone="danger"
              busy={batchBusy}
              disabled={batchDeleteText !== '确认删除'}
              onClick={() => {
                setBatchDeleteOpen(false);
                void runBatch('delete');
              }}
            >
              确认删除
            </ProductButton>
          </>
        }
      >
        <p className="kb2-confirm-copy">
          请输入 <strong>确认删除</strong> 以确认。
        </p>
        <ProductField label="确认文本">
          <ProductInput
            value={batchDeleteText}
            onChange={(event) => setBatchDeleteText(event.target.value)}
          />
        </ProductField>
        <ProductError error={batchError} />
      </ProductModal>
    </ProductPage>
  );
}

function InfoRow(props: { label: string; value: string; wrap?: boolean }) {
  return (
    <div className={`kb2-info-line${props.wrap ? ' kb2-info-line--wrap' : ''}`}>
      <span>{props.label}</span>
      <strong title={props.value}>{props.value}</strong>
    </div>
  );
}

function segmentStatusView(status: string) {
  if (status === 'indexed') return { label: '已索引', tone: 'success' as const };
  if (status === 'error' || status === 'rebuild_failed')
    return { label: '索引异常', tone: 'danger' as const };
  if (status === 'rebuilding') return { label: '重建索引中', tone: 'purple' as const };
  if (status === 'indexing') return { label: '索引中', tone: 'info' as const };
  return { label: '待索引', tone: 'neutral' as const };
}

function formatTagValue(value: unknown) {
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function sourceMetadataSourceLabel(kind: Source['kind']) {
  const labels: Record<Source['kind'], string> = {
    file: '本地文件',
    text: '自定义文本',
    url: '网页链接',
    template: '模板导入',
    backup: '备份导入',
    api_library: 'API 文件库',
    feishu: '飞书',
    yuque: '语雀',
    dingtalk: '钉钉',
    image: '图片数据集',
  };
  return labels[kind] ?? '-';
}

function formatSourceMetadataTime(value: string | undefined) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('zh-CN');
}

function formatBooleanMetadata(value: unknown) {
  if (typeof value !== 'boolean') return '-';
  return value ? '是' : '否';
}

function formatMetadataNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '-';
}
