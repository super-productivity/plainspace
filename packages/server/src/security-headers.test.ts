import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const app = createApp();

describe('security headers', () => {
  it('sets a script-restricting CSP that still lets browser extensions frame a Space', async () => {
    const res = await app.request('/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'self' chrome-extension: moz-extension:");
    // X-Frame-Options can't express the extension allowance; HSTS is the proxy's.
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('strict-transport-security')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
