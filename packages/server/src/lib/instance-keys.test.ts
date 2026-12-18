import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureKeys, findMissingKeys, generateKeys } from './instance-keys.js';

const ALL_FILES = ['email-enc-key', 'email-index-key', 'vapid-private-key', 'vapid-public-key'];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'plainspace-keys-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const emptyDb = async (): Promise<boolean> => false;
const filledDb = async (): Promise<boolean> => true;
const read = (name: string): string => readFileSync(path.join(dir, name), 'utf8');

describe('ensureKeys', () => {
  it('generates all four keys on first boot', async () => {
    const generated = await ensureKeys({ env: {}, dir, databaseHasData: emptyDb });

    expect(generated).toHaveLength(4);
    expect(readdirSync(dir).sort()).toEqual(ALL_FILES);
    expect(Buffer.from(read('email-enc-key'), 'base64')).toHaveLength(32);
    expect(Buffer.from(read('email-index-key'), 'base64')).toHaveLength(32);
    expect(read('email-enc-key')).not.toBe(read('email-index-key'));
    // Uncompressed P-256 public key (65 bytes) and private scalar (32 bytes), base64url.
    expect(Buffer.from(read('vapid-public-key'), 'base64url')).toHaveLength(65);
    expect(Buffer.from(read('vapid-private-key'), 'base64url')).toHaveLength(32);
    expect(statSync(path.join(dir, 'email-enc-key')).mode & 0o777).toBe(0o600);
  });

  it('keeps existing keys on later boots without asking the database', async () => {
    await ensureKeys({ env: {}, dir, databaseHasData: emptyDb });
    const before = read('email-enc-key');

    const generated = await ensureKeys({
      env: {},
      dir,
      databaseHasData: () => Promise.reject(new Error('must not be called')),
    });

    expect(generated).toEqual([]);
    expect(read('email-enc-key')).toBe(before);
  });

  it('writes nothing when every key comes from the environment', async () => {
    const env = {
      PLAINSPACE_EMAIL_ENC_KEY: 'a',
      PLAINSPACE_EMAIL_INDEX_KEY: 'b',
      VAPID_PUBLIC_KEY: 'c',
      VAPID_PRIVATE_KEY: 'd',
    };

    expect(await ensureKeys({ env, dir, databaseHasData: filledDb })).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses when keys are missing but the database has data (lost keys volume)', async () => {
    await expect(ensureKeys({ env: {}, dir, databaseHasData: filledDb })).rejects.toThrow(
      /Restore the keys from your backup/,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it('completes a half-written set on an empty database, keeping what exists', async () => {
    writeFileSync(path.join(dir, 'email-index-key'), 'kept');

    const generated = await ensureKeys({ env: {}, dir, databaseHasData: emptyDb });

    expect(generated).not.toContain('PLAINSPACE_EMAIL_INDEX_KEY');
    expect(read('email-index-key')).toBe('kept');
    expect(readdirSync(dir).sort()).toEqual(ALL_FILES);
  });
});

describe('findMissingKeys', () => {
  it('treats an empty file as missing', () => {
    writeFileSync(path.join(dir, 'email-enc-key'), '\n');
    expect(findMissingKeys({}, dir)).toContain('PLAINSPACE_EMAIL_ENC_KEY');
  });
});

describe('findMissingKeys VAPID pair', () => {
  it('regenerates both halves when only one VAPID file exists', () => {
    writeFileSync(path.join(dir, 'vapid-public-key'), 'orphan');
    expect(findMissingKeys({}, dir)).toEqual(
      expect.arrayContaining(['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY']),
    );
  });

  it('leaves a half set in the environment to fail loudly', () => {
    expect(() => generateKeys(findMissingKeys({ VAPID_PUBLIC_KEY: 'x' }, dir))).toThrow(
      /set both or neither/,
    );
  });
});

describe('generateKeys', () => {
  it('refuses to generate half a VAPID pair', () => {
    expect(() => generateKeys(['VAPID_PRIVATE_KEY'])).toThrow(/set both or neither/);
  });
});
