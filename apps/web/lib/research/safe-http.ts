import { lookup as resolveHost } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";

const MAX_REDIRECTS = 4;

export function isPublicInternetAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0));
  }
  if (family === 6) {
    const value = address.toLowerCase();
    // Only globally-routable unicast space is accepted. This intentionally
    // rejects mapped, transition, documentation, local and multicast ranges.
    return value.startsWith("2") && !value.startsWith("2001:db8:") &&
      !value.startsWith("2001:10:") && !value.startsWith("2002:") &&
      !value.startsWith("2001:") && !value.startsWith("2003:") &&
      !value.startsWith("2004:") && !value.startsWith("2005:") &&
      !value.startsWith("2006:") && !value.startsWith("2007:") &&
      !value.startsWith("2008:") && !value.startsWith("2009:") &&
      !value.startsWith("200a:") && !value.startsWith("200b:");
  }
  return false;
}

async function resolvePinnedAddress(hostname: string) {
  const bareHost = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const literalFamily = isIP(bareHost);
  const addresses = literalFamily
    ? [{ address: bareHost, family: literalFamily }]
    : await resolveHost(bareHost, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some((entry) => !isPublicInternetAddress(entry.address))) {
    throw new Error("unsafe_research_host");
  }
  return addresses[0]!;
}

function requestPinned(url: URL, address: { address: string; family: number }, maxBytes: number, timeoutMs: number) {
  return new Promise<{ status: number; contentType: string; location: string | null; body: Uint8Array }>((resolve, reject) => {
    const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
    const request = httpsRequest({
      protocol: "https:",
      hostname,
      port: 443,
      path: url.pathname + url.search,
      method: "GET",
      servername: isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      headers: {
        accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, application/xhtml+xml;q=0.9",
        "user-agent": "OX-Research/0.1 (+https://ox-ebon.vercel.app)",
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.byteLength;
        if (total > maxBytes) {
          request.destroy(new Error("research_response_too_large"));
          return;
        }
        chunks.push(bytes);
      });
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        contentType: response.headers["content-type"] ?? "",
        location: response.headers.location ?? null,
        body: new Uint8Array(Buffer.concat(chunks)),
      }));
      response.on("error", reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("research_request_timeout")));
    request.on("error", reject);
    request.end();
  });
}

/**
 * Fetches only public HTTPS endpoints. Every DNS answer is checked and the
 * socket is pinned to one of those checked addresses, preventing a second DNS
 * resolution from redirecting the connection to a private address.
 */
export async function fetchPublicHttps(
  input: string,
  options: { maxBytes: number; timeoutMs: number; acceptContentType: RegExp },
) {
  let current: URL;
  try { current = new URL(input); } catch { throw new Error("invalid_research_url"); }
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (current.protocol !== "https:" || (current.port && current.port !== "443") ||
      current.username || current.password || !current.hostname ||
      current.hostname === "localhost" || current.hostname.endsWith(".localhost") ||
      current.hostname.endsWith(".local") || current.hostname.endsWith(".internal")) {
      throw new Error("unsafe_research_url");
    }
    const address = await resolvePinnedAddress(current.hostname);
    const response = await requestPinned(current, address, options.maxBytes, options.timeoutMs);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.location || redirects === MAX_REDIRECTS) throw new Error("research_redirect_limit");
      current = new URL(response.location, current);
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new Error("research_http_error");
    if (!options.acceptContentType.test(response.contentType)) throw new Error("research_content_type");
    return {
      body: new TextDecoder().decode(response.body),
      fetchedUrl: current.toString(),
      contentType: response.contentType,
    };
  }
  throw new Error("research_redirect_limit");
}
