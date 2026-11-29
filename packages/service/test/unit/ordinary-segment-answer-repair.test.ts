import { describe, expect, it } from 'vitest';
import {
  maskIdentifier,
  normalizeRepairMongoUri,
  parseEnvFileContent,
  repairCandidateFilter,
  repairHistoryEntry,
} from '../../scripts/ordinary-segment-answer-repair.mjs';

describe('ordinary segment answer repair', () => {
  it('targets only rows whose trimmed question, answer, and content are equal', () => {
    expect(repairCandidateFilter()).toEqual({
      deletedAt: null,
      $expr: {
        $and: [
          {
            $ne: [{ $trim: { input: { $ifNull: ['$question', ''] } } }, ''],
          },
          {
            $eq: [
              { $trim: { input: { $ifNull: ['$question', ''] } } },
              { $trim: { input: { $ifNull: ['$answer', ''] } } },
            ],
          },
          {
            $eq: [
              { $trim: { input: { $ifNull: ['$answer', ''] } } },
              { $trim: { input: { $ifNull: ['$content', ''] } } },
            ],
          },
        ],
      },
    });
  });

  it('builds an audit history entry without exposing content in console output', () => {
    expect(
      repairHistoryEntry(
        {
          version: 3,
          question: 'same',
          answer: 'same',
          indexes: [{ indexId: 'default' }],
        },
        new Date('2026-11-29T10:00:00.000Z'),
      ),
    ).toMatchObject({
      version: 3,
      operation: 'segment.answer.repair',
      changedByMemberId: 'system:ordinary-segment-answer-repair-v1',
    });
    expect(maskIdentifier('6b0be3a5ba04ebc79101edbd')).toBe('***01edbd');
  });

  it('keeps local replica-set repair connections on the published local port', () => {
    expect(
      normalizeRepairMongoUri('mongodb://127.0.0.1:27017/rag_agent_platform?replicaSet=rs0'),
    ).toContain('directConnection=true');
    expect(
      normalizeRepairMongoUri('mongodb://db.internal:27017/rag_agent_platform?replicaSet=rs0'),
    ).not.toContain('directConnection=true');
  });

  it('reads local env values without treating comments as configuration', () => {
    expect(
      parseEnvFileContent(
        ['# local', 'KB_MONGO_URI="mongodb://127.0.0.1/db"', "NAME='value'"].join('\n'),
      ),
    ).toEqual({
      KB_MONGO_URI: 'mongodb://127.0.0.1/db',
      NAME: 'value',
    });
  });
});
