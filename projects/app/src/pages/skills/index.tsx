import {
  AddIcon,
  AttachmentIcon,
  HamburgerIcon,
  ProductAppShell,
  RepeatIcon,
  useEmbeddedFrame,
} from '@kb/web';
import Head from 'next/head';
import { useRouter } from 'next/router';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import styles from '../../styles/skills.module.css';

const CATEGORIES = [
  ['general-office', '通用办公'],
  ['finance', '财务'],
  ['legal', '法务'],
  ['enterprise-management', '企业管理'],
  ['project-management', '项目管理'],
  ['data-analysis', '数据分析'],
  ['human-resources', '人力资源'],
] as const;

const HARNESS_URL = process.env.NEXT_PUBLIC_HARNESS_URL ?? 'http://127.0.0.1:3080/';

interface SkillCard {
  id: string;
  kind: 'market' | 'personal';
  source: 'market' | 'upload' | 'generated';
  name: string;
  runtimeName: string;
  description: string;
  category: string | null;
  version: number;
  sourceVersion: number;
  enabled: boolean;
  installed: boolean;
  updatedAt: string;
}

interface SkillDetail {
  card: SkillCard;
  instructions: string;
}

interface ApiFailure {
  success: false;
  error: { code: string; message: string };
}

class RequestFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface UploadFile {
  file: File;
  path: string;
}

async function api<T>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/v1/skills/${path}`, {
    ...init,
    signal,
    headers: {
      accept: 'application/json',
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json()) as { success: true; data: T } | ApiFailure;
  if (!response.ok || !payload.success) {
    const failure = payload as ApiFailure;
    throw new RequestFailure(
      failure.error?.code ?? 'SKILL_REQUEST_FAILED',
      failure.error?.message ?? '技能请求失败',
    );
  }
  return payload.data;
}

function fileBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const block = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += block) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + block));
  }
  return btoa(binary);
}

function stripFolderRoot(files: UploadFile[]): UploadFile[] {
  if (files.length === 0 || !files.every((item) => item.path.includes('/'))) return files;
  const roots = new Set(files.map((item) => item.path.split('/')[0]));
  if (roots.size !== 1) return files;
  const [root] = roots;
  const prefix = `${root}/`;
  if (!files.every((item) => item.path.startsWith(prefix))) return files;
  return files.map((item) => ({ ...item, path: item.path.slice(prefix.length) }));
}

async function readDroppedEntry(entry: FileSystemEntry, prefix: string): Promise<UploadFile[]> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    return [{ file, path: prefix.length > 0 ? `${prefix}/${file.name}` : file.name }];
  }
  const directory = entry as FileSystemDirectoryEntry;
  const reader = directory.createReader();
  const children = await new Promise<FileSystemEntry[]>((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const read = () => {
      reader.readEntries((entries) => {
        if (entries.length === 0) resolve(all);
        else {
          all.push(...entries);
          read();
        }
      }, reject);
    };
    read();
  });
  const nextPrefix = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;
  const nested = await Promise.all(children.map((child) => readDroppedEntry(child, nextPrefix)));
  return nested.flat();
}

async function readDroppedFiles(event: DragEvent<HTMLDivElement>): Promise<UploadFile[]> {
  const entries = [...event.dataTransfer.items]
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => entry !== null && entry !== undefined);
  if (entries.length === 0) {
    return [...event.dataTransfer.files].map((file) => ({ file, path: file.name }));
  }
  const files = (await Promise.all(entries.map((entry) => readDroppedEntry(entry, '')))).flat();
  return stripFolderRoot(files);
}

function SkillGlyph(props: { readonly compact?: boolean }) {
  return (
    <span className={props.compact ? styles.glyphCompact : styles.glyph} aria-hidden="true">
      <RepeatIcon boxSize={props.compact ? '16px' : '20px'} />
    </span>
  );
}

function Overlay(props: {
  title: string;
  size: 'detail' | 'upload' | 'confirm';
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);
  return (
    <div
      className={styles.backdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section
        className={`${styles.overlay} ${styles[props.size]}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
      >
        {props.children}
      </section>
    </div>
  );
}

