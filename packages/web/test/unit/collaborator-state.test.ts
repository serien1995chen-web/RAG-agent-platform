import { describe, expect, it } from 'vitest';
import {
  canAssignPermission,
  canChangeCollaborator,
  collaboratorSignature,
  hasCollaboratorChanges,
} from '../../src/product/collaborator-state';
import { validDepartmentParentIds } from '../../src/product/team-state';
import type { AuthorizationCheck, Collaborator, TeamDepartment } from '../../src/product/types';

const items: Collaborator[] = [
  { subjectType: 'member', subjectId: 'member-a', name: 'A', permission: 'read' },
  { subjectType: 'department', subjectId: 'dept-a', name: 'D', permission: 'write' },
];

function access(overrides: Partial<AuthorizationCheck> = {}): AuthorizationCheck {
  return {
    allowed: true,
    permission: 'manage',
    isOwner: false,
    isTeamOwner: true,
    permissionRevision: 2,
    source: { kind: 'team-owner' },
    ...overrides,
  };
}

describe('collaborator draft state', () => {
  it('detects staged changes without mutating the baseline', () => {
    const draft = items.map((item) =>
      item.subjectId === 'member-a' ? { ...item, permission: 'write' as const } : item,
    );
    expect(collaboratorSignature(items)).not.toBe(collaboratorSignature(draft));
    expect(hasCollaboratorChanges(items, draft)).toBe(true);
    expect(hasCollaboratorChanges(items, [...items].reverse())).toBe(false);
  });

  it('limits manage assignment to the resource owner and protects self changes', () => {
    expect(canAssignPermission(access(), 'manage')).toBe(false);
    expect(canAssignPermission(access({ isOwner: true, permission: 'owner' }), 'manage')).toBe(
      true,
    );
    expect(
      canChangeCollaborator(access({ isOwner: true, permission: 'owner' }), 'member-a', items[0]!),
    ).toBe(false);
  });

  it('excludes a moved department and all of its descendants from parent choices', () => {
    const departments: TeamDepartment[] = [
      {
        departmentId: 'root',
        parentDepartmentId: null,
        path: [],
        name: 'Root',
        description: '',
        memberCount: 0,
        childCount: 1,
        version: 1,
      },
      {
        departmentId: 'child',
        parentDepartmentId: 'root',
        path: ['root'],
        name: 'Child',
        description: '',
        memberCount: 0,
        childCount: 1,
        version: 1,
      },
      {
        departmentId: 'grandchild',
        parentDepartmentId: 'child',
        path: ['root', 'child'],
        name: 'Grandchild',
        description: '',
        memberCount: 0,
        childCount: 0,
        version: 1,
      },
      {
        departmentId: 'other',
        parentDepartmentId: null,
        path: [],
        name: 'Other',
        description: '',
        memberCount: 0,
        childCount: 0,
        version: 1,
      },
    ];
    expect(validDepartmentParentIds(departments, 'root')).toEqual(['other']);
  });
});
