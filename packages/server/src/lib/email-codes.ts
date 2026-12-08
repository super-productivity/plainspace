import { randomInt } from 'node:crypto';
import { checkRateLimit } from './rate-limit.js';

// Shared pieces of the emailed 6-digit code flows (login recovery, email
// verification, Space creation). The timing constants live in @plainspace/shared
// so the web countdowns/expiry checks can't drift from the server; re-exported
// here so existing importers of email-codes.js are unaffected.
export { CODE_EXPIRY_MS, CODE_REQUEST_WINDOW_MS } from '@plainspace/shared';

export function isValidEmail(str: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str) && str.length <= 255;
}

export function isValidCode(str: string): boolean {
  return /^\d{6}$/.test(str);
}

export function generateCode(): string {
  // randomInt's upper bound is exclusive, so use 1_000_000 to include 999999.
  return randomInt(100000, 1000000).toString();
}

// Per-email cap on guesses at a creation code. Both POST /api/auth/connect and
// POST /api/projects redeem the same `creation_verifications` row, and a hit is
// an account-wide credential (verified member → PAT, proof token, my-spaces),
// so a per-IP limit alone lets N proxied IPs = N× guesses at 6 digits. Counted
// per email (blind index) BEFORE the code check so wrong guesses count and a
// valid guess past the cap is still refused; both endpoints share one budget.
export function allowCreationCodeAttempt(lookup: Buffer): boolean {
  return checkRateLimit(`creation-code-email:${lookup.toString('hex')}`, 5, 10 * 60 * 1000);
}
