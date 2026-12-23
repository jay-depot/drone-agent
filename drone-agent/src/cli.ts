export type CliOptions = {
  debugSubsystems: string[];
  once: boolean;
  outputPlain: boolean;
  outputJson: boolean;
  /** When true, the agent was spawned by a beacon (swarm listen-mode). */
  swarm: boolean;
  /** Session id assigned by the beacon spawner (drives swarm registration). */
  sessionId?: string;
  /** Spawn record id assigned by the beacon spawner (used for pid lookup). */
  spawnId?: string;
  /** Beacon host override (falls through to swarm config). */
  beaconHost?: string;
  /** Beacon port override (falls through to swarm config). */
  beaconPort?: number;
  /** Beacon HTTPS override (falls through to swarm config). */
  beaconUseHttps?: boolean;
  /** Path to the beacon certificate for pinning (falls through to swarm config). */
  beaconCertPath?: string;
  /** Initial task for a beacon-spawned agent (becomes the first user turn). */
  task?: string;
  /** Working directory for a beacon-spawned agent (already set as process cwd). */
  workingDir?: string;
  /** Free-form hint identifying the session's origin (set by the spawning extension). */
  extensionHint?: string;
  modelOverride?: string;
  configDir?: string;
  /** Env file to load before config resolution (default: <config-dir>/.drone-agent/env). */
  envFile?: string;
  pluginOverrides: string[];
  /** Plugin-namespaced flags: `--<pluginId>.<flag>[=<value>]`. */
  pluginFlags: Record<string, string | true>;
  subagentId?: string;
  persona?: string;
  workflow?: {
    pluginId: string;
    workflowName: string;
    args: Record<string, string>;
  };
  /** Override session.retry.maxRetries (e.g. for long-running headless agents). */
  retryMaxRetries?: number;
  /** Override session.retry.maxWaitMs (e.g. for long-running headless agents). */
  retryMaxWaitMs?: number;
};

export type CliInvocation =
  | {
      kind: 'tool';
      toolName: string;
      input: Record<string, unknown>;
      options: CliOptions;
    }
  | {
      kind: 'chat';
      prompt: string;
      options: CliOptions;
    }
  | {
      kind: 'workflow';
      options: CliOptions & {
        workflow: NonNullable<CliOptions['workflow']>;
      };
    }
  | {
      kind: 'default';
      options: CliOptions;
    }
  | {
      kind: 'migrate';
      migrateOptions: MigrateCliOptions;
      options: CliOptions;
    }
  | {
      kind: 'help';
      topic: 'main' | 'migrate';
      options: CliOptions;
    };

const HELP_MAIN =
  [
    'Usage: drone-agent [options] [prompt]',
    '',
    'Run the drone coding agent. With no prompt, an interactive session starts.',
    '',
    'Options:',
    '  --once                       Run one turn and exit',
    '  --output-plain               Plain-text output instead of the TUI',
    '  --output-json                NDJSON event output',
    '  --swarm                      Swarm listen-mode (spawned by a beacon)',
    '  --session-id <id>            Session id (set by the swarm spawner)',
    '  --spawn-id <id>              Spawn record id (set by the swarm spawner)',
    '  --beacon-host <host>         Beacon host override',
    '  --beacon-port <port>         Beacon port override',
    '  --beacon-https               Connect to the beacon over HTTPS',
    '  --no-beacon-https            Connect to the beacon over plain HTTP',
    '  --beacon-cert-path <path>    Beacon TLS certificate to pin (loopback beacons)',
    '  --task <text>                Initial task for a spawned agent',
    '  --working-dir <dir>          Working directory for the session',
    '  --extension-hint <hint>      Origin hint set by the spawning extension',
    '  --model <model>              Override the active model',
    '  --config-dir <dir>           Configuration directory',
    '  --env-file <path>            Env file to load before config (default: <config-dir>/.drone-agent/env)',
    '  --plugin <names>             Enable plugins (comma-separated; repeatable)',
    '  --debug <subsystems>         Enable debug logging (comma-separated; repeatable)',
    '  --subagent-id <id>           Subagent id',
    '  --persona <id>               Active persona',
    '  --workflow <plugin>__<name> [--workflow-arg key=value ...]',
    '                               Run a workflow',
    '  --tool <name> [--tool-arg key=value ...]',
    '                               Run one tool and exit',
    '  --retry-max-retries <n>      Override session.retry.maxRetries',
    '  --retry-max-wait-ms <ms>     Override session.retry.maxWaitMs',
    '  --<plugin>.<flag>[=<value>]  Plugin-namespaced flag',
    '  -h, --help                   Show this help message',
    '',
    'Commands:',
    '  migrate [options]            Migrate assets between scopes',
    '',
    'Run drone-migrate --help for the migration options.',
  ].join('\n') + '\n';

