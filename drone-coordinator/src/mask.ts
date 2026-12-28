/**
 * Mask a secret config value for read endpoints: `••••` + last 4 chars of the
 * raw value. Nested JSON provider entries get their `apiKey` field masked too;
 * scalar values are masked directly. A value that is entirely a `${VAR}`
 * template is preserved verbatim — a template is not itself a secret, and
 * masking it would corrupt the entry before the receiver (agent) interpolates
 * it from its own environment at session-apply time. Templates embedded
 * mid-string are still masked.
 */
export function maskSecretValue(value: string): string {
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (
          (k === 'apiKey' || k === 'api_key' || k.endsWith('Key')) &&
          typeof v === 'string'
        ) {
          copy[k] = maskScalar(v);
        } else {
          copy[k] = v;
        }
      }
      return JSON.stringify(copy);
    }
  } catch {
    // Not JSON — fall through to scalar masking.
  }
  return maskScalar(value);
}

export function maskScalar(raw: string): string {
  const trimmed = raw.trim();
  // Whole-value ${VAR} templates must survive masking round-trips intact:
  // the beacon stores the masked value verbatim as a swarm-scope row and the
  // agent underlay consumes it as-is.
  if (/^\$\{[^}]+\}$/.test(trimmed)) {
    return raw;
  }
  if (trimmed.length <= 4) {
    return '••••';
  }
  return `••••${trimmed.slice(-4)}`;
}

/**
 * A header name whose value is always a credential, on any row.
 */
const MASK_ALWAYS_HEADER = /^(authorization|.*-token|.*-key|x-api-key)$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

/**
 * Mask a single map entry. A string value is masked with `maskScalar` (so a
 * whole-value `${VAR}` template survives); any non-string value (a nested
 * object, an array, a number) is replaced with a full mask, because a
 * credential could be nested inside it and its shape is not preserved on read.
 */
function maskMapValue(raw: unknown): unknown {
  return typeof raw === 'string' ? maskScalar(raw) : '••••';
}

/**
 * Mask an MCP server entry for a read endpoint. The top-level walk in
 * `maskSecretValue` only reaches `apiKey`-style keys, so a credential inside
 * `headers`, stdio `env`, or `auth.clientSecret` would leak. This masks:
 *   - every `headers` value when the row is secret, plus any header whose name
 *     is a credential name (`Authorization`, `*-token`, `*-key`, `x-api-key`)
 *     on any row;
 *   - every `env` value when the row is secret;
 *   - `auth.clientSecret` always (`auth.clientId` is not a secret).
 * A whole-value `${VAR}` template survives via `maskScalar`'s pass-through.
 * Masking is per value, so a non-string sibling in `headers`/`env` cannot
 * disable masking for the whole map.
 */
export function maskMcpServerEntry(value: string, isSecretRow: boolean): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return maskScalar(value);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return maskScalar(value);
  }
  const entry = { ...(parsed as Record<string, unknown>) };

  if (isPlainObject(entry.headers)) {
    const headers: Record<string, unknown> = {};
    for (const [name, raw] of Object.entries(entry.headers)) {
      headers[name] =
        isSecretRow || MASK_ALWAYS_HEADER.test(name)
          ? maskMapValue(raw)
          : raw;
    }
    entry.headers = headers;
  }

  if (isSecretRow && isPlainObject(entry.env)) {
    const env: Record<string, unknown> = {};
    for (const [name, raw] of Object.entries(entry.env)) {
      env[name] = maskMapValue(raw);
    }
    entry.env = env;
  }

  if (isPlainObject(entry.auth)) {
    const auth = { ...(entry.auth as Record<string, unknown>) };
    if (typeof auth.clientSecret === 'string') {
      auth.clientSecret = maskScalar(auth.clientSecret);
    }
    entry.auth = auth;
  }

  return JSON.stringify(entry);
}
