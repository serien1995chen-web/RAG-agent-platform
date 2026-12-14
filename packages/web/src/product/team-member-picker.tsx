'use client';

import { CloseIcon, SearchIcon } from '@chakra-ui/icons';
import { useEffect, useMemo, useState } from 'react';
import { setDepartmentMembers, setGroupMembers } from './team-api';
import type { TeamDepartment, TeamGroup, TeamMember } from './types';
import {
  ProductButton,
  ProductError,
  ProductIconButton,
  ProductInput,
  ProductModal,
  StatusTag,
} from './ui';

type GroupRole = 'owner' | 'admin' | 'member';

export type TeamMemberPickerTarget =
  | {
      kind: 'department';
      teamId: string;
      departmentId: string;
      name: string;
      version?: number;
    }
  | {
      kind: 'group';
      teamId: string;
      group: TeamGroup;
    };

function initials(name: string) {
  return name.trim().slice(0, 1) || '人';
}

export function TeamMemberPickerDialog(props: {
  target: TeamMemberPickerTarget | null;
  members: TeamMember[];
  departments: TeamDepartment[];
  teamOwner: boolean;
  currentMemberId?: string;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const targetKey =
    props.target?.kind === 'department'
      ? `department:${props.target.departmentId}`
      : props.target?.kind === 'group'
        ? `group:${props.target.group.groupId}:${props.target.group.version}`
        : '';
  const initialMemberIds = useMemo(() => {
    if (!props.target) return [];
    if (props.target.kind === 'group') {
      return props.target.group.members.map((member) => member.memberId);
    }
    const departmentId = props.target.departmentId;
    return props.members
      .filter((member) => member.departmentIds.includes(departmentId))
      .map((member) => member.memberId);
  }, [props.target?.kind, targetKey]);
  const initialRoles = useMemo<Record<string, GroupRole>>(
    () =>
      props.target?.kind === 'group'
        ? Object.fromEntries(
            props.target.group.members.map((member) => [member.memberId, member.role]),
          )
        : {},
    [props.target?.kind, targetKey],
  );

  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(initialMemberIds);
  const [roles, setRoles] = useState<Record<string, GroupRole>>(initialRoles);
  const [hoveredMemberId, setHoveredMemberId] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedKeyword(keyword.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    setKeyword('');
    setDebouncedKeyword('');
    setSelectedIds(initialMemberIds);
    setRoles(initialRoles);
    setHoveredMemberId(undefined);
    setError(null);
  }, [targetKey, initialMemberIds, initialRoles]);

  if (!props.target) return null;
  const target = props.target;

  const activeMembers = props.members.filter((member) => member.status === 'active');
  const memberById = new Map(activeMembers.map((member) => [member.memberId, member]));
  const departmentNameById = new Map(
    props.departments.map((department) => [department.departmentId, department.name]),
  );
  const groupOwnerId = target.kind === 'group' ? target.group.ownerMemberId : undefined;
  const group = target.kind === 'group' ? target.group : undefined;
  const currentGroupRole = group?.members.find(
    (member) => member.memberId === props.currentMemberId,
  )?.role;
  const canManageRoles =
    target.kind === 'department' || props.teamOwner || currentGroupRole === 'owner';
  const normalizedKeyword = debouncedKeyword.toLocaleLowerCase('zh-CN');
  const filteredMembers = activeMembers.filter((member) => {
    if (!normalizedKeyword) return true;
    return [member.name, member.accountId].some((value) =>
      value.toLocaleLowerCase('zh-CN').includes(normalizedKeyword),
    );
  });
  const ownerCount = selectedIds.filter(
    (memberId) => memberId === groupOwnerId || roles[memberId] === 'owner',
  ).length;
  const groupSelectionValid = target.kind !== 'group' || ownerCount === 1;
  const dirty = (() => {
    const sameMembers =
      selectedIds.length === initialMemberIds.length &&
      selectedIds.every((memberId) => initialMemberIds.includes(memberId));
    const sameRoles = selectedIds.every(
      (memberId) => (roles[memberId] ?? 'member') === (initialRoles[memberId] ?? 'member'),
    );
    return !sameMembers || !sameRoles;
  })();

  const toggleMember = (memberId: string) => {
    if (memberId === groupOwnerId) return;
    setSelectedIds((current) => {
      if (current.includes(memberId)) return current.filter((id) => id !== memberId);
      return [...current, memberId];
    });
    setRoles((current) => {
      if (selectedIds.includes(memberId)) {
        const next = { ...current };
        delete next[memberId];
        return next;
      }
      return { ...current, [memberId]: 'member' };
    });
  };

  const toggleAdmin = (memberId: string) => {
    if (!canManageRoles || memberId === groupOwnerId) return;
    setRoles((current) => ({
      ...current,
      [memberId]: current[memberId] === 'admin' ? 'member' : 'admin',
    }));
  };

  const save = async () => {
    if (!dirty || !groupSelectionValid || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (target.kind === 'department') {
        await setDepartmentMembers(target.teamId, target.departmentId, selectedIds);
        await props.onSaved('成员已更新');
      } else {
        await setGroupMembers(
          target.teamId,
          target.group.groupId,
          selectedIds.map((memberId) => ({
            memberId,
            role:
              memberId === groupOwnerId
                ? ('owner' as const)
                : (roles[memberId] ?? ('member' as const)),
          })),
          target.group.version,
        );
        await props.onSaved('群组成员已更新');
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  };

  const contextName = target.kind === 'department' ? target.name : target.group.name;

  return (
    <ProductModal
      open
      title="管理成员"
      onClose={() => {
        if (!saving) props.onClose();
      }}
      width="800px"
      bodyClassName="kb2-member-manager-modal-body"
      contentClassName="kb2-team-modal kb2-member-manager-modal"
      footer={
        <>
          <ProductButton disabled={saving} onClick={props.onClose}>
            关闭
          </ProductButton>
          <ProductButton
            tone="primary"
            busy={saving}
            disabled={!dirty || !groupSelectionValid}
            onClick={() => void save()}
          >
            保存
          </ProductButton>
        </>
      }
    >
      {error ? <ProductError error={error} /> : null}
      <div className="kb2-member-manager" aria-label={`${contextName}成员管理`}>
        <section className="kb2-member-manager__picker">
          <label className="kb2-member-manager__search">
            <SearchIcon boxSize={4} aria-hidden="true" />
            <ProductInput
              value={keyword}
              placeholder="搜索用户名"
              aria-label="搜索成员"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </label>
          <div className="kb2-member-manager__list">
            {filteredMembers.map((member) => {
              const checked = selectedIds.includes(member.memberId);
              const protectedOwner = member.memberId === groupOwnerId;
              const departmentNames = member.departmentIds
                .map((departmentId) => departmentNameById.get(departmentId))
                .filter((name): name is string => Boolean(name));
              return (
                <label
                  className="kb2-member-manager__candidate"
                  key={member.memberId}
                  data-selected={checked || undefined}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={protectedOwner}
                    aria-label={`选择 ${member.name}`}
                    onChange={() => toggleMember(member.memberId)}
                  />
                  <span className="kb2-team-avatar">
                    {member.avatarUrl ? (
                      <img src={member.avatarUrl} alt="" />
                    ) : (
                      initials(member.name)
                    )}
                  </span>
                  <span className="kb2-member-manager__identity">
                    <strong>{member.name}</strong>
                    <small>
                      {departmentNames.length ? departmentNames.join('、') : member.accountId}
                    </small>
                  </span>
                  {protectedOwner ? <StatusTag value="所有者" tone="purple" /> : null}
                </label>
              );
            })}
            {filteredMembers.length === 0 ? (
              <p className="kb2-member-manager__empty">没有匹配的成员</p>
            ) : null}
          </div>
          <span className="kb2-member-manager__loaded">已加载全部</span>
        </section>

        <section className="kb2-member-manager__selected">
          <div className="kb2-member-manager__selected-head">
            <strong>{`已选：${selectedIds.length}`}</strong>
            <span>{contextName}</span>
          </div>
          <div className="kb2-member-manager__selected-list">
            {selectedIds.map((memberId) => {
              const member = memberById.get(memberId);
              if (!member) return null;
              const owner = memberId === groupOwnerId;
              const role = owner ? 'owner' : (roles[memberId] ?? 'member');
              return (
                <div
                  className="kb2-member-manager__selected-row"
                  key={memberId}
                  onMouseEnter={() => setHoveredMemberId(memberId)}
                  onMouseLeave={() => setHoveredMemberId(undefined)}
                  onFocus={() => setHoveredMemberId(memberId)}
                  onBlur={() => setHoveredMemberId(undefined)}
                >
                  <span className="kb2-team-avatar">
                    {member.avatarUrl ? (
                      <img src={member.avatarUrl} alt="" />
                    ) : (
                      initials(member.name)
                    )}
                  </span>
                  <span className="kb2-member-manager__identity">
                    <strong>{member.name}</strong>
                    <small>{member.accountId}</small>
                  </span>
                  {target.kind === 'group' ? (
                    role === 'owner' ? (
                      <StatusTag value="所有者" tone="purple" />
                    ) : role === 'admin' ? (
                      <button
                        type="button"
                        className="kb2-member-manager__role-action"
                        disabled={!canManageRoles}
                        onClick={() => toggleAdmin(memberId)}
                      >
                        管理员
                        {canManageRoles ? <CloseIcon boxSize={2.5} /> : null}
                      </button>
                    ) : hoveredMemberId === memberId && canManageRoles ? (
                      <button
                        type="button"
                        className="kb2-member-manager__role-action is-promote"
                        onClick={() => toggleAdmin(memberId)}
                      >
                        设为管理员
                      </button>
                    ) : (
                      <StatusTag value="成员" />
                    )
                  ) : (
                    <StatusTag value="直属成员" tone="neutral" />
                  )}
                  {!owner ? (
                    <ProductIconButton
                      label={`移除 ${member.name}`}
                      tone="danger"
                      disabled={target.kind === 'group' && !canManageRoles && role !== 'member'}
                      onClick={() => toggleMember(memberId)}
                    >
                      <CloseIcon boxSize={3} />
                    </ProductIconButton>
                  ) : (
                    <span className="kb2-member-manager__protected-slot" aria-hidden="true" />
                  )}
                </div>
              );
            })}
          </div>
          {!groupSelectionValid ? (
            <p className="kb2-field__error" role="alert">
              群组必须且只能保留一名所有者
            </p>
          ) : null}
        </section>
      </div>
    </ProductModal>
  );
}
