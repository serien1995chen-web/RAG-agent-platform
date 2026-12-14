import { Schema } from 'mongoose';
import { defineKnowledgeIndex } from '../knowledge-define-index';
import {
  knowledgeCommonFields,
  knowledgeSchemaOptions,
  normalizedName,
} from '../knowledge/common.schema';
import type { WorkspaceFields } from '../knowledge/tenant';

interface KnowledgeTeamTimedDoc extends WorkspaceFields {
  createdAt: Date;
  updatedAt: Date;
}

export interface KnowledgeTeamDoc extends KnowledgeTeamTimedDoc {
  name: string;
  ownerMemberId: string;
  status: 'active' | 'archived';
}

export const KnowledgeTeamSchema = new Schema(
  {
    ...knowledgeCommonFields,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    ownerMemberId: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['active', 'archived'],
      required: true,
      default: 'active',
    },
  },
  knowledgeSchemaOptions('knowledge_teams'),
);

defineKnowledgeIndex(KnowledgeTeamSchema, {
  name: 'ux_team_workspace',
  key: { workspaceId: 1 },
  options: { unique: true },
});

export interface KnowledgeTeamMemberDoc extends KnowledgeTeamTimedDoc {
  memberId: string;
  accountId: string;
  name: string;
  avatarUrl: string | null;
  status: 'active' | 'leave';
  joinedAt: Date;
}

