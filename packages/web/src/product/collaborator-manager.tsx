'use client';

import { ChevronRightIcon, CloseIcon, SearchIcon } from '@chakra-ui/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ensureConsoleSession } from '../client/knowledge-client';
import { checkSpacePermission, getAcl, listCollaborators, replaceCollaborators } from './api';
import {
  COLLABORATOR_PERMISSIONS,
  canAssignPermission,
  canChangeCollaborator,
  canEditCollaborators,
  collaboratorKey,
  hasCollaboratorChanges,
} from './collaborator-state';
import { listAllTeamMembers, listDepartments, listGroups } from './team-api';
import type {
  Acl,
  AuthorizationCheck,
  Collaborator,
  KnowledgeSpace,
  Source,
  TeamPrincipal,
} from './types';
import {
  ProductButton,
  ProductError,
  ProductIconButton,
  ProductInput,
  ProductMenu,
  ProductMenuItem,
  ProductModal,
  ProductSkeleton,
  StatusTag,
  useProductToast,
} from './ui';

export interface CollaboratorTarget {
  kind: 'space' | 'directory' | 'source';
  id: string;
  name: string;
  version: number;
  source?: Source;
}

type SubjectType = 'member' | 'department' | 'group';

const TYPE_LABELS: Record<SubjectType, string> = {
  member: '成员',
  department: '部门',
  group: '群组',
};

const TYPE_ICONS: Record<SubjectType, string> = {
  member: '人',
  department: '部',
  group: '组',
};

function permissionLabel(permission: Collaborator['permission']) {
  return COLLABORATOR_PERMISSIONS.find((item) => item.value === permission)?.label ?? permission;
}

