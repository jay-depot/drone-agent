import type { DebugFlagRegistry } from 'drone-core';
/**
 * Swarm plugin — connects to a drone-beacon for swarm-wide personas,
 * skills, messaging, wiki, and coordinator integration.
 *
 * This is the barrel file that wires together all sub-modules.
 */

import type {
  DroneConversationEvent,
  DroneContextWindowInfo,
  DroneLlmCapability,
  DroneMacrosCapability,
  DronePlugin,
  DronePersonaCapability,
  DroneSessionImportCapability,
  DroneSkillsCapability,
  DroneSlashCommandSessionManager,
  DroneToolDefinition,
  DroneSwarmCapability,
} from 'drone-core';
import { runSessionImport, type SessionImportDeps } from './session-import.js';
import WebSocket from 'ws';
import { resolveToolResultBudget } from '../../runtime/cap-tool-result.js';
import { createPinnedFetch } from 'drone-swarm-common';
import { resolveBeaconTrust } from './beacon-trust.js';
import type { SwarmConfig } from './config.js';
import {
  DEFAULT_BEACON_HOST,
  DEFAULT_BEACON_PORT,
  DEFAULT_BEACON_CERT_PATH,
  BeaconConfigInjector,
} from './config.js';
import { createSwarmContext } from './context.js';
import {
  registerMacroProviders,
  registerPersonaProviders,
  registerSkillProviders,
} from './providers.js';
import { createSwarmMessageTool } from './tools-message.js';
import { createWikiTools } from './tools-wiki.js';
import { createCoordinatorTools } from './tools-coordinator.js';
import { createSwarmSessionCommand } from './session-command.js';
import { registerHooks } from './hooks.js';
import { deriveSwarmStatusAlert } from './status-alert.js';
import type { StatusAlertProvider } from '../../tui/types.js';
import {
  SwarmMemoryRetriever,
  type RagSourcePath,
} from './memory-retrieval.js';
import { ConversationWindowTracker } from './memory-window.js';
import { createSwarmMemoryFragment } from './memory-fragment.js';
import { createSwarmMemoryCommand } from './slash-swarm-memory.js';
import { startHeartbeat, registerShutdown } from './heartbeat.js';
import { startSwarmInfoRefresh } from './swarm-info.js';
import { createSwarmStatusFragment } from './status-fragment.js';
import { createSwarmIdentityFragment } from './identity-fragment.js';

export type { SwarmConfig } from './config.js';

/**
 * Optional host-provided dependencies for the swarm plugin. When
 * `resolveContextWindow` is not provided, `/swarm-session import` falls back
 * to the configured `session.contextWindowTokens`.
 */
export type SwarmPluginDeps = {
  resolveContextWindow?: () => Promise<DroneContextWindowInfo>;
  /** Session manager for the startup `--swarm.session-import` path. */
  sessionManager?: DroneSlashCommandSessionManager;
  /** Run engine hooks (invoked between chunks by the startup import). */
  runHooks?: (hookName: 'onAfterToolCall') => Promise<void>;
};

/**
 * Assemble the context-free dependencies `runSessionImport` needs from the
 * swarm plugin's own handles. Shared by the `/swarm-session import` slash
 * command and the `--swarm.session-import` startup capability.
 */
function buildSessionImportDeps(
  registration: import('drone-core').DronePluginRegistration,
  deps: SwarmPluginDeps | undefined,
  baseUrl: string,
  currentSessionId: string,
  config: import('drone-core').DroneSessionImportConfig,
  getContextWindowTokens: () => Promise<number>,
  fetchImpl: typeof fetch
): SessionImportDeps {
  return {
    baseUrl,
    fetchImpl,
    llm: registration.request<DroneLlmCapability>('llm'),
    sessionManager: deps?.sessionManager,
    logger: registration.logger,
    config,
    currentSessionId,
    getContextWindowTokens,
    maxResultTokens: resolveToolResultBudget(registration.getConfig().session),
    runAfterToolCallHooks: async () => {
      await deps?.runHooks?.('onAfterToolCall');
    },
  };
}

/**
 * The swarm plugin connects to a drone-beacon and provides
 * personas and skills from the beacon's aggregated store.
 * It also implements a push-through mechanism that records
 * all conversation events to the coordinator via the beacon.
 */
