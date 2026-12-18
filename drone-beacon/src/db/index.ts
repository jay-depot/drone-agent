export { initDatabase, getDatabase, closeDatabase } from './init.js';
export {
  enqueueOutbox,
  dequeueDueOutbox,
  countPendingOutbox,
  markOutboxDelivered,
  markOutboxFailed,
  OUTBOX_RETRY_BASE_MS,
} from './outbox.js';
export { deleteOutboxEntry } from './outbox.js';
export type { OutboxEntry } from './outbox.js';
export {
  createPersona,
  getPersona,
  listPersonas,
  listLocalPersonas,
  updatePersona,
  deletePersona,
  deletePersonaWithSkills,
  upsertPersonaFromCoordinator,
  backfillPersonaMetadata,
} from './personas.js';
export {
  createSkill,
  getSkill,
  getSkillByKey,
  getGlobalSkill,
  listSkills,
  listLocalSkills,
  listSkillsByPersona,
  updateSkill,
  updateSkillByKey,
  deleteSkill,
  deleteSkillByKey,
  deleteSkillsByPersona,
  deleteOwnedSkillsNotIn,
  deleteCoordinatorGlobalSkillsNotIn,
  upsertSkillFromCoordinator,
} from './skills.js';
export type { CreateSkillOptions } from './skills.js';
export {
  deriveMacroDescription,
  createMacro,
  getMacro,
  listMacros,
  listLocalMacros,
  updateMacro,
  deleteMacro,
  upsertMacroFromCoordinator,
  deleteCoordinatorMacrosNotIn,
} from './macros.js';
export type { CreateMacroOptions } from './macros.js';
export {
  registerAgent,
  getAgent,
  listAgents,
  updateAgentActivity,
  heartbeatAgent,
  unregisterAgent,
  updateAgentPersona,
} from './agents.js';
export {
  createMemory,
  getMemory,
  getMemoryByKey,
  listMemories,
  updateMemory,
  deleteMemory,
  cleanupExpiredMemories,
  isMemoryExpired,
} from './memory.js';
export {
  createMessage,
  getMessage,
  listMessagesForAgent,
  listMessagesByChannel,
  markMessageDelivered,
  cleanupOldMessages,
} from './messages.js';
export {
  createSpawn,
  getSpawn,
  listSpawns,
  updateSpawnStatus,
  deleteSpawn,
  getSpawnByAgentId,
} from './spawns.js';
export {
  createBeaconConfig,
  getBeaconConfig,
  listBeaconConfig,
  listMergedConfig,
  replaceSwarmConfig,
  updateBeaconConfig,
  deleteBeaconConfig,
} from './config.js';
export type { BeaconConfigEntry, CreateConfigRequest } from './config.js';
export {
  createEventLog,
  getEventLog,
  listEventLogs,
  cleanupOldEventLogs,
} from './event-log.js';
export type { ListEventLogsOptions } from './event-log.js';
export {
  cacheKnowledge,
  getCachedKnowledge,
  listCachedKnowledge,
  clearKnowledgeCache,
  replaceKnowledgeCache,
} from './knowledge.js';
export {
  createInsight,
  getInsight,
  listInsights,
  markInsightsExamined,
  deleteInsight,
} from './insights.js';
export type { InsightRow } from './insights.js';
export {
  createPrinciple,
  getPrinciple,
  listPrinciples,
  deletePrinciple,
} from './principles.js';
export type { PrincipleRow } from './principles.js';
export {
  registerSearchPath,
  unregisterSearchPath,
  listSearchPaths,
  listAllSearchPaths,
  getAgentsForDirectory,
  getAllDirectoryPaths,
  removeAgentSearchPaths,
  getFileHash,
  upsertFile,
  removeFile,
  getFilesByDirectory,
  removeFilesByDirectory,
  removeStaleFiles,
  insertChunk,
  deleteChunksForFile,
  replaceFileChunks,
  getAllChunks,
  getChunkCount,
  searchChunksByVector,
  searchChunksByVectorPrefiltered,
  backfillVecChunks,
  backfillBqVecChunks,
} from './search.js';
export type {
  SearchDirectoryRow,
  SearchFileRow,
  SearchChunkRow,
} from './search.js';
export {
  upsertFragment,
  getFragment,
  listFragments,
  deleteFragment,
  deleteExpiredFragments,
  replaceCoordinatorFragments,
  listMergedForAgent,
  mergedContentHash,
} from './fragments.js';
export type { FragmentRow, ListFragmentsOptions } from './fragments.js';
export {
  listWikiSources,
  upsertWikiSource,
  removeWikiSource,
  insertWikiChunk,
  deleteChunksForWikiPage,
  getWikiChunks,
  searchWikiChunksByVector,
  replaceWikiPage,
  getWikiSourcesWithChunkCounts,
  backfillWikiVecChunks,
} from './wiki-chunks.js';
export type {
  WikiOrigin,
  PageHash,
  WikiSourceRow,
  WikiChunkRow,
  WikiSourceWithChunkCount,
} from './wiki-chunks.js';
export {
  getEmbeddingMeta,
  setEmbeddingMeta,
  rebuildVecTables,
} from './embedding-meta.js';
export type { EmbeddingMeta, EmbeddingMetaRow } from './embedding-meta.js';
