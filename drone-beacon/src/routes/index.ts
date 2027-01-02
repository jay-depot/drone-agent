import type { FastifyInstance } from 'fastify';
import health from './health.js';
import search from './search.js';
import personas from './personas.js';
import skills from './skills.js';
import macros from './macros.js';
import agents from './agents.js';
import channels from './channels.js';
import memory from './memory.js';
import messages from './messages.js';
import spawn from './spawn.js';
import config from './config.js';
import events from './events.js';
import fragments from './fragments.js';
import insights from './insights.js';
import principles from './principles.js';
import wiki from './wiki.js';
import sync from './sync.js';
import sessions from './sessions.js';
import coordinatorTrust from './coordinator-trust.js';
import coordinator from './coordinator.js';
import extensions from './extensions.js';
import info from './info.js';

// Re-export helpers from context for external use
export {
  setCoordinatorClient,
  setSearchIndexer,
  setRankingConfig,
  setBeaconAddress,
  setBeaconUseHttps,
  setBeaconInfo,
  triggerCoordinatorSync,
} from './context.js';
export type { BeaconInfo } from './context.js';

export async function registerRoutes(app: FastifyInstance) {
  health(app);
  info(app);
  personas(app);
  skills(app);
  macros(app);
  channels(app);
  search(app);
  agents(app);
  memory(app);
  messages(app);
  spawn(app);
  config(app);
  events(app);
  fragments(app);
  insights(app);
  principles(app);
  wiki(app);
  sync(app);
  sessions(app);
  coordinatorTrust(app);
  coordinator(app);
  extensions(app);
}