export function createSwarmPlugin(
  config: SwarmConfig,
  deps?: SwarmPluginDeps
): DronePlugin {
  return {
    metadata: {
      id: 'swarm',
      name: 'Swarm',
      version: '0.3.0',
      description:
        'Connects to a drone-beacon for swarm-wide personas and skills.',
      defaultEnabled: false,
      dependencies: [
        { id: 'persona' },
        { id: 'config' },
        { id: 'llm', optional: true },
        { id: 'skills', optional: true },
        { id: 'macros', optional: true },
        { id: 'self-improvement', optional: true },
      ],
    },
    register: async registration => {
      // Read user configuration from config.json
      const userSwarmConfig = registration.getConfig().swarm ?? {};
      // CLI-provided values (`config`) win over config-file values
      // (`userSwarmConfig`); defaults come last.
      const beaconHost =
        config.beaconHost ?? userSwarmConfig.beaconHost ?? DEFAULT_BEACON_HOST;
      const beaconPort =
        config.beaconPort ?? userSwarmConfig.beaconPort ?? DEFAULT_BEACON_PORT;
      const beaconUseHttps =
        config.beaconUseHttps ?? userSwarmConfig.beaconUseHttps ?? false;
      const beaconCertPath =
        config.beaconCertPath ??
        userSwarmConfig.beaconCertPath ??
        DEFAULT_BEACON_CERT_PATH;
      // The engine owns the session id (host-seeded via --session-id /
      // DRONE_SESSION_ID); read it from `_runtime` rather than minting. The
      // plugin-config values stay as a fallback for hosts that predate the
      // engine-owned id.
      const engineSessionId = registration
        .request<{ getSessionId?: () => string }>('runtime')
        ?.getSessionId?.();
      const sessionId =
        engineSessionId ??
        userSwarmConfig.sessionId ??
        config.sessionId ??
        `agent-${Date.now()}`;
      const protocol = beaconUseHttps ? 'https' : 'http';
      const baseUrl = `${protocol}://${beaconHost}:${beaconPort}`;
      const wsProtocol = beaconUseHttps ? 'wss' : 'ws';
      const wsUrl = `${wsProtocol}://${beaconHost}:${beaconPort}/ws?agentId=${sessionId}`;
      const localAddress = `${beaconHost}:${beaconPort}`;

      registration.logger.info(
        `Connecting to beacon at ${baseUrl} (session: ${sessionId})`
      );

      // Resolve the beacon TLS pin (read the beacon certificate PEM) and build
      // the fetch every swarm call routes through. Over plain HTTP there is no
      // certificate to pin, so use the native fetch; over HTTPS use the
      // ca-pinned fetch.
      const trust = await resolveBeaconTrust({
        beaconUseHttps,
        certPath: beaconCertPath,
        warn: message => registration.logger.warn(message),
      });
      const pinnedFetch = beaconUseHttps
        ? createPinnedFetch({
            baseUrl,
            expectedCertPem: trust.expectedCertPem,
          })
        : fetch;

      const runtimeInfo = registration.request<{
        debugFlags?: DebugFlagRegistry;
        emitEvent?: (event: DroneConversationEvent) => void;
        isSubagent?: boolean;
        swarmSpawned?: boolean;
        subagentId?: string | null;
        persona?: string | null;
      }>('runtime');

      // Create shared context
      const ctx = createSwarmContext(
        baseUrl,
        sessionId,
        registration,
        wsUrl,
        localAddress,
        pinnedFetch,
        trust.expectedCertPem
      );
      ctx.interactive = runtimeInfo?.swarmSpawned === true;

      // Register prompt fragments unconditionally at registration time so
      // render output is stable whether or not the beacon is reachable;
      // render() reads the in-memory store only (no network).
      registration.registerPromptFragment(
        createSwarmStatusFragment(ctx.swarmInfo)
      );
      registration.registerPromptFragment(
        createSwarmIdentityFragment(ctx.fragmentStore)
      );
      registration.registerPromptFragment({
        key: 'fragments.header',
        phase: 'header',
        render: () => Promise.resolve(ctx.fragmentStore.renderHeader()),
      });
      registration.registerPromptFragment({
        key: 'fragments.footer',
        phase: 'footer',
        render: () => Promise.resolve(ctx.fragmentStore.renderFooter()),
      });

      const resolveContextWindow = deps?.resolveContextWindow;
      const sessionImportConfig = registration.getConfig().swarm
        .sessionImport ?? {
        maxChunks: 5,
        chunkTokenBudgetPercent: 12,
      };
      const getContextWindowTokens = resolveContextWindow
        ? async () => (await resolveContextWindow()).contextWindowTokens
        : async () => registration.getConfig().session.contextWindowTokens;

      // ── Offer swarm capability ─────────────────────────────────────────
      // The engine's capability registry is ONE SLOT PER PLUGIN ID: a second
      // `offer()` silently clobbers the first. So the swarm plugin offers a
      // single object that carries both the beacon/agent accessors and the
      // session-import entry point (used by the Herdr resume path and the
      // `--swarm.session-import` startup import). `runImport` closes over
      // the config/getter declared below; it only runs after register()
      // returns, so the bindings are initialized by then.
      const swarmCap: DroneSwarmCapability &
        DroneSessionImportCapability &
        StatusAlertProvider = {
        getBeaconUrl: () => baseUrl,
        getAgentId: () => ctx.sessionId,
        getStatusAlert: () => deriveSwarmStatusAlert(ctx.swarmInfo),
        registerWsHandler: (type, handler) => {
          let set = ctx.wsHandlers.get(type);
          if (!set) {
            set = new Set();
            ctx.wsHandlers.set(type, set);
          }
          set.add(handler);
          return () => {
            const current = ctx.wsHandlers.get(type);
            if (!current) return;
            current.delete(handler);
            if (current.size === 0) ctx.wsHandlers.delete(type);
          };
        },
        sendWsFrame: (type, payload) => {
          if (!ctx.ws || ctx.ws.readyState !== WebSocket.OPEN) return false;
          try {
            ctx.ws.send(JSON.stringify({ type, payload }));
            return true;
          } catch {
            // A closed socket mid-send is not the caller's problem: acks are
            // best-effort, and the beacon's own resync is authoritative.
            return false;
          }
        },
        runImport: targetSessionId =>
          runSessionImport(
            buildSessionImportDeps(
              registration,
              deps,
              baseUrl,
              ctx.sessionId,
              sessionImportConfig,
              getContextWindowTokens,
              ctx.fetch
            ),
            targetSessionId
          ),
      };
      registration.offer(swarmCap);
      registration.logger.info('Offered DroneSwarmCapability');

      // ── Swarm memory (wiki) proactive retrieval ──────────────────────
      // Opt-in via swarm.memory.enabled; the retriever stays inert (zero
      // network) until enabled AND the session is not suppressed.
      const memoryConfig = registration.getConfig().swarm.memory ?? {
        enabled: false,
      };
      // Ranking moved to the beacon (its `ranking` config block): it is a
      // property of the corpus, not of the asking agent. Warn once rather than
      // silently ignoring a config an operator believes is still in effect.
      const movedRankingKeys = (
        ['topK', 'minScore', 'anchors'] as const
      ).filter(k => memoryConfig[k] !== undefined);
      if (movedRankingKeys.length > 0) {
        registration.logger.warn(
          `swarm.memory.${movedRankingKeys.join(
            ', swarm.memory.'
          )} moved to the beacon's "ranking" config block and is no longer read from agent config — remove it to silence this warning`
        );
      }
      // Workspace folders opted into RAG via `search.paths[].ragSource`. Read
      // once at register() time; `search.paths` is not underlay-allowed, so it
      // cannot change mid-session.
      const ragSourcePaths: RagSourcePath[] = (
        registration.getConfig().search?.paths ?? []
      )
        .filter(p => p.ragSource === true)
        .map(p => ({ path: p.path, exclude: p.exclude }));
      const memoryRetriever = new SwarmMemoryRetriever({
        capability: swarmCap,
        config: memoryConfig,
        ragSourcePaths,
        logger: registration.logger,
        debugFlags: runtimeInfo?.debugFlags,
        fetchImpl: ctx.fetch,
        emitNotice: content =>
          runtimeInfo?.emitEvent?.({ kind: 'notice', content }),
      });
      const memoryTracker = new ConversationWindowTracker();
      memoryRetriever.setWindowSource(() => memoryTracker.assemble());
      registration.hooks.onConversationEvent(async event => {
        memoryTracker.onEvent(event);
        // Refresh on the user's message so the CURRENT query drives retrieval
        // (`current.userQuery` is populated above). Fire-and-forget: never
        // block the turn; the fragment renders the last cached entries until
        // the refresh lands. The engine already runs this hook with .catch().
        if (event.kind === 'userMessage') {
          void memoryRetriever
            .maybeRefresh(memoryTracker.assemble())
            .catch(() => {});
        }
      });
      registration.registerPromptFragment(
        createSwarmMemoryFragment(memoryRetriever)
      );
      registration.registerSlashCommand(
        createSwarmMemoryCommand(memoryRetriever)
      );

      // ── Persona and skill providers ─────────────────────────────────────
      const personaCap =
        registration.request<DronePersonaCapability>('persona');
      if (personaCap) {
        registerPersonaProviders(ctx, personaCap);
      } else {
        registration.logger.warn(
          'persona broker not available; swarm personas will not be loaded'
        );
      }

      // Subscribe to persona changes and update swarm session
      if (personaCap) {
        // Listen for persona changes and update the coordinator session
        personaCap.onPersonaChange(async persona => {
          const { updateSwarmSessionPersona } = await import('./hooks.js');
          await updateSwarmSessionPersona(ctx, persona?.id ?? null);
        });

        // Also sync initial persona on session start (in case one is already active)
        registration.hooks.onSessionStart(async () => {
          const active = personaCap.getActivePersona();
          if (active) {
            const { updateSwarmSessionPersona } = await import('./hooks.js');
            await updateSwarmSessionPersona(ctx, active.id);
          }
          // Synthetic session-start marker for subagents so the readable
          // transcript's ingest agent can see that a session began as a child
          // process. Fired at the top of the session, before any real events.
          if (runtimeInfo?.isSubagent) {
            registration.emitEvent({
              kind: 'sessionStarted',
              subagentId: runtimeInfo.subagentId ?? null,
              personaId: active?.id ?? runtimeInfo.persona ?? null,
            });
          }
        });
      }

      const skillsCap = registration.request<DroneSkillsCapability>('skills');
      if (skillsCap) {
        registerSkillProviders(ctx, skillsCap);
      } else {
        registration.logger.warn(
          'skills broker not available; swarm skills will not be loaded'
        );
      }

      const macrosCap = registration.request<DroneMacrosCapability>('macros');
      if (macrosCap) {
        registerMacroProviders(ctx, macrosCap);
        ctx.macrosCap = macrosCap;
      } else {
        registration.logger.warn(
          'macros broker not available; swarm macros will not be loaded'
        );
      }

      // ── Config injector ─────────────────────────────────────────────────
      let beaconConfigInjector: BeaconConfigInjector | null = null;
      const configCap =
        registration.request<import('drone-core').DroneConfigCapability>(
          'config'
        );
      if (configCap) {
        beaconConfigInjector = new BeaconConfigInjector(
          baseUrl,
          message => {
            registration.logger.warn(message);
          },
          ctx.fetch
        );
        configCap.registerInjector(beaconConfigInjector);
        registration.logger.info('Registered beacon config injector');
      } else {
        registration.logger.warn(
          'config capability not available; beacon config underlay will not work'
        );
      }

      // ── Lifecycle hooks ────────────────────────────────────────────────
      registerHooks(ctx, configCap, beaconConfigInjector);

      // ── Session import command ───────────────────────────────────────────
      registration.registerSlashCommand(
        createSwarmSessionCommand(
          baseUrl,
          () => ctx.sessionId,
          sessionImportConfig,
          getContextWindowTokens,
          ctx.fetch
        )
      );

      // ── Tools ───────────────────────────────────────────────────────────
      const toolFactories: Array<() => DroneToolDefinition> = [
        () => createSwarmMessageTool(ctx),
        ...createWikiTools(ctx).map(t => () => t),
        ...createCoordinatorTools(baseUrl, ctx.fetch).map(t => () => t),
      ];

      for (const factory of toolFactories) {
        const tool = factory();
        registration.registerTool(tool);
      }

      // ── Heartbeat ───────────────────────────────────────────────────────
      const heartbeatInterval = startHeartbeat(ctx);
      const swarmInfoInterval = startSwarmInfoRefresh(
        ctx.swarmInfo,
        baseUrl,
        registration.logger,
        ctx.fetch
      );
      registerShutdown(
        ctx,
        heartbeatInterval,
        swarmInfoInterval,
        beaconConfigInjector,
        configCap
      );
    },
  };
}
