/**
 * @kb/contracts — Knowledge API 合同、运行时 registry 和共享错误。
 */
export const PACKAGE_NAME = '@kb/contracts' as const;

export {
  ErrorParamsSchema,
  IsoDateTimeSchema,
  JsonValueSchema,
  MetadataMapSchema,
  ModelReferenceSchema,
  ObjectIdSchema,
  VECTOR_DIMENSIONS,
} from './common/primitives';
export type { JsonValue, ModelReference, VectorDimension } from './common/primitives';

export {
  CursorPaginationSchema,
  HealthCheckSchema,
  HealthResponseSchema,
  KnowledgeErrorBodySchema,
  KnowledgeErrorCodeSchema,
  KnowledgeProblemSchema,
  knowledgeSuccessSchema,
} from './common/api-response';
export type {
  CursorPagination,
  HealthResponse,
  ApiResponse,
  KnowledgeErrorBody,
  KnowledgeErrorCode,
  KnowledgeProblem,
  KnowledgeResponse,
  KnowledgeSuccess,
} from './common/api-response';

export {
  APPROVED_TEST_ONLY_DEPENDENCIES,
  DEPENDENCY_LEDGER_TOTALS,
  DEPENDENCY_OWNER_STAGE_COUNTS,
  DEPENDENCY_SCOPES,
  DEPENDENCY_SOURCES,
  DEPENDENCY_STAGES,
  NPM_DEPENDENCY_BASELINE,
  validateDependencyCatalog,
  validateDependencyLedger,
} from './dependencies/dependency-ledger';
export type {
  DependencyLedgerEntry,
  DependencyScope,
  DependencySource,
  DependencyStage,
} from './dependencies/dependency-ledger';

export {
  KNOWLEDGE_ERROR_CATALOG,
  KNOWLEDGE_ERROR_CODES,
  KnowledgeApiError,
  createKnowledgeError,
  isKnowledgeErrorCode,
  knowledgeErrorDefinition,
} from './errors/knowledge-errors';
export type {
  CreateKnowledgeErrorInput,
  KnowledgeErrorDefinition,
} from './errors/knowledge-errors';

export {
  ApiLibraryFilesRequestSchema,
  CLOUD_CONNECTOR_PROVIDERS,
  CONNECTOR_PROVIDERS,
  ChunkingSettingsSchema,
  ConnectorCatalogRequestSchema,
  ConnectorConfigSchema,
  ConnectorConnectSchema,
  ConnectorCredentialsSchema,
  ConnectorImportSchema,
  ConnectorSyncSchema,
  ConnectorUpdateSchema,
  CustomApiConnectorConfigSchema,
  CustomApiCredentialsSchema,
  IMPORT_KINDS,
  ImportApiLibrarySchema,
  ImportBackupSchema,
  ImportFilesSchema,
  ImportImageDatasetSchema,
  ImportTemplateSchema,
  ImportTextSchema,
  ImportUrlPreviewChunkSchema,
  ImportUrlPreviewSchema,
  ImportUrlSchema,
  PARSE_PROVIDERS,
  RetrainSourceSchema,
  credentialMetadataOf,
} from './knowledge/ingestion-contract';
export type { ImportUrlPreview } from './knowledge/ingestion-contract';
export { DEFAULT_QA_PROMPT, MAX_QA_PER_CHUNK, QA_FIXED_TEMPLATE } from './knowledge/qa-defaults';
/** Reserved department id for direct members of the team root. */
export const TEAM_ROOT_DEPARTMENT_ID = 'root' as const;
export {
  DOCUMENT_ACCEPT,
  DOCUMENT_FILE_EXTENSIONS,
  DOCUMENT_MIME_BY_EXTENSION,
  MAX_KNOWLEDGE_FILE_BYTES,
  MAX_LOCAL_IMPORT_FILES,
  isDocumentFileExtension,
} from './knowledge/file-policy';
export type { DocumentFileExtension } from './knowledge/file-policy';

export {
  DEFERRED_OPERATION_MANIFEST,
  FULL_ROUTE_REGISTRY,
  FULL_ROUTE_REGISTRY_BY_ID,
  RUNTIME_ROUTE_REGISTRY,
  RUNTIME_ROUTE_REGISTRY_BY_ID,
  TARGET_CONTRACT_COUNTS,
  matchRuntimeRoute,
  validateRouteRegistry,
} from './openapi/route-registry';
export type {
  DeferredRouteEntry,
  OperationGroup,
  PlannedStage,
  RouteEntry,
  RouteMatch,
} from './openapi/route-registry';
export { OPENAPI_DOCUMENT } from './openapi/document';

export {
  ChatRetrievalApiRequestSchema,
  ChatRetrievalApiResponseSchema,
  ChatRetrievalFailureSchema,
  ChatRetrievalFragmentSchema,
  CitationApiSchema,
  DeepSearchApiRequestSchema,
  DeepSearchApiResponseSchema,
  DeepSearchRoundSchema,
  DeepPlannerOutputSchema,
  ImageSearchApiRequestSchema,
  MultiSpaceSearchApiRequestSchema,
  SearchApiItemSchema,
  SearchApiRequestSchema,
  SearchApiResponseSchema,
  SearchFilterApiSchema,
  SearchImagePreviewApiSchema,
  SearchSegmentApiSchema,
  SegmentIndexApiSchema,
  TagArrayFilterConditionSchema,
  TagDatetimeFilterConditionSchema,
  TagFilterConditionSchema,
  TagNumberFilterConditionSchema,
  TagStringFilterConditionSchema,
  citationRangeSchema,
  isRe2CompatibleRegexSubset,
  toPipelineSearchRequest,
  withPipelineImageQueries,
} from './search/api-types';
export type {
  ChatRetrievalApiRequest,
  ChatRetrievalApiResponse,
  ChatRetrievalFailure,
  ChatRetrievalFragment,
  CitationApi,
  DeepSearchApiRequest,
  DeepSearchApiResponse,
  DeepSearchRound,
  DeepPlannerOutput,
  ImageSearchApiRequest,
  MultiSpaceSearchApiRequest,
  PipelineSearchContext,
  SearchApiItem,
  SearchApiMode,
  SearchApiRequest,
  SearchApiResponse,
  SearchFilterApi,
  SearchImagePreviewApi,
  SearchSegmentApi,
  TagFilterCondition,
} from './search/api-types';
export {
  CitationSchema,
  CitationScoreSchema,
  DegradedInfoSchema,
  ImageQuerySchema,
  ModelSelectionSchema,
  SEARCH_BATCH_LIMIT,
  SearchBudgetsSchema,
  SearchRequestSchema,
  SearchResultSchema,
  SearchPipelineRequestSchema,
  SearchPipelineResultSchema,
  SearchStatsSchema,
  SearchModeSchema,
  SearchVersionPolicySchema,
  SearchWeightsSchema,
  buildIndexVersion,
} from './search/types';
export type {
  Citation,
  CitationScore,
  DegradedInfo,
  ImageQuery,
  ModelSelection,
  SearchBudgets,
  SearchRequest,
  SearchResult,
  SearchStats,
  SearchPipelineRequest,
  SearchPipelineResult,
  SearchMode,
  SearchVersionPolicy,
  SearchWeights,
} from './search/types';