function MarketCard(props: {
  card: SkillCard;
  busy: boolean;
  onOpen: () => void;
  onInstall: () => void;
  onUse: () => void;
}) {
  const { card } = props;
  const installed = card.kind === 'personal' || card.installed;
  const action = !installed ? '安装' : '对话';
  const disabled = installed && !card.enabled;
  return (
    <article
      className={styles.marketCard}
      role="button"
      tabIndex={0}
      onClick={props.onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          props.onOpen();
        }
      }}
    >
      <SkillGlyph />
      <div className={styles.marketCopy}>
        <h3>{card.name}</h3>
        <p>{card.description}</p>
      </div>
      <button
        className={styles.cardAction}
        type="button"
        disabled={props.busy || disabled}
        title={disabled ? '请先在更多中开启技能' : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!installed) props.onInstall();
          else props.onUse();
        }}
      >
        {props.busy ? '处理中…' : action}
      </button>
    </article>
  );
}

function ManagedCard(props: {
  card: SkillCard;
  busy: boolean;
  onToggle: (next: boolean) => void;
  onUse: () => void;
  onDelete: () => void;
}) {
  const { card } = props;
  const [menu, setMenu] = useState(false);
  const canDelete = card.kind === 'personal' || card.installed;
  return (
    <article className={styles.managedCard}>
      <div className={styles.managedTop}>
        <SkillGlyph compact />
        <div className={styles.managedCopy}>
          <h3>{card.name}</h3>
          <p>{card.description}</p>
        </div>
        <div className={styles.cardControls}>
          <div className={styles.moreWrap}>
            <button
              type="button"
              className={styles.more}
              aria-label={`${card.name}更多操作`}
              aria-expanded={menu}
              disabled={props.busy}
              onClick={() => setMenu((value) => !value)}
            >
              <HamburgerIcon />
            </button>
            {menu && (
              <div className={styles.moreMenu} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  disabled={props.busy || !card.enabled}
                  title={!card.enabled ? '请先开启技能' : undefined}
                  onClick={() => {
                    setMenu(false);
                    props.onUse();
                  }}
                >
                  在对话中使用
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={props.busy || !canDelete || card.enabled}
                  title={canDelete && card.enabled ? '请先关闭技能再删除' : undefined}
                  onClick={() => {
                    setMenu(false);
                    props.onDelete();
                  }}
                >
                  删除
                </button>
              </div>
            )}
          </div>
          <label
            className={`${styles.sliderSwitch} ${card.enabled ? styles.sliderSwitchOn : ''}`}
            title={props.busy ? '保存中' : card.enabled ? '关闭技能' : '开启技能'}
          >
            <input
              type="checkbox"
              role="switch"
              aria-label={`${card.name}${card.enabled ? '关闭' : '开启'}`}
              checked={card.enabled}
              disabled={props.busy}
              onChange={(event) => props.onToggle(event.target.checked)}
            />
            <span className={styles.sliderTrack} aria-hidden="true" />
          </label>
        </div>
      </div>
    </article>
  );
}