export const KnowledgeTeamMemberSchema = new Schema(
  {
    ...knowledgeCommonFields,
    memberId: { type: String, required: true, trim: true },
    accountId: { type: String, required: true, trim: true, maxlength: 256 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    avatarUrl: { type: String, default: null, maxlength: 2048 },
    status: {
      type: String,
      enum: ['active', 'leave'],
      required: true,
      default: 'active',
    },
    joinedAt: { type: Date, required: true },
  },
  knowledgeSchemaOptions('knowledge_team_members'),
);

defineKnowledgeIndex(KnowledgeTeamMemberSchema, {
  name: 'ux_team_member_id',
  key: { workspaceId: 1, memberId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamMemberSchema, {
  name: 'ux_team_member_account',
  key: { workspaceId: 1, accountId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamMemberSchema, {
  name: 'ix_team_member_status',
  key: { workspaceId: 1, status: 1, name: 1 },
});

export interface KnowledgeTeamInvitationDoc extends KnowledgeTeamTimedDoc {
  invitationId: string;
  accountId: string;
  tokenHash: string;
  invitedName: string;
  status: 'pending' | 'accepted' | 'rejected' | 'revoked' | 'expired';
  expiresAt: Date;
  acceptedMemberId: string | null;
  acceptedAt: Date | null;
}

export const KnowledgeTeamInvitationSchema = new Schema(
  {
    ...knowledgeCommonFields,
    invitationId: { type: String, required: true, trim: true },
    accountId: { type: String, required: true, trim: true, maxlength: 256 },
    tokenHash: { type: String, required: true, minlength: 64, maxlength: 64 },
    invitedName: { type: String, required: true, trim: true, maxlength: 120 },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'rejected', 'revoked', 'expired'],
      required: true,
      default: 'pending',
    },
    expiresAt: { type: Date, required: true },
    acceptedMemberId: { type: String, default: null },
    acceptedAt: { type: Date, default: null },
  },
  knowledgeSchemaOptions('knowledge_team_invitations'),
);

defineKnowledgeIndex(KnowledgeTeamInvitationSchema, {
  name: 'ux_team_invitation_id',
  key: { workspaceId: 1, invitationId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamInvitationSchema, {
  name: 'ux_team_invitation_token',
  key: { tokenHash: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamInvitationSchema, {
  name: 'ix_team_invitation_account',
  key: { workspaceId: 1, accountId: 1, status: 1, expiresAt: 1 },
});
defineKnowledgeIndex(KnowledgeTeamInvitationSchema, {
  name: 'ttl_team_invitation',
  key: { expiresAt: 1 },
  options: { expireAfterSeconds: 0 },
});

export interface KnowledgeTeamDepartmentDoc extends KnowledgeTeamTimedDoc {
  departmentId: string;
  parentDepartmentId: string | null;
  path: string[];
  name: string;
  normalizedName: string;
  description: string;
  avatarUrl: string | null;
}

export const KnowledgeTeamDepartmentSchema = new Schema(
  {
    ...knowledgeCommonFields,
    departmentId: { type: String, required: true, trim: true },
    parentDepartmentId: { type: String, default: null },
    path: { type: [String], required: true, default: [] },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    normalizedName: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: '', maxlength: 500 },
    avatarUrl: { type: String, default: null, maxlength: 262144 },
  },
  knowledgeSchemaOptions('knowledge_team_departments'),
);

defineKnowledgeIndex(KnowledgeTeamDepartmentSchema, {
  name: 'ux_team_department_id',
  key: { workspaceId: 1, departmentId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamDepartmentSchema, {
  name: 'ux_team_department_sibling_name',
  key: { workspaceId: 1, parentDepartmentId: 1, normalizedName: 1 },
  options: { unique: true, partialFilterExpression: { deletedAt: null } },
});
defineKnowledgeIndex(KnowledgeTeamDepartmentSchema, {
  name: 'ix_team_department_path',
  key: { workspaceId: 1, path: 1 },
});

export interface KnowledgeTeamDepartmentMemberDoc extends KnowledgeTeamTimedDoc {
  departmentId: string;
  memberId: string;
}

export const KnowledgeTeamDepartmentMemberSchema = new Schema(
  {
    ...knowledgeCommonFields,
    departmentId: { type: String, required: true, trim: true },
    memberId: { type: String, required: true, trim: true },
  },
  knowledgeSchemaOptions('knowledge_team_department_members'),
);

defineKnowledgeIndex(KnowledgeTeamDepartmentMemberSchema, {
  name: 'ux_team_department_member',
  key: { workspaceId: 1, departmentId: 1, memberId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamDepartmentMemberSchema, {
  name: 'ix_team_member_departments',
  key: { workspaceId: 1, memberId: 1, departmentId: 1 },
});

export interface KnowledgeTeamGroupDoc extends KnowledgeTeamTimedDoc {
  groupId: string;
  name: string;
  normalizedName: string;
  ownerMemberId: string;
  avatarUrl: string | null;
}

export const KnowledgeTeamGroupSchema = new Schema(
  {
    ...knowledgeCommonFields,
    groupId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    normalizedName: { type: String, required: true, trim: true, maxlength: 120 },
    ownerMemberId: { type: String, required: true, trim: true },
    avatarUrl: { type: String, default: null, maxlength: 2048 },
  },
  knowledgeSchemaOptions('knowledge_team_groups'),
);

defineKnowledgeIndex(KnowledgeTeamGroupSchema, {
  name: 'ux_team_group_id',
  key: { workspaceId: 1, groupId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamGroupSchema, {
  name: 'ux_team_group_name',
  key: { workspaceId: 1, normalizedName: 1 },
  options: { unique: true, partialFilterExpression: { deletedAt: null } },
});

export interface KnowledgeTeamGroupMemberDoc extends KnowledgeTeamTimedDoc {
  groupId: string;
  memberId: string;
  role: 'owner' | 'admin' | 'member';
}

export const KnowledgeTeamGroupMemberSchema = new Schema(
  {
    ...knowledgeCommonFields,
    groupId: { type: String, required: true, trim: true },
    memberId: { type: String, required: true, trim: true },
    role: {
      type: String,
      enum: ['owner', 'admin', 'member'],
      required: true,
      default: 'member',
    },
  },
  knowledgeSchemaOptions('knowledge_team_group_members'),
);

defineKnowledgeIndex(KnowledgeTeamGroupMemberSchema, {
  name: 'ux_team_group_member',
  key: { workspaceId: 1, groupId: 1, memberId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeTeamGroupMemberSchema, {
  name: 'ix_team_member_groups',
  key: { workspaceId: 1, memberId: 1, groupId: 1 },
});

export function normalizedTeamName(value: string): string {
  return normalizedName(value);
}