const HELP_MIGRATE =
  [
    'Usage: drone-migrate <options>',
    '',
    'Migrate drone assets between scopes.',
    '',
    'Options:',
    '  --list                       List all migratable assets',
    '  --type <type>                Asset type to migrate',
    '  --id <id>                    Specific asset id to migrate',
    '  --from <scope>               Source scope (for batch or demote)',
    '  --to <scope>                 Target scope',
    '  --move                       Delete the source after a successful copy',
    '  --backup-to <path>           Write the raw asset file before migrating',
    '  --pull                       Pull from swarm to local (demote)',
    '  --scope <scope>              Source scope for pull operations',
    '  --persona-id <id>            Owning persona id (for persona-owned skills)',
    '  --beacon-host <host>         Beacon host override',
    '  --beacon-port <port>         Beacon port override',
    '  --config-dir <dir>           Configuration directory',
    '  --env-file <path>            Env file to load before config (default: <config-dir>/.drone-agent/env)',
    '  -h, --help                   Show this help message',
  ].join('\n') + '\n';

/** Render the CLI help text for a topic. */
export function renderHelp(topic: 'main' | 'migrate'): string {
  return topic === 'migrate' ? HELP_MIGRATE : HELP_MAIN;
}

/**
 * CLI options for the `migrate` subcommand.
 */
export type MigrateCliOptions = {
  /** List all migratable assets. */
  list?: boolean;
  /** Asset type to migrate. */
  type?: string;
  /** Specific asset id to migrate. */
  id?: string;
  /** Source scope (for batch or demote). */
  from?: string;
  /** Target scope. */
  to?: string;
  /** When true, delete source after successful copy. */
  move?: boolean;
  /** Backup path — write raw asset file before migrating. */
  backupTo?: string;
  /** When true, pull from swarm to local (demote). */
  pull?: boolean;
  /** Source scope for pull operations. */
  scope?: string;
  /** Beacon host override. */
  beaconHost?: string;
  /** Owning persona id (for persona-owned skills). */
  personaId?: string;
  /** Beacon port override. */
  beaconPort?: number;
};

/**
 * Create a default CliOptions object with all flags set to their defaults.
 */
function createDefaultCliOptions(): CliOptions {
  return {
    once: false,
    outputPlain: false,
    outputJson: false,
    swarm: false,
    pluginOverrides: [],
    pluginFlags: {},
    debugSubsystems: [],
  };
}

/**
 * Parse command-line arguments into a structured CliInvocation.
 */