export function SkillsWorkspace(props: { initialMode?: 'market' | 'manage' }) {
  const router = useRouter();
  const embedded = useEmbeddedFrame();
  const mode = props.initialMode ?? (router.pathname.includes('/manage') ? 'manage' : 'market');
  const embedOrigin =
    typeof router.query.embedOrigin === 'string' ? router.query.embedOrigin : null;
  const initialTab = router.query.tab === 'personal' ? 'personal' : 'market';
  const [catalog, setCatalog] = useState<SkillCard[]>([]);
  const [installed, setInstalled] = useState<SkillCard[]>([]);
  const [personal, setPersonal] = useState<SkillCard[]>([]);
  const [category, setCategory] = useState<(typeof CATEGORIES)[number][0]>('general-office');
  const [query, setQuery] = useState('');
  const [manageTab, setManageTab] = useState<'market' | 'personal'>(initialTab);
  const [manageQuery, setManageQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [addMenu, setAddMenu] = useState(false);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailMenu, setDetailMenu] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SkillCard | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFiles, setUploadFiles] = useState<UploadFile[]>([]);
  const [uploadArchive, setUploadArchive] = useState<File | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const routeUrl = (path: string, tab?: string) => {
    const params = new URLSearchParams();
    if (tab) params.set('tab', tab);
    if (embedOrigin) params.set('embedOrigin', embedOrigin);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    void router.push(`${path}${suffix}`);
  };

  const notifyEmbeddedChanged = useCallback(() => {
    if (!embedded || !embedOrigin) return;
    window.parent.postMessage(
      { type: 'dsh:skill-action', version: 1, action: 'skillsChanged' },
      embedOrigin,
    );
  }, [embedOrigin, embedded]);

  const replace = useCallback(
    (changed: SkillCard) => {
      setCatalog((items) => items.map((item) => (item.id === changed.id ? changed : item)));
      setInstalled((items) => {
        if (!changed.installed) return items.filter((item) => item.id !== changed.id);
        return items.some((item) => item.id === changed.id)
          ? items.map((item) => (item.id === changed.id ? changed : item))
          : [changed, ...items];
      });
      setPersonal((items) => items.map((item) => (item.id === changed.id ? changed : item)));
      setDetail((current) =>
        current?.card.id === changed.id ? { ...current, card: changed } : current,
      );
      notifyEmbeddedChanged();
    },
    [notifyEmbeddedChanged],
  );

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams();
        if (query.trim()) params.set('q', query.trim());
        else params.set('category', category);
        const [nextCatalog, nextInstalled, nextPersonal] = await Promise.all([
          api<SkillCard[]>(`catalog?${params.toString()}`, undefined, signal),
          api<SkillCard[]>('market/installed', undefined, signal),
          api<SkillCard[]>('personal', undefined, signal),
        ]);
        setCatalog(nextCatalog);
        setInstalled(nextInstalled);
        setPersonal(nextPersonal);
        notifyEmbeddedChanged();
      } catch (cause) {
        if (!signal?.aborted) setError(cause instanceof Error ? cause.message : '技能加载失败');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [category, notifyEmbeddedChanged, query],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (mode !== 'manage') return;
    if (router.query.tab === 'personal') {
      setManageTab('personal');
    } else if (router.isReady) {
      setManageTab('market');
      if (router.query.tab === 'add') routeUrl('/skills/manage');
    }
  }, [mode, router.isReady, router.query.tab]);

  const openDetail = async (card: SkillCard) => {
    setDetail({ card, instructions: '' });
    setDetailLoading(true);
    try {
      const result = await api<SkillDetail>(
        `detail?id=${encodeURIComponent(card.id)}&kind=${card.kind}`,
      );
      setDetail(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '技能详情加载失败');
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const install = async (card: SkillCard): Promise<SkillCard | null> => {
    setPending(card.id);
    setError('');
    try {
      const changed = await api<SkillCard>('market/install', {
        method: 'POST',
        body: JSON.stringify({ skillId: card.id, expectedVersion: card.version }),
      });
      replace(changed);
      return changed;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '技能安装失败');
      return null;
    } finally {
      setPending(null);
    }
  };

  const toggle = async (card: SkillCard, next: boolean): Promise<SkillCard | null> => {
    setPending(card.id);
    setError('');
    try {
      const changed = await api<SkillCard>(
        `${card.kind === 'market' ? 'market' : 'personal'}/toggle`,
        {
          method: 'POST',
          body: JSON.stringify({
            skillId: card.id,
            enabled: next,
            expectedVersion: card.version,
          }),
        },
      );
      replace(changed);
      return changed;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '技能状态保存失败');
      return null;
    } finally {
      setPending(null);
    }
  };

  const useInChat = (card: SkillCard) => {
    const reference = {
      runtimeName: card.runtimeName,
      name: card.name,
    };
    if (embedded && embedOrigin) {
      window.parent.postMessage(
        { type: 'dsh:skill-action', version: 1, action: 'use', ...reference },
        embedOrigin,
      );
      return;
    }
    const params = new URLSearchParams({
      skillAction: 'use',
      skillId: card.id,
      skillKind: card.kind,
      skillVersion: String(card.sourceVersion),
      skillRuntimeName: card.runtimeName,
      skillName: card.name,
    });
    window.location.assign(`${HARNESS_URL}?${params.toString()}`);
  };

  const createInChat = () => {
    if (embedded && embedOrigin) {
      window.parent.postMessage(
        { type: 'dsh:skill-action', version: 1, action: 'create' },
        embedOrigin,
      );
      return;
    }
    window.location.assign(`${HARNESS_URL}?skillAction=create`);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setPending(deleteTarget.id);
    try {
      await api(deleteTarget.kind === 'market' ? 'market/uninstall' : 'personal/delete', {
        method: 'POST',
        body: JSON.stringify({
          skillId: deleteTarget.id,
          expectedVersion: deleteTarget.version,
        }),
      });
      setDeleteTarget(null);
      setDetail(null);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除技能失败');
      setDeleteTarget(null);
    } finally {
      setPending(null);
    }
  };

  const inspectFiles = (files: UploadFile[], archive: File | null = null) => {
    if (files.length === 0 && archive === null) return;
    setUploadFiles(files);
    setUploadArchive(archive);
    setUploadError('');
  };

  const openFilePicker = () => {
    const input = fileInput.current;
    if (!input) return;
    input.value = '';
    input.click();
  };

  const upload = async () => {
    if (uploadArchive === null && uploadFiles.length === 0) {
      setUploadError('请先拖入或选择技能文件');
      return;
    }
    setUploadBusy(true);
    setUploadError('');
    try {
      let body: Record<string, unknown>;
      if (uploadArchive) {
        if (uploadArchive.size > 6_000_000) throw new Error('压缩包不能超过 6 MB');
        body = {
          source: 'upload',
          archiveBase64: fileBase64(await uploadArchive.arrayBuffer()),
        };
      } else {
        if (uploadFiles.length > 100) throw new Error('一次最多上传 100 个文件');
        let total = 0;
        const files = await Promise.all(
          uploadFiles.map(async ({ file, path }) => {
            if (file.size > 1_048_576) throw new Error(`${file.name} 超过 1 MB`);
            total += file.size;
            if (total > 5_242_880) throw new Error('技能包总大小不能超过 5 MB');
            return { path, contentBase64: fileBase64(await file.arrayBuffer()) };
          }),
        );
        body = { source: 'upload', files };
      }
      await api<SkillCard>('personal', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setUploadOpen(false);
      setUploadFiles([]);
      setUploadArchive(null);
      await refresh();
      routeUrl('/skills/manage', 'personal');
    } catch (cause) {
      setUploadError(cause instanceof Error ? cause.message : '技能上传失败');
    } finally {
      setUploadBusy(false);
    }
  };

  const normalized = manageQuery.trim().toLocaleLowerCase();
  const filteredInstalled = useMemo(
    () =>
      installed.filter(
        (card) =>
          !normalized ||
          `${card.name} ${card.description}`.toLocaleLowerCase().includes(normalized),
      ),
    [installed, normalized],
  );
  const filteredPersonal = useMemo(
    () =>
      personal.filter(
        (card) =>
          !normalized ||
          `${card.name} ${card.description}`.toLocaleLowerCase().includes(normalized),
      ),
    [personal, normalized],
  );

  const headerActions = (
    <>
      {mode === 'market' && (
        <>
          <button
            className={styles.button}
            type="button"
            onClick={() => routeUrl('/skills/manage', 'market')}
          >
            我的技能
          </button>
          <div className={styles.addWrap}>
            <button
              className={styles.primary}
              type="button"
              aria-expanded={addMenu}
              onClick={() => setAddMenu((value) => !value)}
            >
              <AddIcon boxSize="16px" />
              添加技能
            </button>
            {addMenu && (
              <div className={styles.addMenu} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenu(false);
                    createInChat();
                  }}
                >
                  与 Harness 对话新建技能
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenu(false);
                    setUploadOpen(true);
                  }}
                >
                  上传技能
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );

  return (
    <>
      <Head>
        <title>{mode === 'manage' ? '我的技能' : '技能'}</title>
      </Head>
      <ProductAppShell active="skills" title="技能">
        <main className={styles.page}>
          <header className={`${styles.header} ${mode === 'manage' ? styles.manageHeader : ''}`}>
            <div className={styles.headingCopy}>
              <h1>{mode === 'manage' ? '我的技能' : '技能'}</h1>
              <p>
                {mode === 'manage'
                  ? '管理已安装的市场技能和个人技能。'
                  : '按分类浏览技能，查看说明并安装到当前团队。'}
              </p>
            </div>
            <div className={styles.headerActions}>
              {mode === 'manage' ? (
                <button
                  className={styles.backButton}
                  type="button"
                  onClick={() => routeUrl('/skills')}
                >
                  返回技能市场
                </button>
              ) : (
                headerActions
              )}
            </div>
          </header>

          {mode === 'market' ? (
            <>
              <div className={styles.categoryBar} role="tablist" aria-label="技能分类">
                {CATEGORIES.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    className={styles.categoryTab}
                    aria-selected={!query && category === value}
                    onClick={() => {
                      setQuery('');
                      setCategory(value);
                    }}
                  >
                    {label}
                  </button>
                ))}
                <input
                  className={styles.headerSearch}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索全部市场技能"
                  aria-label="搜索全部市场技能"
                />
              </div>
              {error && <div className={styles.error}>{error}</div>}
              {loading ? (
                <div className={styles.loading} role="status">
                  正在加载技能…
                </div>
              ) : catalog.length === 0 ? (
                <div className={styles.empty}>{query ? '没有匹配的技能' : '该分类暂无技能'}</div>
              ) : (
                <div className={styles.marketGrid}>
                  {catalog.map((card) => (
                    <MarketCard
                      key={card.id}
                      card={card}
                      busy={pending === card.id}
                      onOpen={() => {
                        void openDetail(card);
                      }}
                      onInstall={() => {
                        void install(card);
                      }}
                      onUse={() => useInChat(card)}
                    />
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className={styles.manageBar}>
                <div className={styles.manageTabs} role="tablist" aria-label="技能管理">
                  {[
                    ['market', '技能市场'],
                    ['personal', '个人技能'],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      className={styles.categoryTab}
                      aria-selected={manageTab === value}
                      onClick={() => {
                        setManageTab(value as 'market' | 'personal');
                        setManageQuery('');
                        routeUrl('/skills/manage', value);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <input
                  className={styles.headerSearch}
                  value={manageQuery}
                  onChange={(event) => setManageQuery(event.target.value)}
                  placeholder={manageTab === 'market' ? '搜索已安装技能' : '搜索个人技能'}
                  aria-label={manageTab === 'market' ? '搜索已安装技能' : '搜索个人技能'}
                />
              </div>
              {error && <div className={styles.error}>{error}</div>}
              {manageTab === 'market' && (
                <div className={styles.marketGrid}>
                  {filteredInstalled.map((card) => (
                    <ManagedCard
                      key={card.id}
                      card={card}
                      busy={pending === card.id}
                      onToggle={(next) => {
                        void toggle(card, next);
                      }}
                      onUse={() => useInChat(card)}
                      onDelete={() => setDeleteTarget(card)}
                    />
                  ))}
                  {!loading && filteredInstalled.length === 0 && (
                    <div className={styles.empty}>
                      {normalized ? '没有匹配的已安装技能' : '尚未安装市场技能'}
                    </div>
                  )}
                </div>
              )}
              {manageTab === 'personal' && (
                <div className={styles.marketGrid}>
                  {filteredPersonal.map((card) => (
                    <ManagedCard
                      key={card.id}
                      card={card}
                      busy={pending === card.id}
                      onToggle={(next) => {
                        void toggle(card, next);
                      }}
                      onUse={() => useInChat(card)}
                      onDelete={() => setDeleteTarget(card)}
                    />
                  ))}
                  {!loading && filteredPersonal.length === 0 && (
                    <div className={styles.empty}>
                      {normalized ? '没有匹配的个人技能' : '还没有个人技能'}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </ProductAppShell>

      {detail && (
        <Overlay
          title={detail.card.name}
          size="detail"
          onClose={() => {
            setDetail(null);
            setDetailLoading(false);
          }}
        >
          <header className={styles.detailHeader}>
            <SkillGlyph />
            <div>
              <h2>{detail.card.name}</h2>
              <p>{detail.card.description}</p>
            </div>
            <button
              className={styles.iconClose}
              type="button"
              aria-label="关闭"
              onClick={() => setDetail(null)}
            >
              ×
            </button>
          </header>
          <div className={styles.detailBody}>
            {detailLoading ? (
              <div className={styles.loading}>正在加载技能说明…</div>
            ) : (
              <article>{detail.instructions || detail.card.description}</article>
            )}
          </div>
          <footer className={styles.detailFooter}>
            <div className={styles.detailMoreWrap}>
              <button
                className={styles.roundMore}
                type="button"
                aria-label="更多"
                aria-expanded={detailMenu}
                onClick={() => setDetailMenu((value) => !value)}
              >
                <HamburgerIcon />
              </button>
              {detailMenu && (
                <div className={styles.detailMore} role="menu">
                  <div className={styles.detailSwitchRow}>
                    <span>启用技能</span>
                    <label
                      className={`${styles.sliderSwitch} ${detail.card.enabled ? styles.sliderSwitchOn : ''}`}
                    >
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={`启用 ${detail.card.name}`}
                        checked={detail.card.enabled}
                        disabled={pending === detail.card.id}
                        onChange={(event) => {
                          const card = detail.card;
                          if (card.kind === 'market' && !card.installed && event.target.checked) {
                            void install(card);
                          } else {
                            void toggle(card, event.target.checked);
                          }
                        }}
                      />
                      <span className={styles.sliderTrack} aria-hidden="true" />
                    </label>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={
                      detail.card.enabled ||
                      (detail.card.kind === 'market' && !detail.card.installed)
                    }
                    title={detail.card.enabled ? '请先关闭技能再删除' : undefined}
                    onClick={() => {
                      const card = detail.card;
                      setDetail(null);
                      setDetailMenu(false);
                      setDeleteTarget(card);
                    }}
                  >
                    删除
                  </button>
                </div>
              )}
            </div>
            {detail.card.kind === 'market' && !detail.card.installed ? (
              <button
                className={styles.detailPrimary}
                type="button"
                disabled={pending === detail.card.id}
                onClick={() => {
                  void install(detail.card);
                }}
              >
                {pending === detail.card.id ? '正在安装…' : '安装'}
              </button>
            ) : (
              <button
                className={styles.detailPrimary}
                type="button"
                disabled={!detail.card.enabled || pending === detail.card.id}
                title={!detail.card.enabled ? '请先在更多中开启技能' : undefined}
                onClick={() => useInChat(detail.card)}
              >
                在对话中使用
              </button>
            )}
          </footer>
        </Overlay>
      )}

      {deleteTarget && (
        <Overlay title="确认删除技能" size="confirm" onClose={() => setDeleteTarget(null)}>
          <div className={styles.confirmBody}>
            <h2>确认删除技能</h2>
            <p>
              {deleteTarget.kind === 'market'
                ? `确认取消安装“${deleteTarget.name}”？它仍会保留在技能市场。`
                : `确认永久删除“${deleteTarget.name}”？其中的文件和脚本无法恢复。`}
            </p>
            <div className={styles.confirmActions}>
              <button className={styles.button} type="button" onClick={() => setDeleteTarget(null)}>
                取消
              </button>
              <button
                className={styles.danger}
                type="button"
                disabled={pending === deleteTarget.id}
                onClick={() => {
                  void confirmDelete();
                }}
              >
                {deleteTarget.kind === 'market' ? '取消安装' : '永久删除'}
              </button>
            </div>
          </div>
        </Overlay>
      )}

      {uploadOpen && (
        <Overlay
          title="上传技能"
          size="upload"
          onClose={() => {
            if (!uploadBusy) setUploadOpen(false);
          }}
        >
          <header className={styles.modalHeader}>
            <h2>上传技能</h2>
            <button
              className={styles.iconClose}
              type="button"
              aria-label="关闭"
              disabled={uploadBusy}
              onClick={() => setUploadOpen(false)}
            >
              ×
            </button>
          </header>
          <div className={styles.uploadBody}>
            <div
              className={styles.dropZone}
              role="button"
              tabIndex={0}
              aria-label="上传技能"
              onClick={openFilePicker}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                openFilePicker();
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                void readDroppedFiles(event).then((files) => {
                  const first = files[0];
                  const archive =
                    files.length === 1 &&
                    first !== undefined &&
                    first.file.name.toLocaleLowerCase().endsWith('.zip')
                      ? first.file
                      : null;
                  inspectFiles(archive ? [] : files, archive);
                });
              }}
            >
              <AttachmentIcon boxSize="32px" />
              <strong>点击选择文件，或将技能包拖到此处</strong>
              <span>点击支持 Markdown / ZIP；拖拽支持文件、ZIP 和技能文件夹</span>
            </div>
            <input
              ref={fileInput}
              hidden
              type="file"
              aria-label="选择技能文件或 ZIP 压缩包"
              accept=".md,.zip,text/markdown,application/zip"
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.name.toLowerCase().endsWith('.zip')) inspectFiles([], file);
                else inspectFiles(file ? [{ file, path: file.name }] : []);
              }}
            />
            <div className={styles.uploadRules}>
              <p>压缩包或文件夹需包含 SKILL.md 文件</p>
              <p>SKILL.md 需包含 YAML 格式的技能名称和描述</p>
            </div>
            {(uploadArchive || uploadFiles.length > 0) && (
              <div className={styles.uploadSelection}>
                <strong>
                  {uploadArchive ? uploadArchive.name : `已选择 ${uploadFiles.length} 个文件`}
                </strong>
                <button
                  type="button"
                  onClick={() => {
                    setUploadArchive(null);
                    setUploadFiles([]);
                  }}
                >
                  重新选择
                </button>
              </div>
            )}
            {uploadBusy && <div className={styles.progress} />}
            {uploadError && <div className={styles.error}>{uploadError}</div>}
            <div className={styles.uploadActions}>
              <button
                className={styles.button}
                type="button"
                disabled={uploadBusy}
                onClick={() => setUploadOpen(false)}
              >
                取消
              </button>
              <button
                className={styles.primary}
                type="button"
                disabled={uploadBusy || (!uploadArchive && uploadFiles.length === 0)}
                onClick={() => {
                  void upload();
                }}
              >
                {uploadBusy ? '正在上传并校验…' : '上传技能'}
              </button>
            </div>
          </div>
        </Overlay>
      )}
    </>
  );
}

export default function SkillsPage() {
  return <SkillsWorkspace />;
}
