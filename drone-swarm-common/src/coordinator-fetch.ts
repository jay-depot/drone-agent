import http from 'http';
import https from 'https';

/**
 * Create a fetch-compatible function that pins the peer TLS certificate.
 *
 * The peer (coordinator or beacon) uses a self-signed TLS certificate. A
 * self-signed certificate is its own root, so passing the peer's PEM as the
 * `ca` option makes Node validate the peer against that exact pinned
 * certificate — no other certificate chains to it, so an attacker certificate
 * is rejected. The `ca` value IS the pin, so the hostname check is unnecessary
 * and is replaced with a no-op `checkServerIdentity`.
 */
export interface PinnedFetchOptions {
  baseUrl: string;
  expectedCertPem?: string;
  tlsIdentity?: { certPem: string; keyPem: string };
  timeoutMs?: number;
  /**
   * Invoked when a response carries status 401 — the presented session key no
   * longer resolves (displaced or expired). The holder reissues from here
   * (ADR 333 D9). Best-effort: a throwing callback never fails the request.
   */
  onUnauthorized?: () => void;
}

export function createPinnedFetch(options: PinnedFetchOptions): typeof fetch {
  const { baseUrl, expectedCertPem, tlsIdentity, timeoutMs, onUnauthorized } =
    options;
  const urlObj = new URL(baseUrl);
  const isHttps = urlObj.protocol === 'https:';

  return async function pinnedFetch(
    url: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const fullUrl = urlStr.startsWith('http') ? urlStr : `${baseUrl}${urlStr}`;
    const parsedUrl = new URL(fullUrl);

    const method = init?.method ?? 'GET';
    const headers = (init?.headers as Record<string, string>) ?? {};
    const body = init?.body as string | undefined;

    return new Promise((resolve, reject) => {
      const options: http.RequestOptions = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method,
        headers,
      };

      if (isHttps) {
        if (!expectedCertPem) {
          reject(
            new Error(
              'HTTPS peer requires a pinned certificate (expectedCertPem)'
            )
          );
          return;
        }
        const o = options as https.RequestOptions;
        o.ca = expectedCertPem;
        // The `ca` value pins the exact peer certificate, so the hostname check
        // is not needed. The self-signed leaf is its own root; no other
        // certificate chains to it.
        o.checkServerIdentity = () => undefined;
        // The session-key holder starts empty and is filled after issuance, so
        // present a client cert only once one exists (ADR 333).
        if (tlsIdentity?.certPem && tlsIdentity?.keyPem) {
          o.cert = tlsIdentity.certPem;
          o.key = tlsIdentity.keyPem;
        }
      }

      const req = (isHttps ? https : http).request(options, res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const bodyBuffer = Buffer.concat(chunks);
          if (res.statusCode === 401 && onUnauthorized) {
            try {
              onUnauthorized();
            } catch {
              // A reissue trigger must never fail the request.
            }
          }
          resolve(
            new Response(bodyBuffer, {
              status: res.statusCode ?? 500,
              statusText: res.statusMessage ?? '',
              headers: res.headers as Record<string, string>,
            })
          );
        });
      });

      if (timeoutMs && timeoutMs > 0) {
        req.setTimeout(timeoutMs, () => {
          req.destroy(
            new Error(`coordinator did not respond within ${timeoutMs} ms`)
          );
        });
      }

      req.on('error', err => {
        reject(err);
      });

      if (body) {
        req.write(body);
      }

      req.end();
    });
  };
}

/**
 * Create a fetch-compatible function that connects to a coordinator. Thin
 * wrapper over {@link createPinnedFetch}, kept for existing call sites.
 */
export function createCoordinatorFetch(
  baseUrl: string,
  expectedCoordinatorCertPem?: string,
  tlsIdentity?: { certPem: string; keyPem: string },
  timeoutMs?: number,
  onUnauthorized?: () => void
): typeof fetch {
  return createPinnedFetch({
    baseUrl,
    expectedCertPem: expectedCoordinatorCertPem,
    tlsIdentity,
    timeoutMs,
    onUnauthorized,
  });
}
