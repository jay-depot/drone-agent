import { randomBytes } from 'node:crypto';
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  patchMcpAuthRecord,
  readMcpAuthRecord,
  type McpAuthRecord,
} from './credentials.js';

export type McpOAuthProviderOptions = {
  serverId: string;
  serverUrl: string;
  clientName: string;
  redirectUrl: string;
  scopes?: string[];
  /** Send the RFC 8707 resource parameter. Default true. */
  resourceIndicator?: boolean;
  /** Route the authorization URL to the caller instead of a browser. */
  onRedirect: (url: URL) => void;
};

function generateState(): string {
  return randomBytes(16).toString('hex');
}

function emptyRecord(): McpAuthRecord {
  return { issuer: '', clientId: '', redirectUri: '' };
}

/**
 * Adapts the on-disk credential store to the SDK's `OAuthClientProvider`
 * interface. Every read and write goes through the serialized store, so the
 * SDK never sees a torn record.
 */
export function createMcpOAuthProvider(
  options: McpOAuthProviderOptions
): OAuthClientProvider {
  const scope = options.scopes?.length
    ? options.scopes.join(' ')
    : undefined;

  const read = async (): Promise<McpAuthRecord> =>
    (await readMcpAuthRecord(options.serverId)) ?? emptyRecord();

  const provider: OAuthClientProvider = {
    get redirectUrl(): string {
      return options.redirectUrl;
    },

    get clientMetadata(): OAuthClientMetadata {
      return {
        client_name: options.clientName,
        redirect_uris: [options.redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...(scope ? { scope } : {}),
      };
    },

    async state(): Promise<string> {
      const record = await read();
      if (record.pending?.state) return record.pending.state;
      const state = generateState();
      await patchMcpAuthRecord(options.serverId, {
        pending: {
          codeVerifier: record.pending?.codeVerifier ?? '',
          state,
          redirectUri: record.pending?.redirectUri ?? options.redirectUrl,
        },
      });
      return state;
    },

    async clientInformation(): Promise<
      OAuthClientInformationMixed | undefined
    > {
      const record = await read();
      if (!record.clientId) return undefined;
      return {
        client_id: record.clientId,
        ...(record.clientSecret ? { client_secret: record.clientSecret } : {}),
        ...(record.issuer ? { issuer: record.issuer } : {}),
      };
    },

    async saveClientInformation(
      info: OAuthClientInformationMixed
    ): Promise<void> {
      await patchMcpAuthRecord(options.serverId, {
        clientId: info.client_id,
        ...(info.client_secret ? { clientSecret: info.client_secret } : {}),
        ...(info.issuer ? { issuer: info.issuer } : {}),
      });
    },

    async tokens(): Promise<OAuthTokens | undefined> {
      const record = await read();
      if (!record.accessToken) return undefined;
      const expiresIn =
        typeof record.expiresAt === 'number'
          ? Math.max(0, Math.floor((record.expiresAt - Date.now()) / 1000))
          : undefined;
      return {
        access_token: record.accessToken,
        token_type: 'Bearer',
        ...(record.refreshToken ? { refresh_token: record.refreshToken } : {}),
        ...(record.scope ? { scope: record.scope } : {}),
        ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
        ...(record.issuer ? { issuer: record.issuer } : {}),
      };
    },

    async saveTokens(tokens: OAuthTokens): Promise<void> {
      const record = await read();
      const expiresAt =
        typeof tokens.expires_in === 'number'
          ? Date.now() + tokens.expires_in * 1000
          : record.expiresAt;
      await patchMcpAuthRecord(options.serverId, {
        accessToken: tokens.access_token,
        ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
        ...(tokens.scope ? { scope: tokens.scope } : {}),
        ...(tokens.issuer ? { issuer: tokens.issuer } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      });
    },

    redirectToAuthorization(url: URL): void {
      options.onRedirect(url);
    },

    async saveCodeVerifier(codeVerifier: string): Promise<void> {
      const record = await read();
      await patchMcpAuthRecord(options.serverId, {
        pending: {
          codeVerifier,
          state: record.pending?.state ?? generateState(),
          redirectUri: record.pending?.redirectUri ?? options.redirectUrl,
        },
      });
    },

    async codeVerifier(): Promise<string> {
      const record = await read();
      if (!record.pending?.codeVerifier) {
        throw new Error(
          `No PKCE code verifier stored for MCP server ${options.serverId}.`
        );
      }
      return record.pending.codeVerifier;
    },

    async saveDiscoveryState(state: OAuthDiscoveryState): Promise<void> {
      await patchMcpAuthRecord(options.serverId, {
        discoveryState: state,
        ...(state.authorizationServerUrl
          ? { authorizationServerUrl: state.authorizationServerUrl }
          : {}),
        ...(state.authorizationServerMetadata?.token_endpoint
          ? { tokenEndpoint: state.authorizationServerMetadata.token_endpoint }
          : {}),
      });
    },

    async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
      const record = await read();
      return record.discoveryState as OAuthDiscoveryState | undefined;
    },

    async invalidateCredentials(
      invalidateScope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'
    ): Promise<void> {
      const clearTokens = {
        accessToken: undefined,
        refreshToken: undefined,
        expiresAt: undefined,
        scope: undefined,
      };
      const clearVerifier = { pending: undefined };
      const clearDiscovery = {
        discoveryState: undefined,
        authorizationServerUrl: undefined,
        tokenEndpoint: undefined,
      };
      const clearClient = { clientId: '', clientSecret: undefined };
      switch (invalidateScope) {
        case 'tokens':
          await patchMcpAuthRecord(options.serverId, clearTokens);
          break;
        case 'verifier':
          await patchMcpAuthRecord(options.serverId, clearVerifier);
          break;
        case 'discovery':
          await patchMcpAuthRecord(options.serverId, clearDiscovery);
          break;
        case 'client':
          await patchMcpAuthRecord(options.serverId, clearClient);
          break;
        case 'all':
          await patchMcpAuthRecord(options.serverId, {
            ...clearTokens,
            ...clearVerifier,
            ...clearDiscovery,
          });
          break;
      }
    },
  };

  if (options.resourceIndicator === false) {
    // Returning undefined suppresses the RFC 8707 `resource` parameter, for
    // authorization servers that reject it.
    provider.validateResourceURL = async () => undefined;
  }

  return provider;
}
