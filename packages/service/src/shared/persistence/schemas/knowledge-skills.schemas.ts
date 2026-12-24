import { Schema } from 'mongoose';
import { defineKnowledgeIndex } from '../knowledge-define-index';

export const SKILL_CATEGORIES = [
  'general-office',
  'finance',
  'legal',
  'enterprise-management',
  'project-management',
  'data-analysis',
  'human-resources',
] as const;

export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export interface KnowledgeSkillFile {
  path: string;
  content: Buffer;
}

export interface KnowledgeMarketSkillDoc {
  skillId: string;
  slug: string;
  name: string;
  description: string;
  category: SkillCategory;
  sourceVersion: number;
  digest: string;
  files: KnowledgeSkillFile[];
  originKey?: string | null;
  originKind?: 'bundled' | 'native' | 'snapshot' | null;
  delivery?: 'platform' | 'native';
  defaultInstalled?: boolean;
  status: 'active' | 'archived';
  createdAt: Date;
  updatedAt: Date;
}

export interface KnowledgePersonalSkillDoc {
  skillId: string;
  workspaceId: string;
  ownerAccountId: string;
  source: 'upload' | 'generated';
  slug: string;
  name: string;
  description: string;
  category: SkillCategory | null;
  sourceVersion: number;
  digest: string;
  files: KnowledgeSkillFile[];
  enabled: boolean;
  status: 'active' | 'deleted';
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface KnowledgeMarketInstallationDoc {
  workspaceId: string;
  ownerAccountId: string;
  skillId: string;
  installed: boolean;
  enabled: boolean;
  installedVersion: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export const KnowledgeMarketSkillSchema = new Schema<KnowledgeMarketSkillDoc>(
  {
    skillId: { type: String, required: true, trim: true },
    slug: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, maxlength: 4000 },
    category: { type: String, enum: SKILL_CATEGORIES, required: true },
    sourceVersion: { type: Number, required: true, min: 1 },
    digest: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    files: {
      type: [
        {
          path: { type: String, required: true },
          content: { type: Buffer, required: true },
        },
      ],
      required: true,
    },
    originKey: { type: String, default: null, maxlength: 256 },
    originKind: {
      type: String,
      enum: ['bundled', 'native', 'snapshot'],
      default: null,
    },
    delivery: {
      type: String,
      enum: ['platform', 'native'],
      required: true,
      default: 'platform',
    },
    defaultInstalled: { type: Boolean, required: true, default: false },
    status: { type: String, enum: ['active', 'archived'], required: true, default: 'active' },
  },
  { collection: 'knowledge_skill_market', timestamps: true, versionKey: false },
);

defineKnowledgeIndex(KnowledgeMarketSkillSchema, {
  name: 'ux_knowledge_skill_market_id',
  key: { skillId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgeMarketSkillSchema, {
  name: 'ix_knowledge_skill_market_catalog',
  key: { status: 1, category: 1, name: 1 },
});

export const KnowledgePersonalSkillSchema = new Schema<KnowledgePersonalSkillDoc>(
  {
    skillId: { type: String, required: true, trim: true },
    workspaceId: { type: String, required: true, trim: true },
    ownerAccountId: { type: String, required: true, trim: true, maxlength: 256 },
    source: { type: String, enum: ['upload', 'generated'], required: true },
    slug: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, maxlength: 4000 },
    category: { type: String, enum: SKILL_CATEGORIES, default: null },
    sourceVersion: { type: Number, required: true, min: 1 },
    digest: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    files: {
      type: [
        {
          path: { type: String, required: true },
          content: { type: Buffer, required: true },
        },
      ],
      default: [],
    },
    enabled: { type: Boolean, required: true, default: false },
    status: { type: String, enum: ['active', 'deleted'], required: true, default: 'active' },
    version: { type: Number, required: true, min: 1 },
    deletedAt: { type: Date, default: null },
  },
  { collection: 'knowledge_skill_personal', timestamps: true, versionKey: false },
);

defineKnowledgeIndex(KnowledgePersonalSkillSchema, {
  name: 'ux_knowledge_skill_personal_id',
  key: { skillId: 1 },
  options: { unique: true },
});
defineKnowledgeIndex(KnowledgePersonalSkillSchema, {
  name: 'ix_knowledge_skill_personal_owner',
  key: { workspaceId: 1, ownerAccountId: 1, status: 1, updatedAt: -1 },
});

export const KnowledgeMarketInstallationSchema = new Schema<KnowledgeMarketInstallationDoc>(
  {
    workspaceId: { type: String, required: true, trim: true },
    ownerAccountId: { type: String, required: true, trim: true, maxlength: 256 },
    skillId: { type: String, required: true, trim: true },
    installed: { type: Boolean, required: true, default: false },
    enabled: { type: Boolean, required: true, default: false },
    installedVersion: { type: Number, required: true, min: 1 },
    version: { type: Number, required: true, min: 1 },
  },
  { collection: 'knowledge_skill_installations', timestamps: true, versionKey: false },
);

defineKnowledgeIndex(KnowledgeMarketInstallationSchema, {
  name: 'ux_knowledge_skill_installation_owner',
  key: { workspaceId: 1, ownerAccountId: 1, skillId: 1 },
  options: { unique: true },
});
