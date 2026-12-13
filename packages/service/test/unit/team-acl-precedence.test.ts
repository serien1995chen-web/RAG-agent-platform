import { describe, expect, it } from 'vitest';
import {
  effectiveEntryPermission,
  effectivePermissionDecision,
} from '../../src/modules/knowledge/domain/permission';

describe('team ACL precedence', () => {
  it('uses a personal ACL even when a group grants a stronger permission', () => {
    expect(
      effectiveEntryPermission({
        entries: [
          { principalType: 'member', principalId: 'member-a', permission: 'read' },
          { principalType: 'group', principalId: 'group-all', permission: 'manage' },
        ],
        memberId: 'member-a',
        workspaceId: 'team-a',
        groupIds: new Set(['group-all']),
        departmentIds: new Set(),
      }),
    ).toBe('read');
  });

  it('unions department ancestors and every matching group when no personal ACL exists', () => {
    expect(
      effectiveEntryPermission({
        entries: [
          { principalType: 'org', principalId: 'parent', permission: 'read' },
          { principalType: 'org', principalId: 'child', permission: 'manage' },
          { principalType: 'group', principalId: 'group-a', permission: 'write' },
          { principalType: 'group', principalId: 'group-b', permission: 'read' },
        ],
        memberId: 'member-b',
        workspaceId: 'team-a',
        groupIds: new Set(['group-a', 'group-b']),
        departmentIds: new Set(['parent', 'child']),
      }),
    ).toBe('manage');
  });

  it('does not grant an unrelated team or principal', () => {
    expect(
      effectiveEntryPermission({
        entries: [
          { principalType: 'member', principalId: 'member-other', permission: 'manage' },
          { principalType: 'group', principalId: 'group-other', permission: 'manage' },
        ],
        memberId: 'member-a',
        workspaceId: 'team-a',
        groupIds: new Set(['group-a']),
        departmentIds: new Set(),
      }),
    ).toBeNull();
  });

  it('reports the winning principal after department and group union', () => {
    expect(
      effectivePermissionDecision({
        entries: [
          { principalType: 'org', principalId: 'parent', permission: 'read' },
          { principalType: 'org', principalId: 'child', permission: 'manage' },
          { principalType: 'group', principalId: 'group-a', permission: 'write' },
        ],
        memberId: 'member-b',
        workspaceId: 'team-a',
        groupIds: new Set(['group-a']),
        departmentIds: new Set(['parent', 'child']),
      }),
    ).toEqual({
      permission: 'manage',
      source: { kind: 'department', principalId: 'child' },
    });
  });

  it('reports a workspace entry when no personal or team principal applies', () => {
    expect(
      effectivePermissionDecision({
        entries: [
          { principalType: 'workspace', principalId: 'team-a', permission: 'read' },
        ],
        memberId: 'member-b',
        workspaceId: 'team-a',
        groupIds: new Set(),
        departmentIds: new Set(),
      }),
    ).toEqual({
      permission: 'read',
      source: { kind: 'workspace', principalId: 'team-a' },
    });
  });
});