function PermissionMenu(props: {
  name: string;
  value: Collaborator['permission'];
  access: AuthorizationCheck | null;
  disabled?: boolean;
  onChange: (permission: Collaborator['permission']) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="kb2-role-trigger"
        disabled={props.disabled}
        aria-label={`${props.name} 的角色：${permissionLabel(props.value)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{permissionLabel(props.value)}</span>
        <ChevronRightIcon boxSize={3.5} transform="rotate(90deg)" />
      </button>
      <ProductMenu
        open={open}
        onClose={() => setOpen(false)}
        triggerElement={triggerRef.current}
        align="right"
      >
        {COLLABORATOR_PERMISSIONS.map((option) => (
          <ProductMenuItem
            key={option.value}
            disabled={!canAssignPermission(props.access, option.value)}
            hint={option.description}
            onClick={() => {
              props.onChange(option.value);
              setOpen(false);
            }}
          >
            <span
              className={
                props.value === option.value ? 'kb2-role-option is-active' : 'kb2-role-option'
              }
            >
              {option.label}
            </span>
          </ProductMenuItem>
        ))}
      </ProductMenu>
    </>
  );
}

export function CollaboratorManagerDialog(props: {
  target: CollaboratorTarget | null;
  space?: KnowledgeSpace;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useProductToast();
  const [baseline, setBaseline] = useState<Collaborator[]>([]);
  const [draft, setDraft] = useState<Collaborator[]>([]);
  const [acl, setAcl] = useState<Acl | null>(null);
  const [access, setAccess] = useState<AuthorizationCheck | null>(null);
  const [currentMemberId, setCurrentMemberId] = useState('');
  const [currentMemberName, setCurrentMemberName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerAvatarUrl, setOwnerAvatarUrl] = useState<string | null>(null);
  const [directoryMembers, setDirectoryMembers] = useState<TeamPrincipal[]>([]);
  const [directoryDepartments, setDirectoryDepartments] = useState<TeamPrincipal[]>([]);
  const [directoryGroups, setDirectoryGroups] = useState<TeamPrincipal[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [category, setCategory] = useState<SubjectType | null>(null);
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<TeamPrincipal[]>([]);
  const [searched, setSearched] = useState(false);
  const teamId = props.space?.workspaceId ?? '';
  const draftKeys = useMemo(() => new Set(draft.map((item) => collaboratorKey(item))), [draft]);
  const showCurrentMember =
    currentMemberId.length > 0 &&
    currentMemberId !== props.space?.ownershipMemberId &&
    !draftKeys.has(
      collaboratorKey({
        subjectType: 'member',
        subjectId: currentMemberId,
      }),
    );
  const editable = props.target?.kind === 'space' && canEditCollaborators(access);
  const dirty = hasCollaboratorChanges(baseline, draft);

  const load = async () => {
    if (!props.target || !teamId) return;
    setLoading(true);
    setError(null);
    try {
      const [nextAcl, nextAccess, session, members, departments, groups] = await Promise.all([
        getAcl(props.target.kind, props.target.id),
        checkSpacePermission(props.space?.id ?? props.target.id, 'read'),
        ensureConsoleSession(),
        listAllTeamMembers(teamId, 'active'),
        listDepartments(teamId),
        listGroups(teamId),
      ]);
      if (session.workspaceId !== teamId) {
        throw new Error('当前知识库团队与登录会话不一致，请重新打开知识库');
      }
      setAcl(nextAcl);
      setAccess(nextAccess);
      const nextDirectoryMembers = members.map((member) => ({
        subjectType: 'member' as const,
        subjectId: member.memberId,
        name: member.name,
        avatarUrl: member.avatarUrl,
      }));
      const nextDirectoryDepartments = departments.items.map((department) => ({
        subjectType: 'department' as const,
        subjectId: department.departmentId,
        name: department.name,
        avatarUrl: department.avatarUrl,
      }));
      const nextDirectoryGroups = groups.items.map((group) => ({
        subjectType: 'group' as const,
        subjectId: group.groupId,
        name: group.name,
        avatarUrl: group.avatarUrl,
      }));
      setDirectoryMembers(nextDirectoryMembers);
      setDirectoryDepartments(nextDirectoryDepartments);
      setDirectoryGroups(nextDirectoryGroups);
      const directory = new Map(
        [...nextDirectoryMembers, ...nextDirectoryDepartments, ...nextDirectoryGroups].map(
          (item) => [collaboratorKey(item), item],
        ),
      );
      setCurrentMemberId(session.memberId);
      setCurrentMemberName(
        directory.get(
          collaboratorKey({
            subjectType: 'member',
            subjectId: session.memberId,
          }),
        )?.name ??
          session.accountName ??
          '当前用户',
      );
      let nextItems: Collaborator[] = [];
      if (props.target.kind === 'space' && canEditCollaborators(nextAccess)) {
        nextItems = (await listCollaborators(props.target.id)).items.map((item) => ({
          ...item,
          name: directory.get(collaboratorKey(item))?.name ?? item.name ?? item.subjectId,
          avatarUrl: directory.get(collaboratorKey(item))?.avatarUrl ?? item.avatarUrl ?? null,
        }));
      } else {
        nextItems = nextAcl.entries
          .filter(
            (entry) =>
              entry.principalType !== 'workspace' &&
              !(
                entry.principalType === 'member' &&
                entry.principalId === props.space?.ownershipMemberId
              ),
          )
          .map((entry) => {
            const subjectType =
              entry.principalType === 'org'
                ? ('department' as const)
                : (entry.principalType as 'member' | 'group');
            const known = directory.get(
              collaboratorKey({ subjectType, subjectId: entry.principalId }),
            );
            return {
              subjectType,
              subjectId: entry.principalId,
              name: known?.name ?? entry.principalId,
              avatarUrl: known?.avatarUrl ?? null,
              permission: entry.permission === 'owner' ? ('manage' as const) : entry.permission,
            };
          });
      }
      setBaseline(nextItems);
      setDraft(nextItems);
      const owner = directory.get(
        collaboratorKey({
          subjectType: 'member',
          subjectId: props.space?.ownershipMemberId ?? '',
        }),
      );
      setOwnerName(owner?.name ?? '知识库所有者');
      setOwnerAvatarUrl(owner?.avatarUrl ?? null);
    } catch (cause) {
      setError(cause);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!props.target) return;
    setCategory(null);
    setKeyword('');
    setResults([]);
    setSearched(false);
    setBaseline([]);
    setDraft([]);
    setAcl(null);
    setAccess(null);
    setCurrentMemberName('');
    setOwnerAvatarUrl(null);
    setDirectoryMembers([]);
    setDirectoryDepartments([]);
    setDirectoryGroups([]);
    void load();
    // The target identity is the reload key.
  }, [props.target?.kind, props.target?.id, teamId]);

  useEffect(() => {
    if (!props.target || (!category && keyword.trim().length === 0)) {
      setResults([]);
      setSearched(false);
      setSearching(false);
      return;
    }
    setSearching(true);
    setSearched(false);
    const timer = window.setTimeout(() => {
      const normalized = keyword.trim().toLocaleLowerCase('zh-CN');
      const candidates = [
        ...(category === null || category === 'member' ? directoryMembers : []),
        ...(category === null || category === 'department' ? directoryDepartments : []),
        ...(category === null || category === 'group' ? directoryGroups : []),
      ];
      setResults(
        candidates.filter(
          (item) =>
            (normalized.length === 0 ||
              item.name.toLocaleLowerCase('zh-CN').includes(normalized)) &&
            !draftKeys.has(collaboratorKey(item)) &&
            !(item.subjectType === 'member' && item.subjectId === props.space?.ownershipMemberId) &&
            !(item.subjectType === 'member' && item.subjectId === currentMemberId),
        ),
      );
      setSearched(true);
      setSearching(false);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    category,
    currentMemberId,
    directoryDepartments,
    directoryGroups,
    directoryMembers,
    draftKeys,
    keyword,
    props.space?.ownershipMemberId,
    props.target,
  ]);

  const add = (item: TeamPrincipal) => {
    setDraft((current) => [
      ...current,
      {
        subjectType: item.subjectType,
        subjectId: item.subjectId,
        name: item.name,
        avatarUrl: item.avatarUrl,
        permission: 'read',
      },
    ]);
    setResults((current) =>
      current.filter((candidate) => collaboratorKey(candidate) !== collaboratorKey(item)),
    );
  };

  const save = async () => {
    if (!props.target || !acl || !dirty || !editable) return;
    setSaving(true);
    setError(null);
    try {
      const next = await replaceCollaborators(
        props.target.id,
        draft.map((item) => ({
          subjectType: item.subjectType,
          subjectId: item.subjectId,
          permission: item.permission,
        })),
        acl.permissionRevision,
      );
      setBaseline(next.items);
      setDraft(next.items);
      toast.success('协作者已更新');
      props.onChanged();
      props.onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  };

  const categoryItems: Array<{ type: SubjectType; label: string }> = [
    { type: 'member', label: '成员' },
    { type: 'department', label: '部门' },
    { type: 'group', label: '群组' },
  ];

  return (
    <ProductModal
      open={Boolean(props.target)}
      title="管理协作者"
      onClose={() => {
        if (!saving) props.onClose();
      }}
      size="lg"
      width="800px"
      bodyClassName="kb2-collaborator-modal-body"
      contentClassName="kb2-collaborator-modal"
      footer={
        <>
          <ProductButton onClick={props.onClose} disabled={saving}>
            取消
          </ProductButton>
          <ProductButton
            tone="primary"
            busy={saving}
            disabled={!editable || !dirty || loading}
            onClick={() => void save()}
          >
            确认
          </ProductButton>
        </>
      }
    >
      {error ? <ProductError error={error} /> : null}
      {loading ? <ProductSkeleton rows={2} /> : null}

      {!loading && !editable ? (
        <section className="kb2-collaborator-readonly">
          <div className="kb2-collaborator-row kb2-collaborator-owner">
            <div className="kb2-collaborator-identity">
              <span className="kb2-collaborator-avatar">
                {ownerAvatarUrl ? <img src={ownerAvatarUrl} alt="" /> : '创'}
              </span>
              <div>
                <strong>{ownerName}</strong>
                <span>知识库所有者</span>
              </div>
            </div>
          </div>
          {showCurrentMember ? (
            <div className="kb2-collaborator-row kb2-collaborator-current">
              <div className="kb2-collaborator-identity">
                <strong>{currentMemberName}</strong>
                <span>当前用户 · 只读保护</span>
              </div>
              <StatusTag value="受保护" tone="neutral" />
            </div>
          ) : null}
          <p>当前资源使用继承权限，或你没有管理该资源协作者的权限。</p>
          {draft.map((item) => (
            <div className="kb2-collaborator-row" key={collaboratorKey(item)}>
              <div className="kb2-collaborator-identity">
                <strong>{item.name}</strong>
                <span>{TYPE_LABELS[item.subjectType]}</span>
              </div>
              <StatusTag value={permissionLabel(item.permission)} tone="info" />
            </div>
          ))}
        </section>
      ) : null}

      {!loading && editable ? (
        <div className="kb2-collaborator-layout">
          <section className="kb2-collaborator-picker" aria-label="协作者候选">
            <div className="kb2-collaborator-search">
              <SearchIcon boxSize={4} />
              <ProductInput
                value={keyword}
                placeholder="搜索成员/部门/群组名称"
                aria-label="搜索成员、部门或群组"
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>

            {category ? (
              <div className="kb2-collaborator-path">
                <button type="button" onClick={() => setCategory(null)}>
                  全部
                </button>
                <ChevronRightIcon boxSize={3} />
                <span>{TYPE_LABELS[category]}</span>
              </div>
            ) : null}

            {!category && keyword.trim().length === 0 ? (
              <div className="kb2-collaborator-categories">
                {categoryItems.map((item) => (
                  <button type="button" key={item.type} onClick={() => setCategory(item.type)}>
                    <span className="kb2-collaborator-avatar">{TYPE_ICONS[item.type]}</span>
                    <span>{item.label}</span>
                    <ChevronRightIcon boxSize={3.5} />
                  </button>
                ))}
              </div>
            ) : (
              <div className="kb2-collaborator-results" aria-busy={searching}>
                {searching ? <p className="kb2-muted">正在搜索…</p> : null}
                {results.map((item) => (
                  <button type="button" key={collaboratorKey(item)} onClick={() => add(item)}>
                    <span className="kb2-collaborator-avatar">
                      {item.avatarUrl ? (
                        <img src={item.avatarUrl} alt="" />
                      ) : (
                        TYPE_ICONS[item.subjectType]
                      )}
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      <small>{TYPE_LABELS[item.subjectType]}</small>
                    </span>
                  </button>
                ))}
                {searched && !searching && results.length === 0 ? (
                  <p className="kb2-collaborator-empty">没有匹配的候选，请调整关键词</p>
                ) : null}
              </div>
            )}
          </section>

          <section className="kb2-collaborator-selected" aria-label="已选协作者">
            <div className="kb2-collaborator-selected__head">
              <strong>{`已选: ${draft.length + 1 + (showCurrentMember ? 1 : 0)}`}</strong>
            </div>
            <div className="kb2-collaborator-cards">
              <div className="kb2-collaborator-row kb2-collaborator-owner">
                <div className="kb2-collaborator-identity">
                  <span className="kb2-collaborator-avatar">
                    {ownerAvatarUrl ? <img src={ownerAvatarUrl} alt="" /> : '创'}
                  </span>
                  <div>
                    <strong>{ownerName}</strong>
                    <span>知识库所有者</span>
                  </div>
                </div>
              </div>
              {showCurrentMember ? (
                <div className="kb2-collaborator-row kb2-collaborator-current">
                  <div className="kb2-collaborator-identity">
                    <span className="kb2-collaborator-avatar">我</span>
                    <div>
                      <strong>{currentMemberName}</strong>
                      <span>当前用户</span>
                    </div>
                  </div>
                  <StatusTag value="受保护" tone="neutral" />
                  <span aria-hidden="true" />
                </div>
              ) : null}
              {draft.map((item) => {
                const changeable = canChangeCollaborator(access, currentMemberId, item);
                return (
                  <div className="kb2-collaborator-row" key={collaboratorKey(item)}>
                    <div className="kb2-collaborator-identity">
                      <span className="kb2-collaborator-avatar">
                        {item.avatarUrl ? (
                          <img src={item.avatarUrl} alt="" />
                        ) : (
                          TYPE_ICONS[item.subjectType]
                        )}
                      </span>
                      <div>
                        <strong>{item.name}</strong>
                        <span>{TYPE_LABELS[item.subjectType]}</span>
                      </div>
                    </div>
                    <PermissionMenu
                      name={item.name}
                      value={item.permission}
                      access={access}
                      disabled={!changeable || saving}
                      onChange={(permission) => {
                        setDraft((current) =>
                          current.map((candidate) =>
                            collaboratorKey(candidate) === collaboratorKey(item)
                              ? { ...candidate, permission }
                              : candidate,
                          ),
                        );
                      }}
                    />
                    <ProductIconButton
                      label={`移除 ${item.name}`}
                      tone="danger"
                      disabled={!changeable || saving}
                      onClick={() => {
                        setDraft((current) =>
                          current.filter(
                            (candidate) => collaboratorKey(candidate) !== collaboratorKey(item),
                          ),
                        );
                      }}
                    >
                      <CloseIcon boxSize={3.5} />
                    </ProductIconButton>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      ) : null}
    </ProductModal>
  );
}
