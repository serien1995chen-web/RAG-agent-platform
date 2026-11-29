'use client';

import { AttachmentIcon, CloseIcon } from '@chakra-ui/icons';
import { Spinner } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { productErrorView } from './api';
import { ProductEmpty, ProductError, ProductIconButton, StatusTag } from './ui';

export interface SourcePreviewItem {
  id: string;
  name: string;
  icon?: ReactNode;
}

export interface SourcePreviewChunk {
  key: string;
  index: number;
  content: ReactNode;
}

export function SourcePreview(props: {
  ariaLabel: string;
  sources: SourcePreviewItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  chunks: SourcePreviewChunk[];
  summary: string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
  notSelectedTitle?: string;
  notSelectedDescription?: string;
}) {
  const selected = props.sources.find((source) => source.id === props.selectedId);
  return (
    <section className="kb2-local-file-preview" aria-label={props.ariaLabel}>
      <div className="kb2-local-file-list">
        <header>
          <strong>文件列表</strong>
          <small>{props.sources.length} 个来源</small>
        </header>
        <div role="listbox" aria-label="选择要预览的来源">
          {props.sources.map((source) => (
            <button
              key={source.id}
              type="button"
              role="option"
              aria-selected={source.id === props.selectedId}
              className={
                source.id === props.selectedId
                  ? 'kb2-local-file-row is-selected'
                  : 'kb2-local-file-row'
              }
              onClick={() => props.onSelect(source.id)}
            >
              {source.icon ?? <AttachmentIcon boxSize={4} />}
              <span>{source.name}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="kb2-local-chunk-preview">
        <header>
          <strong>分块预览</strong>
          <small>{props.summary}</small>
        </header>
        <ProductError error={props.error} onRetry={props.onRetry} />
        <div className="kb2-local-chunk-scroll">
          {!selected ? (
            <ProductEmpty
              title={props.notSelectedTitle ?? '尚未选择来源'}
              description={props.notSelectedDescription ?? '从左侧文件列表选择来源后查看真实分块。'}
            />
          ) : props.loading ? (
            <div className="kb2-center-state" role="status">
              <Spinner size="sm" /> 正在生成真实分块…
            </div>
          ) : props.chunks.length > 0 ? (
            <div className="kb2-chunk-preview-list">
              {props.chunks.map((chunk) => (
                <article className="kb2-chunk-preview" key={chunk.key}>
                  <span>#{chunk.index + 1}</span>
                  <div className="kb2-chunk-markdown">{chunk.content}</div>
                </article>
              ))}
            </div>
          ) : (
            <ProductEmpty
              title={props.emptyTitle ?? '没有可预览内容'}
              description={props.emptyDescription ?? '请返回参数设置检查解析和分块条件后重试。'}
            />
          )}
        </div>
      </div>
    </section>
  );
}

export interface ImportConfirmationItem {
  id: string;
  name: string;
  status: 'waiting' | 'creating' | 'finish' | 'error';
  error?: unknown;
  removable: boolean;
  icon?: ReactNode;
}

export function ImportConfirmation(props: {
  ariaLabel: string;
  items: ImportConfirmationItem[];
  busy?: boolean;
  onRemove: (id: string) => void;
}) {
  const statusOf = (status: ImportConfirmationItem['status']) => {
    if (status === 'finish') return { label: '完成', tone: 'success' as const };
    if (status === 'creating') return { label: '创建中', tone: 'info' as const };
    if (status === 'error') return { label: '错误', tone: 'danger' as const };
    return { label: '等待中', tone: 'neutral' as const };
  };
  return (
    <section className="kb2-import-upload-confirmation" aria-label={props.ariaLabel}>
      <div className="kb2-table-wrap">
        <table className="kb2-table">
          <thead>
            <tr>
              <th>来源名</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {props.items.map((item) => {
              const status = statusOf(item.status);
              const error = item.error ? productErrorView(item.error) : null;
              return (
                <tr key={item.id} data-testid="b10-url-submit-row">
                  <td>
                    <span className="kb2-import-upload-confirmation__name">
                      {item.icon ?? <AttachmentIcon boxSize={4} />}
                      <span>{item.name}</span>
                    </span>
                  </td>
                  <td>
                    <StatusTag value={status.label} tone={status.tone} />
                    {error ? (
                      <small
                        className="kb2-import-upload-confirmation__error"
                        title={error.code ? `${error.message} · ${error.code}` : error.message}
                      >
                        {error.message}
                      </small>
                    ) : null}
                  </td>
                  <td>
                    <ProductIconButton
                      label={`移除 ${item.name}`}
                      tone="danger"
                      disabled={props.busy || !item.removable}
                      onClick={() => props.onRemove(item.id)}
                    >
                      <CloseIcon boxSize={3} />
                    </ProductIconButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