export function parseCliArgs(argv: string[]): CliInvocation {
  // Check for `migrate` subcommand first (before processing -- options)
  if (argv.length > 0 && argv[0] === 'migrate') {
    return parseMigrateSubcommand(argv.slice(1));
  }

  const options: CliOptions = createDefaultCliOptions();

  const positionalArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      return { kind: 'help', topic: 'main', options };
    }

    if (arg === '--once') {
      options.once = true;
    } else if (arg === '--output-plain') {
      if (options.outputJson) {
        throw new Error(
          'Cannot use --output-plain and --output-json at the same time.'
        );
      }
      options.outputPlain = true;
    } else if (arg === '--output-json') {
      if (options.outputPlain) {
        throw new Error(
          'Cannot use --output-plain and --output-json at the same time.'
        );
      }
      options.outputJson = true;
    } else if (arg === '--swarm') {
      options.swarm = true;
    } else if (arg === '--session-id' && i + 1 < argv.length) {
      options.sessionId = argv[++i];
    } else if (arg === '--spawn-id' && i + 1 < argv.length) {
      options.spawnId = argv[++i];
    } else if (arg === '--beacon-host' && i + 1 < argv.length) {
      options.beaconHost = argv[++i];
    } else if (arg === '--beacon-port' && i + 1 < argv.length) {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --beacon-port value: ${argv[i]}`);
      }
      options.beaconPort = parsed;
    } else if (arg === '--beacon-https') {
      options.beaconUseHttps = true;
    } else if (arg === '--no-beacon-https') {
      options.beaconUseHttps = false;
    } else if (arg === '--beacon-cert-path' && i + 1 < argv.length) {
      options.beaconCertPath = argv[++i];
    } else if (arg === '--task' && i + 1 < argv.length) {
      options.task = argv[++i];
    } else if (arg === '--working-dir' && i + 1 < argv.length) {
      options.workingDir = argv[++i];
    } else if (arg === '--extension-hint' && i + 1 < argv.length) {
      options.extensionHint = argv[++i];
    } else if (arg === '--model' && i + 1 < argv.length) {
      options.modelOverride = argv[++i];
    } else if (arg === '--config-dir' && i + 1 < argv.length) {
      options.configDir = argv[++i];
    } else if (arg === '--env-file' && i + 1 < argv.length) {
      options.envFile = argv[++i];
    } else if (arg === '--plugin' && i + 1 < argv.length) {
      // Support comma-separated plugin names: --plugin bootstrap,lsp,git
      // Also support repeated flags: --plugin bootstrap --plugin lsp
      for (const name of argv[++i].split(',')) {
        const trimmed = name.trim();
        if (trimmed.length > 0) {
          options.pluginOverrides.push(trimmed);
        }
      }
    } else if (arg === '--debug' && i + 1 < argv.length) {
      for (const name of argv[++i].split(',')) {
        const trimmed = name.trim();
        if (trimmed.length > 0) {
          options.debugSubsystems.push(trimmed);
        }
      }
    } else if (arg === '--subagent-id' && i + 1 < argv.length) {
      options.subagentId = argv[++i];
    } else if (arg === '--persona' && i + 1 < argv.length) {
      options.persona = argv[++i];
    } else if (arg === '--retry-max-retries' && i + 1 < argv.length) {
      const raw = argv[++i];
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid --retry-max-retries value: ${raw}`);
      }
      options.retryMaxRetries = parsed;
    } else if (arg === '--retry-max-wait-ms' && i + 1 < argv.length) {
      const raw = argv[++i];
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid --retry-max-wait-ms value: ${raw}`);
      }
      options.retryMaxWaitMs = parsed;
    } else if (arg === '--workflow' && i + 1 < argv.length) {
      const raw = argv[++i];
      const parts = raw.split('__');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new Error(
          `Invalid workflow format: ${raw}. Expected <plugin>__<workflow>`
        );
      }
      const workflowArgs: Record<string, string> = {};
      while (i + 1 < argv.length && argv[i + 1].startsWith('--workflow-arg')) {
        const argKey = argv[++i];
        if (i + 1 >= argv.length) {
          throw new Error(
            `Missing value for ${argKey}. Usage: --workflow-arg key=value`
          );
        }
        const argValue = argv[++i];
        const eqIndex = argValue.indexOf('=');
        if (eqIndex === -1) {
          throw new Error(
            `Invalid workflow arg format: ${argValue}. Expected key=value`
          );
        }
        const key = argValue.slice(0, eqIndex).trim();
        if (!key) {
          throw new Error(
            `Invalid workflow arg format: ${argValue}. Key cannot be empty.`
          );
        }
        workflowArgs[key] = argValue.slice(eqIndex + 1);
      }
      options.workflow = {
        pluginId: parts[0],
        workflowName: parts[1],
        args: workflowArgs,
      };
    } else if (arg === '--tool' && i + 1 < argv.length) {
      const toolName = argv[++i];
      const input: Record<string, unknown> = {};
      while (i + 1 < argv.length && argv[i + 1].startsWith('--tool-arg')) {
        const argKey = argv[++i];
        if (i + 1 >= argv.length) {
          throw new Error(
            `Missing value for ${argKey}. Usage: --tool-arg key=value`
          );
        }
        const argValue = argv[++i];
        const eqIndex = argValue.indexOf('=');
        if (eqIndex === -1) {
          throw new Error(
            `Invalid tool arg format: ${argValue}. Expected key=value`
          );
        }
        input[argValue.slice(0, eqIndex)] = argValue.slice(eqIndex + 1);
      }
      return { kind: 'tool', toolName, input, options };
    } else if (arg.startsWith('--') && arg.slice(2).includes('.')) {
      // Plugin-namespaced flag: --<pluginId>.<flag>[=<value>]. Parsed
      // liberally here and validated by the owning plugin after registration —
      // plugins are not registered when the CLI is parsed.
      const raw = arg.slice(2);
      const eq = raw.indexOf('=');
      let key: string;
      let value: string | true;
      if (eq >= 0) {
        key = raw.slice(0, eq);
        value = raw.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        key = raw;
        value = argv[++i];
      } else {
        key = raw;
        value = true;
      }
      options.pluginFlags[key] = value;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionalArgs.push(arg);
    }
  }

  if (options.workflow) {
    return { kind: 'workflow', options } as CliInvocation;
  }

  if (positionalArgs.length > 0) {
    return { kind: 'chat', prompt: positionalArgs.join(' '), options };
  }

  options.subagentId ??= process.env.DRONE_SUBAGENT_ID;
  options.sessionId ??= process.env.DRONE_SESSION_ID;
  options.extensionHint ??= process.env.DRONE_EXTENSION_HINT;

  return { kind: 'default', options };
}

/**
 * Parse arguments for the `migrate` subcommand.
 */
function parseMigrateSubcommand(args: string[]): CliInvocation {
  const migrateOptions: MigrateCliOptions = {};
  const options: CliOptions = createDefaultCliOptions();

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '--help' || arg === '-h') {
      return { kind: 'help', topic: 'migrate', options };
    }

    if (arg === '--list') {
      migrateOptions.list = true;
    } else if (arg === '--type' && i + 1 < args.length) {
      migrateOptions.type = args[++i];
    } else if (arg === '--id' && i + 1 < args.length) {
      migrateOptions.id = args[++i];
    } else if (arg === '--from' && i + 1 < args.length) {
      migrateOptions.from = args[++i];
    } else if (arg === '--to' && i + 1 < args.length) {
      migrateOptions.to = args[++i];
    } else if (arg === '--move') {
      migrateOptions.move = true;
    } else if (arg === '--backup-to' && i + 1 < args.length) {
      migrateOptions.backupTo = args[++i];
    } else if (arg === '--pull') {
      migrateOptions.pull = true;
    } else if (arg === '--scope' && i + 1 < args.length) {
      migrateOptions.scope = args[++i];
    } else if (arg === '--persona-id' && i + 1 < args.length) {
      migrateOptions.personaId = args[++i];
    } else if (arg === '--beacon-host' && i + 1 < args.length) {
      migrateOptions.beaconHost = args[++i];
    } else if (arg === '--beacon-port' && i + 1 < args.length) {
      migrateOptions.beaconPort = Number(args[++i]);
    } else if (arg === '--config-dir' && i + 1 < args.length) {
      options.configDir = args[++i];
    } else if (arg === '--env-file' && i + 1 < args.length) {
      options.envFile = args[++i];
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown migrate option: ${arg}`);
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  return {
    kind: 'migrate',
    migrateOptions,
    options,
  };
}
