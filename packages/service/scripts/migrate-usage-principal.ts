import mongoose from 'mongoose';

const apply = process.argv.includes('--apply');
const uriArgument = process.argv.indexOf('--mongo-uri');
const uri =
  uriArgument >= 0
    ? process.argv[uriArgument + 1]
    : (process.env.KB_MONGO_URI ??
      'mongodb://127.0.0.1:27017/rag_agent_platform?directConnection=true');
if (!uri) throw new Error('KB_MONGO_URI or --mongo-uri is required');
const connection = await mongoose.createConnection(uri).asPromise();
const jobs = connection.collection('knowledge_jobs');
// Legacy rows stay explicitly unattributed. Account IDs that the previous
// prototype inferred or copied through queue messages are not billing proof.
const filter = { usagePrincipalSchemaVersion: { $exists: false } };
const pending = await jobs.countDocuments(filter);
if (apply && pending > 0) {
  await jobs.updateMany(filter, {
    $set: { usagePrincipalSchemaVersion: 0, usagePrincipal: null },
    $unset: { originAccountId: '' },
  });
}
const attributed = await jobs.countDocuments({
  usagePrincipalSchemaVersion: 1,
  'usagePrincipal.kind': { $in: ['account', 'service'] },
});
const legacy = await jobs.countDocuments({ usagePrincipalSchemaVersion: 0 });
process.stdout.write(
  `${JSON.stringify({ mode: apply ? 'apply' : 'dry-run', pending, attributed, legacy })}\n`,
);
await connection.close();
