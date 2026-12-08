import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { DroneLogger } from 'drone-core';

export type McpCallbackServer = {
  redirectUri: string;
  /** Resolves with the query parameters of the first valid callback. */
  result: Promise<{ code: string; state: string; rawUrl: string }>;
  close: () => Promise<void>;
};

const SUCCESS_HTML = `<!doctype html>
<html>
  <head><title>Authorization complete</title></head>
  <body style="font-family: sans-serif; padding: 2rem">
    <h1>Authorization complete</h1>
    <p>You can close this window and return to drone-agent.</p>
  </body>
</html>`;

/**
 * Start a short-lived loopback HTTP listener for the OAuth redirect. Resolves
 * with the `code` and `state` of the first callback whose `state` matches
 * `expectedState`; a mismatching callback is rejected with 400 and the server
 * keeps waiting. The listener closes when the result resolves or the timeout
 * fires.
 */
export async function startMcpCallbackServer(options: {
  bindHost: string;
  port: number;
  path?: string;
  expectedState: string;
  timeoutMs: number;
  logger: DroneLogger;
}): Promise<McpCallbackServer> {
  const path = options.path ?? '/callback';

  let resolveResult: (value: {
    code: string;
    state: string;
    rawUrl: string;
  }) => void;
  let rejectResult: (reason: Error) => void;
  let settled = false;

  const result = new Promise<{ code: string; state: string; rawUrl: string }>(
    (resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    }
  );

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res);
  });

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    if (req.method !== 'GET') {
      res.writeHead(405).end('Method Not Allowed');
      return;
    }
    const requestUrl = new URL(
      req.url ?? '/',
      `http://${options.bindHost}:${options.port}`
    );
    if (requestUrl.pathname !== path) {
      res.writeHead(404).end('Not Found');
      return;
    }
    const code = requestUrl.searchParams.get('code') ?? '';
    const state = requestUrl.searchParams.get('state') ?? '';
    if (state !== options.expectedState) {
      options.logger.warn(
        `MCP OAuth callback rejected: state mismatch for ${requestUrl.pathname}`
      );
      res.writeHead(400, { 'content-type': 'text/plain' }).end(
        'State mismatch. Return to drone-agent and retry the authorization.'
      );
      return;
    }
    if (settled) {
      res.writeHead(200, { 'content-type': 'text/html' }).end(SUCCESS_HTML);
      return;
    }
    settled = true;
    res.writeHead(200, { 'content-type': 'text/html' }).end(SUCCESS_HTML);
    resolveResult({ code, state, rawUrl: requestUrl.toString() });
    void close();
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(
          new Error(
            `MCP OAuth callback port ${options.port} is already in use. ` +
              `Set auth.callbackPort or DRONE_OAUTH_CALLBACK_URI_BASE to a free port.`
          )
        );
        return;
      }
      reject(error);
    });
    server.listen(options.port, options.bindHost, () => resolve());
  });

  const address = server.address();
  const boundPort =
    typeof address === 'object' && address ? address.port : options.port;

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new Error(
          `MCP OAuth callback timed out after ${options.timeoutMs} ms.`
        )
      );
    }, options.timeoutMs);
  });

  function close(): Promise<void> {
    if (timer) clearTimeout(timer);
    return new Promise<void>(resolve => {
      server.close(() => resolve());
    });
  }

  return {
    redirectUri: `http://${options.bindHost}:${boundPort}${path}`,
    result: Promise.race([result, timeout]),
    close,
  };
}
