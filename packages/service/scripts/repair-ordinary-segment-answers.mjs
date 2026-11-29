#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import {
  ORDINARY_ANSWER_REPAIR_CONFIRMATION,
  maskIdentifier,
  normalizeRepairMongoUri,
  parseEnvFileContent,
  repairCandidateFilter,
  repairHistoryEntry,
} from './ordinary-segment-answer-repair.mjs';

const args = new Set(process.argv.slice(2));
const unknownArgs = [...args].filter((arg) => !['--apply', '--help'].includes(arg));
if (unknownArgs.length > 0) {
  console.error(`未知参数：${unknownArgs.join(', ')}`);
  process.exit(2);
}

if (args.has('--help')) {
  console.log(`默认 dry-run。仅统计 question=answer=content 的普通分块。
执行写入需同时传入 --apply 并设置：
  KB_REPAIR_CONFIRM=${ORDINARY_ANSWER_REPAIR_CONFIRMATION}
Mongo 连接使用 KB_MONGO_URI，也可使用 KB_TEST_MONGO_URI。`);
  process.exit(0);
}

const localEnvPath = resolve(import.meta.dirname, '../../../projects/app/.env.local');
if (existsSync(localEnvPath)) {
  const localEnv = parseEnvFileContent(readFileSync(localEnvPath, 'utf8'));
  for (const [key, value] of Object.entries(localEnv)) {
    process.env[key] ??= value;
  }
}

const mongoUri =
  process.env.KB_REPAIR_MONGO_URI ?? process.env.KB_MONGO_URI ?? process.env.KB_TEST_MONGO_URI;
if (!mongoUri) {
  console.error('缺少 KB_REPAIR_MONGO_URI、KB_MONGO_URI 或 KB_TEST_MONGO_URI。');
  process.exit(2);
}

const apply = args.has('--apply');
if (apply && process.env.KB_REPAIR_CONFIRM !== ORDINARY_ANSWER_REPAIR_CONFIRMATION) {
  console.error(`拒绝写入：KB_REPAIR_CONFIRM 必须为 ${ORDINARY_ANSWER_REPAIR_CONFIRMATION}`);
  process.exit(2);
}

await mongoose.connect(normalizeRepairMongoUri(mongoUri), { serverSelectionTimeoutMS: 10_000 });
try {
  const segments = mongoose.connection.collection('knowledge_segments');
  const groups = await segments
    .aggregate([
      { $match: repairCandidateFilter() },
      {
        $group: {
          _id: {
            workspaceId: '$workspaceId',
            knowledgeSpaceId: '$knowledgeSpaceId',
            sourceId: '$sourceId',
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.workspaceId': 1, '_id.knowledgeSpaceId': 1, '_id.sourceId': 1 } },
    ])
    .toArray();
  const total = groups.reduce((sum, group) => sum + Number(group.count), 0);

  console.log(
    JSON.stringify(
      {
        mode: apply ? 'apply' : 'dry-run',
        total,
        groups: groups.map((group) => ({
          workspaceId: maskIdentifier(group._id.workspaceId),
          knowledgeSpaceId: maskIdentifier(group._id.knowledgeSpaceId),
          sourceId: maskIdentifier(group._id.sourceId),
          count: Number(group.count),
        })),
      },
      null,
      2,
    ),
  );

  if (!apply || total === 0) {
    process.exitCode = 0;
  } else {
    let repaired = 0;
    let skipped = 0;
    const cursor = segments.find(repairCandidateFilter(), {
      projection: {
        workspaceId: 1,
        knowledgeSpaceId: 1,
        sourceId: 1,
        version: 1,
        question: 1,
        answer: 1,
        content: 1,
        history: 1,
        indexes: 1,
      },
    });
    while (await cursor.hasNext()) {
      const segment = await cursor.next();
      if (!segment) break;
      const changedAt = new Date();
      const history = [
        ...(Array.isArray(segment.history) ? segment.history : []),
        repairHistoryEntry(segment, changedAt),
      ].slice(-20);
      const result = await segments.updateOne(
        repairCandidateFilter({
          _id: segment._id,
          workspaceId: segment.workspaceId,
          version: segment.version,
        }),
        {
          $set: {
            answer: '',
            history,
            updatedAt: changedAt,
            updatedByMemberId: 'system:ordinary-segment-answer-repair-v1',
          },
          $inc: { version: 1 },
        },
      );
      repaired += result.modifiedCount;
      if (result.modifiedCount === 0) skipped += 1;
    }
    console.log(JSON.stringify({ repaired, skipped }, null, 2));
    process.exitCode = skipped > 0 ? 1 : 0;
  }
} finally {
  await mongoose.disconnect();
}
