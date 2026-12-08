import { describe, expect, it } from 'vitest';
import { ipv6Prefix, rateLimitEmailKey } from './rate-limit.js';

describe('ipv6Prefix', () => {
  it('keys IPv6 addresses by their /64', () => {
    expect(ipv6Prefix('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(ipv6Prefix('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(ipv6Prefix('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipv6Prefix('::1')).toBe('0:0:0:0::/64');
  });

  it('leaves IPv4 and IPv4-mapped addresses per address', () => {
    expect(ipv6Prefix('203.0.113.7')).toBe('203.0.113.7');
    expect(ipv6Prefix('::ffff:203.0.113.7')).toBe('::ffff:203.0.113.7');
    expect(ipv6Prefix('unknown')).toBe('unknown');
  });
});

describe('rateLimitEmailKey', () => {
  it('folds plus-tags and Gmail dots into one inbox', () => {
    expect(rateLimitEmailKey(' A.n.N+x@Gmail.com ')).toBe('ann@gmail.com');
    expect(rateLimitEmailKey('a.nn@googlemail.com')).toBe('ann@googlemail.com');
    // Dots are significant elsewhere.
    expect(rateLimitEmailKey('a.nn+tag@example.com')).toBe('a.nn@example.com');
  });
});
