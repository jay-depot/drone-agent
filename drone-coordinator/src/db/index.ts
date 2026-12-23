export {
  initDatabase,
  getDatabase,
  closeDatabase,
  makeBeaconPortOptional,
  migrateSwarmSessionColumns,
} from './init.js';
export type { ToolDefinition } from './init.js';
export {
  upsertToolDefinition,
  getToolDefinitions,
  getDefaultHiddenTools,
  seedBuiltinToolDefinitions,
} from './init.js';
export {
  createPersona,
  getPersona,
  listPersonas,
  updatePersona,
  deletePersona,
  deletePersonaWithSkills,
  backfillPersonaMetadata,
} from './personas.js';
export {
  createSkill,
  getSkill,
  getSkillByKey,
  getGlobalSkill,
  listSkills,
  listSkillsByPersona,
  updateSkill,
  updateSkillByKey,
  deleteSkill,
  deleteSkillByKey,
  deleteSkillsByPersona,
} from './skills.js';
export type { CreateSkillOptions } from './skills.js';
export {
  createMacro,
  getMacro,
  listMacros,
  updateMacro,
  deleteMacro,
} from './macros.js';
export {
  registerBeacon,
  getBeacon,
  listBeacons,
  heartbeatBeacon,
  deleteBeacon,
} from './beacons.js';
export {
  registerBeaconTrust,
  getBeaconTrust,
  getBeaconTrustByPublicKey,
  listBeaconTrust,
  approveBeaconById,
  confirmBeaconFingerprint,
  rejectBeacon,
  deleteBeaconTrust,
} from './beacon-trust.js';
export {
  createPreApprovalToken,
  getPreApprovalToken,
  listPreApprovalTokens,
  deletePreApprovalToken,
  burnPreApprovalToken,
} from './pre-approval-tokens.js';
export type { PreApprovalTokenRow } from './pre-approval-tokens.js';
export {
  getSessionKey,
  setSessionKey,
  clearSessionKey,
} from './session-keys.js';
export type { SessionKeyRow } from './session-keys.js';
export {
  createBeaconSession,
  getBeaconSession,
  listBeaconSessions,
  endBeaconSession,
  deleteBeaconSession,
} from './beacon-sessions.js';
export {
  createKnowledge,
  getKnowledge,
  listKnowledge,
  updateKnowledge,
  deleteKnowledge,
  searchKnowledge,
  upsertKnowledge,
} from './knowledge.js';
export {
  createSwarmSession,
  getSwarmSession,
  countSwarmSessions,
  listSwarmSessions,
  listActiveSessionSnapshots,
  updateSwarmSessionStatus,
  transitionSessionStatus,
  archiveSwarmSession,
  restoreSwarmSession,
  getStaleSessions,
  markStaleSessions,
  markStrandedProcessingSessions,
  updateSwarmSessionPersona,
  createSwarmEvent,
  getSwarmEvents,
  getSwarmEvent,
  getChatFeedEvents,
  getLatestSwarmEvents,
  searchSwarmEvents,
} from './swarm-sessions.js';
export type { SwarmSession, SwarmEvent } from './swarm-sessions.js';
export {
  registerAgentLocation,
  getAgentLocation,
  updateAgentLocationHeartbeat,
  unregisterAgentLocation,
  listAgentLocationsByBeacon,
  listAllAgentLocations,
} from './agent-locations.js';
export type { AgentLocation } from './agent-locations.js';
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
export { getWebToken, generateWebToken, initWebToken } from './web-token.js';
export {
  upsertFragment,
  getFragment,
  listFragments,
  deleteFragment,
} from './fragments.js';
export type { CoordinatorFragmentRow } from './fragments.js';
export {
  listCoordinatorConfig,
  getCoordinatorConfig,
  upsertCoordinatorConfig,
  deleteCoordinatorConfig,
} from './config.js';
export type {
  CoordinatorConfigEntry,
  UpsertCoordinatorConfigRequest,
} from './config.js';
export {
  listSecrets,
  getSecretValue,
  getSecretNames,
  upsertSecret,
  deleteSecret,
} from './secrets.js';
export type { StoredSecret } from './secrets.js';
export {
  incrementWikiReadCount,
  getWikiReadCount,
  getWikiReadCounts,
  deleteWikiPageMetadata,
} from './wiki-page-metadata.js';
export {
  upsertCapabilityCache,
  getCapabilityCache,
  listCapabilityCache,
  deleteCapabilityCache,
  upsertBundle,
  getBundle,
  deleteBundle,
  listBundles,
  listBundleDescriptors,
} from './extensions.js';
export type {
  ExtensionCapabilityCacheRow,
  ExtensionBundleRow,
} from './extensions.js';
