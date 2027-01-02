import { isRecord } from '../../shared/type-guards.js';
import os from 'node:os';
import { withKeyLock } from '../../shared/keyed-lock.js';
import { sanitizeToolSegment } from '../../shared/tool-name.js';
import { getCanonicalToolName } from 'drone-core';
import type {
  DroneConfigCapability,
  DroneLlmCapability,
  DroneMcpConfig,
  DroneMcpRoot,
  DroneMcpServerConfig,
  DroneMcpStreamableHttpServerConfig,
  DroneMcpServerState,
  DronePersonaCapability,
  DronePlugin,
  DroneToolJsonSchema,
  DroneToolJsonSchemaProperty,
  DroneToolDescriptor,
  DroneToolDefinition,
} from 'drone-core';
import {
  createMcpClientConnection,
  splitToolResultBlocks,
  McpAuthRequiredError,
  type McpAuthHooks,
  type McpClientConnection,
  type McpToolMeta,
} from './client.js';
import {
  getOrCreateServerDescription,
  readCachedDescriptions,
} from './server-description.js';
import {
  renderServerSection,
  renderStatusSection,
  type McpServerSummary,
} from './prompt-fragments.js';
import {
  deleteMcpAuthRecord,
  patchMcpAuthRecord,
  readMcpAuthRecord,
  type McpAuthRecord,
} from './oauth/credentials.js';
import { createOAuthFetch, runMcpAuthorize } from './oauth/flow.js';
import { refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import { registerMcpCommand } from './slash-command.js';

const TOOL_PROPERTY_TYPES: DroneToolJsonSchemaProperty['type'][] = [
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
];

const AUTH_REFRESH_SKEW_MS = 60_000;

function toToolPropertySchema(
  value: unknown
): DroneToolJsonSchemaProperty | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return undefined;
  }

  const propertyType = value.type;
  if (
    !TOOL_PROPERTY_TYPES.includes(
      propertyType as DroneToolJsonSchemaProperty['type']
    )
  ) {
    return undefined;
  }

  const propertySchema: DroneToolJsonSchemaProperty = {
    type: propertyType as DroneToolJsonSchemaProperty['type'],
  };

  if (typeof value.description === 'string') {
    propertySchema.description = value.description;
  }

  if (propertyType === 'object') {
    if (isRecord(value.properties)) {
      const nested: Record<string, DroneToolJsonSchemaProperty> = {};
      for (const [nestedKey, nestedValue] of Object.entries(value.properties)) {
        const nestedSchema = toToolPropertySchema(nestedValue);
        if (nestedSchema) {
          nested[nestedKey] = nestedSchema;
        }
      }
      if (Object.keys(nested).length > 0) {
        propertySchema.properties = nested;
      }
    }
    if (Array.isArray(value.required)) {
      const required = value.required.filter(item => typeof item === 'string');
      if (required.length > 0) {
        propertySchema.required = required;
      }
    }
    if (typeof value.additionalProperties === 'boolean') {
      propertySchema.additionalProperties = value.additionalProperties;
    }
  }

  if (propertyType === 'array') {
    const itemSchema = toToolPropertySchema(value.items);
    if (itemSchema) {
      propertySchema.items = itemSchema;
    }
  }

  return propertySchema;
}

function toDroneInputSchema(
  rawSchema: unknown
): DroneToolJsonSchema | undefined {
  if (!isRecord(rawSchema) || rawSchema.type !== 'object') {
    return {
      type: 'object',
      additionalProperties: true,
    };
  }

  const properties: Record<string, DroneToolJsonSchemaProperty> = {};
  if (isRecord(rawSchema.properties)) {
    for (const [key, value] of Object.entries(rawSchema.properties)) {
      const propertySchema = toToolPropertySchema(value);
      if (propertySchema) {
        properties[key] = propertySchema;
      }
    }
  }

  const required = Array.isArray(rawSchema.required)
    ? rawSchema.required.filter(item => typeof item === 'string')
    : undefined;
  const additionalProperties =
    typeof rawSchema.additionalProperties === 'boolean'
      ? rawSchema.additionalProperties
      : true;

  return {
    type: 'object',
    properties: Object.keys(properties).length > 0 ? properties : undefined,
    required: required && required.length > 0 ? required : undefined,
    additionalProperties,
  };
}

