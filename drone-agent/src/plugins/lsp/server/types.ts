import { type ChildProcessWithoutNullStreams } from 'node:child_process';
import { type Socket } from 'node:net';
import type { ChildProcessTransport, JsonRpcClient } from '../transport.js';

export type DocumentState = {
  uri: string;
  languageId: string;
  version: number;
  text: string;
  mtimeMs: number;
  size: number;
};

export type ServerRuntime = {
  id: string;
  /** Bare spec id, e.g. 'typescript'. Shared by every root instance. */
  serverId: string;
  language: string;
  transport: 'stdio' | 'tcp';
  ownership: 'spawned' | 'external';
  detail: string;
  /** Absolute project root this instance serves. */
  root: string;
  /**
   * True when the server was started from a spec with root patterns, so
   * it only serves files under `root`. Ambient servers (no root patterns)
   * serve any matching file regardless of location.
   */
  projectOriented: boolean;
  fileExtensions: string[];
  client: JsonRpcClient;
  documents: Map<string, DocumentState>;
  childProcess?: ChildProcessWithoutNullStreams;
  childTransport?: ChildProcessTransport;
  socket?: Socket;
};
