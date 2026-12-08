// Tiny in-memory IP rate limiter. Single-instance only; if we ever scale
// horizontally this must move to Redis or the DB.
import type { Context } from 'hono';
import { isIPv6 } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export function checkRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count++;
  return true;
}

// Refund one consumed slot — for when the side effect the limit guards (e.g.
// an email send) failed, so the user's retry shouldn't be 429'd.
export function releaseRateLimit(key: string): void {
  const bucket = buckets.get(key);
  if (bucket && bucket.count > 0) bucket.count--;
}

const sweepInterval = setInterval(
  () => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt < now) buckets.delete(key);
    }
  },
  5 * 60 * 1000,
);
sweepInterval.unref();

// X-Forwarded-For is honored only when we sit behind a trusted reverse proxy,
// otherwise clients can spoof it freely and bypass every IP-keyed limit.
const trustProxy = process.env.TRUST_PROXY === '1';

// The client's rate-limit identity (only ever used as a bucket key).
export function getClientIp(c: Context): string {
  return ipv6Prefix(rawClientIp(c));
}

// An IPv6 host usually controls a whole /64 (often more), so per-address
// buckets would let one VPS rotate source addresses past every per-IP limit.
// Key IPv6 by its /64; IPv4 (incl. IPv4-mapped) stays per address.
export function ipv6Prefix(ip: string): string {
  if (!isIPv6(ip) || ip.startsWith('::ffff:')) return ip;
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t];
  return `${groups.slice(0, 4).join(':')}::/64`;
}

function rawClientIp(c: Context): string {
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      // Read the *last* hop. The recommended nginx config (docs/self-hosting.md
      // §5) overwrites XFF with $remote_addr, so there is only one value here;
      // if that config ever drifts back to appending, the trusted proxy
      // still puts the real client address at the end. Reading the leftmost
      // would hand control of the rate-limit key to whatever the client put
      // in the header. Assumes exactly one trusted reverse-proxy hop in
      // front; add more hops only if you can verify each one.
      const hops = xff
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean);
      if (hops.length > 0) return hops[hops.length - 1];
    }
    const real = c.req.header('x-real-ip');
    if (real) return real;
  }
  return getConnInfo(c).remote.address ?? 'unknown';
}

// Canonicalise an email for rate-limit aggregation: lowercase, then strip
// `+suffix` from the local part. Gmail/Outlook/Proton/Fastmail all deliver
// `addr+tag@…` to the `addr@…` inbox, so without this an attacker generates
// N plus-tag variants and bypasses the per-email limit while every message
// still lands in the target's single mailbox.
//
// Rate-limit-only canonicalisation. DB lookups continue to use the
// un-stripped email (and its blind index) because the application
// legitimately treats `a+x@example.com` and `a+y@example.com` as distinct
// member identities.
export function rateLimitEmailKey(email: string): string {
  const normalized = email.trim().toLowerCase();
  const at = normalized.indexOf('@');
  if (at < 0) return normalized;
  const domain = normalized.slice(at);
  let local = normalized.slice(0, at).split('+')[0];
  // Gmail ignores dots in the local part, so `j.ohn@` and `jo.hn@` are the same inbox.
  if (domain === '@gmail.com' || domain === '@googlemail.com') local = local.replaceAll('.', '');
  return `${local}${domain}`;
}