export const mcpPlugin: DronePlugin = {
  metadata: {
    id: 'mcp',
    name: 'MCP',
    version: '0.1.0',
    description:
      'Connects to MCP servers and mounts their tools/resources/prompts.',
    defaultEnabled: true,
    dependencies: [
      { id: 'llm', optional: true },
      { id: 'persona', optional: true },
      { id: 'config', optional: true },
    ],
  },
  register: async registration => {
    // Read mcp config live (not a register-time capture) so the swarm underlay
    // value applied at session start is observed. See the onLayersChanged
    // subscriber below.
    const getMcpConfig = (): DroneMcpConfig => registration.getConfig().mcp;
    const sessionConfig = registration.getConfig().session;
    // 10% of context window as byte limit (1 token ≈ 4 bytes), min 1MB
    const defaultMaxResponseSizeBytes = Math.max(
      1024 * 1024,
      Math.round((sessionConfig?.contextWindowTokens ?? 32768) * 4 * 0.1)
    );
    const connections = new Map<string, McpClientConnection>();
    const serverStates = new Map<string, DroneMcpServerState>();
    const serverToolMaps = new Map<
      string,
      Map<string, { definition: DroneToolDefinition; mounted: boolean }>
    >();
    const serverUsedNames = new Map<string, Set<string>>();
    const serverDescriptions = new Map<string, string>();
    const registeredResourceServers = new Set<string>();
    const registeredAuthServers = new Set<string>();
    const llmCapability = registration.request<DroneLlmCapability>('llm');

    function setServerState(state: DroneMcpServerState): void {
      serverStates.set(state.id, { ...state });
    }

    function isExpiringSoon(expiresAt?: number): boolean {
      if (typeof expiresAt !== 'number') return false;
      return expiresAt - Date.now() <= AUTH_REFRESH_SKEW_MS;
    }

    async function refreshOnce(
      serverId: string,
      record: McpAuthRecord
    ): Promise<boolean> {
      if (!record.refreshToken || !record.authorizationServerUrl) return false;
      try {
        const metadata = record.tokenEndpoint
          ? ({
              token_endpoint: record.tokenEndpoint,
            } as AuthorizationServerMetadata)
          : undefined;
        const tokens = await refreshAuthorization(
          record.authorizationServerUrl,
          {
            metadata,
            clientInformation: {
              client_id: record.clientId,
              ...(record.clientSecret
                ? { client_secret: record.clientSecret }
                : {}),
            },
            refreshToken: record.refreshToken,
            resource: record.resource,
            fetchFn: createOAuthFetch(),
          }
        );
        await patchMcpAuthRecord(serverId, {
          accessToken: tokens.access_token,
          ...(tokens.refresh_token
            ? { refreshToken: tokens.refresh_token }
            : {}),
          ...(tokens.scope ? { scope: tokens.scope } : {}),
          expiresAt:
            typeof tokens.expires_in === 'number'
              ? Date.now() + tokens.expires_in * 1000
              : record.expiresAt,
        });
        return true;
      } catch (error) {
        registration.logger.warn(
          `mcp oauth refresh failed for ${serverId}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        return false;
      }
    }

    function buildAuthHooks(
      serverId: string,
      getConnection: () => McpClientConnection | undefined
    ): McpAuthHooks {
      const getAuthHeaders = async (): Promise<Record<string, string>> => {
        const record = await readMcpAuthRecord(serverId);
        if (!record?.accessToken) return {};
        if (isExpiringSoon(record.expiresAt)) {
          const refreshed = await refreshOnce(serverId, record);
          if (!refreshed) return {};
        }
        const latest = await readMcpAuthRecord(serverId);
        return latest?.accessToken
          ? { Authorization: `Bearer ${latest.accessToken}` }
          : {};
      };
      const onUnauthorized = async (): Promise<boolean> => {
        const record = await readMcpAuthRecord(serverId);
        if (!record) return false;
        return refreshOnce(serverId, record);
      };
      const onAuthRequired = (message: string): void => {
        const connection = getConnection();
        if (!connection) return;
        connection.state.authStatus = 'auth_required';
        connection.state.authRequired = true;
        connection.state.authError = message;
        setServerState(connection.state);
      };
      return { getAuthHeaders, onUnauthorized, onAuthRequired };
    }

    function isAuthServer(
      serverConfig: DroneMcpServerConfig
    ): serverConfig is DroneMcpStreamableHttpServerConfig & {
      auth: NonNullable<DroneMcpStreamableHttpServerConfig['auth']> & {
        enabled: true;
      };
    } {
      return (
        serverConfig.transport === 'streamable_http' &&
        serverConfig.auth?.enabled === true
      );
    }

    async function applyAuthStatus(
      serverId: string,
      serverConfig: DroneMcpServerConfig,
      state: DroneMcpServerState
    ): Promise<void> {
      if (!isAuthServer(serverConfig)) {
        state.authStatus = 'none';
        return;
      }
      const record = await readMcpAuthRecord(serverId);
      if (record?.accessToken) {
        state.authStatus = 'authorized';
        state.authRequired = false;
        state.authIssuer = record.issuer || undefined;
        state.tokenExpiresAt = record.expiresAt;
      } else {
        state.authStatus = 'auth_required';
        state.authRequired = true;
      }
    }

    async function connectServer(
      serverId: string,
      serverConfig: DroneMcpServerConfig,
      roots: DroneMcpRoot[]
    ): Promise<void> {
      let connection: McpClientConnection | undefined;
      const onNotification = (method: string, params: unknown): void => {
        if (method === 'notifications/message') {
          const msg = params as {
            level?: string;
            logger?: string;
            data?: unknown;
          };
          const level = msg?.level ?? 'info';
          const loggerName = msg?.logger ? ` [${msg.logger}]` : '';
          const dataStr =
            typeof msg?.data === 'string'
              ? msg.data
              : JSON.stringify(msg?.data);
          const message = `mcp server ${serverId} log${loggerName}: ${dataStr}`;
          switch (level) {
            case 'warning':
              registration.logger.warn(message);
              break;
            case 'error':
              registration.logger.error(message);
              break;
            case 'debug':
            case 'info':
            default:
              registration.logger.info(message);
              break;
          }
          return;
        }
        registration.logger.info(
          `mcp server ${serverId} notification: ${method}`
        );
        if (method === 'notifications/tools/list_changed' && connection) {
          void handleToolsListChanged(serverId, connection, serverConfig);
        }
      };
      const onStreamError = (message: string): void => {
        registration.logger.warn(
          `mcp server ${serverId} stream error: ${message}`
        );
        if (connection) {
          connection.state.streaming = false;
          connection.state.lastStreamError = message;
          setServerState(connection.state);
        }
      };
      const onReconnected = async (): Promise<void> => {
        if (!connection) return;
        await withKeyLock(`mcp:${serverId}`, () =>
          reconcileServerTools(
            serverId,
            connection!,
            serverConfig,
            'reconnected'
          )
        );
      };
      const onStreamOpened = (): void => {
        if (!connection) return;
        connection.state.streaming = true;
        connection.state.lastStreamError = undefined;
        setServerState(connection.state);
      };
      try {
        connection = await createMcpClientConnection({
          serverId,
          config: serverConfig,
          defaultRequestTimeoutMs: getMcpConfig().requestTimeoutMs,
          defaultSpawnTimeoutMs: getMcpConfig().spawnTimeoutMs,
          defaultRetryCount: getMcpConfig().retryCount,
          defaultRetryDelayMs: getMcpConfig().retryDelayMs,
          defaultMaxListPages: getMcpConfig().maxListPages,
          defaultMaxListItems: getMcpConfig().maxListItems,
          defaultCompatibilityMode: getMcpConfig().compatibilityMode,
          defaultMaxResponseSizeBytes,
          onNotification,
          onStreamError,
          onReconnected,
          onStreamOpened,
          logger: registration.logger,
          roots,
          ...(isAuthServer(serverConfig)
            ? { auth: buildAuthHooks(serverId, () => connection) }
            : {}),
        });
        connections.set(serverId, connection);
        await applyAuthStatus(serverId, serverConfig, connection.state);
        setServerState(connection.state);

        await withKeyLock(`mcp:${serverId}`, () =>
          reconcileServerTools(serverId, connection!, serverConfig, 'ready')
        );

        registration.logger.info(
          `mcp server ready: ${serverId} (${connection.state.transport}, discovered ${connection.state.discoveredToolCount}, mounted ${connection.state.mountedToolCount} tool(s))`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const authRequired = error instanceof McpAuthRequiredError;
        if (!authRequired) {
          registration.logger.warn(
            `mcp server unavailable: ${serverId} (${message})`
          );
        }
        const failedState: DroneMcpServerState = {
          id: serverId,
          transport:
            serverConfig.transport === 'streamable_http'
              ? 'streamable_http'
              : 'stdio',
          ownership:
            serverConfig.transport === 'streamable_http'
              ? 'external'
              : 'spawned',
          status: 'error',
          detail:
            serverConfig.transport === 'streamable_http'
              ? serverConfig.url
              : `${serverConfig.command}${
                  serverConfig.args && serverConfig.args.length > 0
                    ? ` ${serverConfig.args.join(' ')}`
                    : ''
                }`,
          discoveredToolCount: 0,
          mountedToolCount: 0,
          filteredToolCount: 0,
          toolsListTruncated: false,
          resourcesListTruncated: false,
          promptsListTruncated: false,
          compatibilityMode:
            serverConfig.transport === 'streamable_http'
              ? (serverConfig.compatibilityMode ??
                getMcpConfig().compatibilityMode)
              : undefined,
          retryCount: serverConfig.retryCount ?? getMcpConfig().retryCount,
          retryAttemptCount: 0,
          lastErrorCategory: 'unknown',
          lastError: message,
        };
        if (authRequired) {
          failedState.authStatus = 'auth_required';
          failedState.authRequired = true;
          failedState.authError = message;
          failedState.detail = `${failedState.detail} — run mcp__${serverId}__authorize`;
        }
        setServerState(failedState);
      }
    }

    function buildRoots(): DroneMcpRoot[] {
      const defaultRoots: DroneMcpRoot[] = [
        { uri: `file://${process.cwd()}`, name: 'Project Root' },
        { uri: `file://${os.homedir()}`, name: 'Home Directory' },
      ];
      return [...defaultRoots, ...(getMcpConfig().roots ?? [])];
    }

    async function reconnectServer(
      serverId: string,
      serverConfig: DroneMcpServerConfig
    ): Promise<void> {
      await connections.get(serverId)?.disconnect();
      connections.delete(serverId);
      await connectServer(serverId, serverConfig, buildRoots());
    }

    /**
     * Connect servers the swarm config underlay added. The `onPluginsLoaded`
     * connect pass runs before the underlay is applied (the swarm plugin
     * applies it in `onSessionStart`), so a distributed server is missing from
     * the baseline connect. This runs on the first `onLayersChanged` fire —
     * the session-start rebuild — and is ADD-ONLY: it connects ids not already
     * connected, and never disconnects or reconnects. A later change takes
     * effect at the next session start.
     */
    async function connectUnderlayServers(): Promise<void> {
      const cfg = getMcpConfig();
      if (!cfg.enabled) {
        return;
      }
      const roots = buildRoots();
      for (const [serverId, serverConfig] of Object.entries(cfg.servers)) {
        if (serverConfig === null || connections.has(serverId)) {
          continue;
        }
        await connectServer(serverId, serverConfig, roots);
      }
    }

    const configCapability =
      registration.request<DroneConfigCapability>('config');
    let underlayReconciled = false;
    if (configCapability?.onLayersChanged) {
      configCapability.onLayersChanged(() => {
        if (underlayReconciled) {
          return;
        }
        // Latch only when a fire actually has a server to connect, so an
        // unrelated first fire (e.g. a plugin's `applyLive`) cannot consume the
        // one shot and leave the underlay's servers unconnected. The latch is
        // set synchronously, so a second fire cannot start a concurrent pass.
        const cfg = getMcpConfig();
        const hasUnconnected =
          cfg.enabled &&
          Object.entries(cfg.servers).some(
            ([serverId, serverConfig]) =>
              serverConfig !== null && !connections.has(serverId)
          );
        if (!hasUnconnected) {
          return;
        }
        underlayReconciled = true;
        void connectUnderlayServers();
      });
    }

    function registerResourcePromptTools(
      serverId: string,
      connection: McpClientConnection
    ): void {
      registration.registerTool({
        name: `${serverId}__list`,
        description:
          `List MCP resources, resource templates, or prompts for server ${serverId}. ` +
          `Use type="resources", type="resource_templates", or type="prompts".`,
        inputSchema: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: ['resources', 'resource_templates', 'prompts'],
              description:
                'What to list: resources, resource_templates, or prompts.',
            },
          },
          required: ['type'],
          additionalProperties: false,
        },
        execute: async input => {
          const listType = input.type as string;
          if (listType === 'resources') {
            const resources = await connection.listResources();
            return JSON.stringify({ serverId, resources }, null, 2);
          }
          if (listType === 'resource_templates') {
            const templates = await connection.listResourceTemplates();
            return JSON.stringify({ serverId, templates }, null, 2);
          }
          if (listType === 'prompts') {
            const prompts = await connection.listPrompts();
            return JSON.stringify({ serverId, prompts }, null, 2);
          }
          throw new Error(`Unknown list type: ${listType}`);
        },
      });

      registration.registerTool({
        name: `${serverId}__get`,
        description:
          `Get an MCP resource or prompt from server ${serverId}. ` +
          `Use type="resource" with a uri to read a resource. ` +
          `Use type="prompt" with a name (and optional arguments) to get a prompt.`,
        inputSchema: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: ['resource', 'prompt'],
              description: 'What to get: resource or prompt.',
            },
            uri: {
              type: 'string',
              description:
                'Resource URI to read (required for type="resource").',
            },
            name: {
              type: 'string',
              description: 'Prompt name to fetch (required for type="prompt").',
            },
            arguments: {
              type: 'object',
              description:
                'Optional prompt argument object (for type="prompt").',
              additionalProperties: true,
            },
          },
          required: ['type'],
          additionalProperties: false,
        },
        execute: async input => {
          const getType = input.type as string;
          if (getType === 'resource') {
            const uri = input.uri as string;
            if (typeof uri !== 'string' || uri.trim().length === 0) {
              throw new Error(
                `mcp__${serverId}__get requires a non-empty uri for type="resource".`
              );
            }
            const result = await connection.readResource(uri);
            return JSON.stringify({ serverId, uri, result }, null, 2);
          }
          if (getType === 'prompt') {
            const name = input.name as string;
            if (typeof name !== 'string' || name.trim().length === 0) {
              throw new Error(
                `mcp__${serverId}__get requires a non-empty name for type="prompt".`
              );
            }
            const args = isRecord(input.arguments)
              ? (input.arguments as Record<string, unknown>)
              : undefined;
            const result = await connection.getPrompt(name, args);
            return JSON.stringify({ serverId, name, result }, null, 2);
          }
          throw new Error(`Unknown get type: ${getType}`);
        },
      });
    }

    /**
     * Idempotent, surgical reconcile of a server's tools against the engine
     * registry. Unregisters only tools that vanished, registers only tools
     * that appeared, and leaves persisting tools untouched so their engine
     * mount state is preserved. Callers serialize via `withKeyLock`.
     */
    async function reconcileServerTools(
      serverId: string,
      connection: McpClientConnection,
      serverConfig: { allowedTools?: string[] },
      logMessage: string
    ): Promise<void> {
      const tools = await connection.listTools();
      const allowlist = serverConfig.allowedTools;
      const allowedToolSet = allowlist ? new Set(allowlist) : undefined;
      const allowedTools = allowedToolSet
        ? tools.filter((t: McpToolMeta) => allowedToolSet.has(t.name))
        : tools;

      const description = await getOrCreateServerDescription(
        serverId,
        tools.map(t => ({ name: t.name, description: t.description })),
        llmCapability,
        registration.logger
      );
      if (description) serverDescriptions.set(serverId, description);

      const oldMap =
        serverToolMaps.get(serverId) ??
        new Map<
          string,
          { definition: DroneToolDefinition; mounted: boolean }
        >();
      const usedNames = serverUsedNames.get(serverId) ?? new Set<string>();
      const newMap = new Map<
        string,
        { definition: DroneToolDefinition; mounted: boolean }
      >();

      const newNames = new Set(allowedTools.map(t => t.name));
      for (const [oldName, entry] of oldMap) {
        if (!newNames.has(oldName)) {
          registration.unregisterTool(`mcp__${entry.definition.name}`);
          usedNames.delete(entry.definition.name);
        }
      }
      for (const tool of allowedTools) {
        const existing = oldMap.get(tool.name);
        if (existing) {
          newMap.set(tool.name, existing);
          continue;
        }
        const mountedName = `${serverId}__${sanitizeToolSegment(tool.name, usedNames)}`;
        const toolDef: DroneToolDefinition = {
          name: mountedName,
          description:
            tool.description ??
            `MCP tool ${tool.name} from server ${serverId}.`,
          inputSchema: toDroneInputSchema(tool.inputSchema),
          execute: async toolInput => {
            const result = await connection.callTool(tool.name, toolInput);
            return splitToolResultBlocks(result);
          },
        };
        registration.registerTool(toolDef);
        newMap.set(tool.name, { definition: toolDef, mounted: false });
      }
      serverToolMaps.set(serverId, newMap);
      serverUsedNames.set(serverId, usedNames);

      connection.state.discoveredToolCount = tools.length;
      connection.state.filteredToolCount = tools.length - allowedTools.length;
      connection.state.mountedToolCount = Array.from(newMap.values()).filter(
        e => e.mounted
      ).length;

      if (!registeredResourceServers.has(serverId)) {
        registerResourcePromptTools(serverId, connection);
        registeredResourceServers.add(serverId);
      }
      setServerState(connection.state);

      registration.logger.info(
        `mcp server ${logMessage}: ${serverId} (discovered ${connection.state.discoveredToolCount} tool(s), mounted ${connection.state.mountedToolCount})`
      );
    }

    function collectServerSummaries(): McpServerSummary[] {
      const personaCap =
        registration.request<DronePersonaCapability>('persona');
      const summaries: McpServerSummary[] = [];
      for (const serverId of Object.keys(getMcpConfig().servers)) {
        const state = serverStates.get(serverId);
        if (!state) continue;
        const descriptors: DroneToolDescriptor[] = Array.from(
          serverToolMaps.get(serverId)?.values() ?? []
        ).map(entry => ({
          name: getCanonicalToolName('mcp', entry.definition.name),
          description: entry.definition.description,
          defaultHidden: false,
          alwaysVisible: entry.definition.alwaysVisible,
          defaultMounted: entry.definition.defaultMounted,
        }));
        const visible = personaCap
          ? personaCap.getFilteredTools(descriptors)
          : descriptors.filter(d => !d.defaultHidden);
        summaries.push({
          id: serverId,
          state,
          description: serverDescriptions.get(serverId),
          availableToolCount: visible.length,
        });
      }
      return summaries;
    }

    registration.registerPromptFragment({
      key: 'mcp-servers',
      phase: 'header',
      render: async () => renderServerSection(collectServerSummaries()),
    });

    registration.registerPromptFragment({
      key: 'mcp-server-status',
      phase: 'footer',
      render: async () => renderStatusSection(collectServerSummaries()),
    });

    async function handleToolsListChanged(
      serverId: string,
      connection: McpClientConnection,
      serverConfig: { allowedTools?: string[] }
    ): Promise<void> {
      if (!serverToolMaps.has(serverId)) return;
      await withKeyLock(`mcp:${serverId}`, () =>
        reconcileServerTools(
          serverId,
          connection,
          serverConfig,
          'tools list changed'
        )
      );
    }

    // Register server_status once at plugin registration time
    registration.registerTool({
      name: 'server_status',
      description:
        'List MCP server connection state and tool counts for this session. ' +
        'Per server: discoveredToolCount is every tool the server exposes, ' +
        'filteredToolCount is the number hidden by the server allowedTools ' +
        'list, and mountedToolCount is the number currently mounted.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
      },
      execute: async () =>
        JSON.stringify(
          {
            servers: Array.from(serverStates.values()),
          },
          null,
          2
        ),
    });

    // Register per-server authorize/logout tools at plugin registration time.
    // Both stay unmounted; the footer fragment names the authorize tool.
    for (const [serverId, serverConfig] of Object.entries(
      getMcpConfig().servers
    )) {
      if (!isAuthServer(serverConfig) || registeredAuthServers.has(serverId)) {
        continue;
      }
      registeredAuthServers.add(serverId);
      const serverUrl = serverConfig.url;
      const oauthConfig = serverConfig.auth;
      registration.registerTool({
        name: `${serverId}__authorize`,
        description:
          `Start or finish the OAuth login for MCP server ${serverId}. ` +
          `Call with no arguments to get the authorization URL. ` +
          `Then call again with the full URL from the browser address bar.`,
        inputSchema: {
          type: 'object',
          properties: {
            callbackUrl: {
              type: 'string',
              description:
                'Full redirect URL from the browser address bar, including code and state.',
            },
          },
          additionalProperties: false,
        },
        execute: async input => {
          const callbackUrl =
            isRecord(input) && typeof input.callbackUrl === 'string'
              ? input.callbackUrl
              : undefined;
          const result = await runMcpAuthorize({
            serverId,
            serverUrl,
            oauthConfig,
            callbackUrl,
            elicitation: registration.requestElicitation(),
            logger: registration.logger,
          });
          if (result.status === 'redirect') {
            return JSON.stringify(
              {
                status: 'redirect',
                authorizationUrl: result.authorizationUrl,
                instruction:
                  `Open the URL, approve access, then call ` +
                  `mcp__${serverId}__authorize again with the full redirect ` +
                  `URL from the browser address bar as {"callbackUrl": "..."}.`,
              },
              null,
              2
            );
          }
          await reconnectServer(serverId, serverConfig);
          return JSON.stringify({ status: 'authorized', serverId }, null, 2);
        },
      });
      registration.registerTool({
        name: `${serverId}__logout`,
        description: `Remove the stored OAuth credential for MCP server ${serverId}.`,
        inputSchema: { type: 'object', additionalProperties: false },
        execute: async () => {
          await deleteMcpAuthRecord(serverId);
          await reconnectServer(serverId, serverConfig);
          const state = serverStates.get(serverId);
          if (state) {
            state.authStatus = 'none';
            state.authRequired = false;
            state.authIssuer = undefined;
            state.tokenExpiresAt = undefined;
            state.authError = undefined;
            setServerState(state);
          }
          return JSON.stringify({ status: 'logged_out', serverId }, null, 2);
        },
      });
    }

    registerMcpCommand(registration, {
      listServerIds: () => Object.keys(getMcpConfig().servers),
      getServerState: serverId => serverStates.get(serverId),
      getServerConfig: serverId => getMcpConfig().servers[serverId],
      isAuthServer,
      reconnect: reconnectServer,
      requestElicitation: () => registration.requestElicitation(),
      logger: registration.logger,
    });

    registration.hooks.onPluginsLoaded(async () => {
      if (!getMcpConfig().enabled) {
        registration.logger.info('mcp runtime disabled by config');
        return;
      }

      const configuredServers = Object.entries(getMcpConfig().servers);
      if (configuredServers.length === 0) {
        registration.logger.info('mcp enabled but no servers configured');
        return;
      }

      const cachedDescriptions = await readCachedDescriptions();
      for (const [serverId, description] of Object.entries(
        cachedDescriptions
      )) {
        if (!serverDescriptions.has(serverId)) {
          serverDescriptions.set(serverId, description);
        }
      }

      const defaultRoots: DroneMcpRoot[] = [
        { uri: `file://${process.cwd()}`, name: 'Project Root' },
        { uri: `file://${os.homedir()}`, name: 'Home Directory' },
      ];
      const roots = [...defaultRoots, ...(getMcpConfig().roots ?? [])];

      for (const [serverId, serverConfig] of configuredServers) {
        await connectServer(serverId, serverConfig, roots);
      }
    });

    registration.hooks.onShutdown(async () => {
      await Promise.all(
        [...connections.values()].map(connection => connection.disconnect())
      );
      for (const connection of connections.values()) {
        setServerState(connection.state);
      }
    });
  },
};
