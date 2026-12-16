import dns from 'node:dns/promises';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'metadata', 'host.docker.internal']);

function allowLocalhost() {
  return ['1', 'true', 'yes', 'on'].includes((process.env.ALLOW_LOCALHOST || '').toLowerCase());
}

function isBlockedIp(ip: string): boolean {
  if (!net.isIP(ip)) return true;
  const parsed = ipaddr.parse(ip);
  // normalize IPv4-mapped IPv6
  const normalized = parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress()
    ? (parsed as ipaddr.IPv6).toIPv4Address()
    : parsed;

  const range = normalized.range();
  // allow only unicast public
  const allowed = new Set(['unicast']);
  if (!allowed.has(range)) {
    // In test/local-fixture mode allow loopback so the e2e test server works.
    if (allowLocalhost() && range === 'loopback') return false;
    return true;
  }

  // extra explicit blocks
  if (normalized.kind() === 'ipv4') {
    const parts = (normalized as ipaddr.IPv4).octets;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // link-local
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  }
  if (normalized.kind() === 'ipv6') {
    const h = (normalized as ipaddr.IPv6).toNormalizedString();
    if (h === '::') return true;
  }
  return false;
}

export async function assertSafePublicHttpUrl(input: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw Object.assign(new Error('Enter a valid URL including http:// or https://.'), { statusCode: 400 });
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Object.assign(new Error('Only HTTP and HTTPS URLs are supported.'), { statusCode: 400 });
  }
  if (url.username || url.password) {
    throw Object.assign(new Error('URLs with embedded credentials are not allowed.'), { statusCode: 400 });
  }

  const hostname = url.hostname.toLowerCase();
  const bareHost = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const isLocalHostName = hostname === 'localhost' || bareHost === '192.168.0.131' || bareHost === '::1' || bareHost === '0:0:0:0:0:0:0:1';
  if (!hostname || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw Object.assign(new Error('This host is not allowed.'), { statusCode: 400 });
  }
  if (BLOCKED_HOSTNAMES.has(hostname) && !(allowLocalhost() && isLocalHostName)) {
    throw Object.assign(new Error('This host is not allowed.'), { statusCode: 400 });
  }

  if (net.isIP(bareHost)) {
    if (isBlockedIp(bareHost)) {
      const isLoopbackHost = bareHost === '192.168.0.131' || bareHost === '::1' || bareHost === '0:0:0:0:0:0:0:1';
      if (!(allowLocalhost() && isLoopbackHost)) {
        throw Object.assign(new Error('IP addresses in private or local networks are not allowed.'), { statusCode: 400 });
      }
    }
    return url;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error('Could not resolve the website hostname.'), { statusCode: 400 });
  }
  if (!records.length) {
    throw Object.assign(new Error('Could not resolve the website hostname.'), { statusCode: 400 });
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw Object.assign(new Error('This URL resolves to a blocked network address.'), { statusCode: 400 });
    }
  }
  return url;
}

export function isAllowedNavigationUrl(raw: string): boolean {
  try {
    // allow about:blank during initial page creation
    if (raw === 'about:blank') return true;
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol);
  } catch {
    return false;
  }
}
