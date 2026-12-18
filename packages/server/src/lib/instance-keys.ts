import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';

// Self-hosted instances get their keys generated on first boot instead of
// asking the operator for them. A key set in the environment always wins;
// otherwise it is read from (or created in) a keys directory that must live on
// a persistent volume. Run by docker/entrypoint.sh before migrations.

/** Env name → file name in the keys directory. */
export const KEY_FILES = {
  PLAINSPACE_EMAIL_INDEX_KEY: 'email-index-key',
  VAPID_PUBLIC_KEY: 'vapid-public-key',
  VAPID_PRIVATE_KEY: 'vapid-private-key',
  // Last: a crash mid-write leaves it missing, so the next boot finishes the set.
  PLAINSPACE_EMAIL_ENC_KEY: 'email-enc-key',
} as const;

export type KeyName = keyof typeof KEY_FILES;

export type Env = Record<string, string | undefined>;

const KEY_NAMES = Object.keys(KEY_FILES) as KeyName[];

const readKeyFile = (dir: string, name: KeyName): string => {
  const file = path.join(dir, KEY_FILES[name]);
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
};

/** Keys set neither in the environment nor in the keys directory. */
export function findMissingKeys(env: Env, dir: string): KeyName[] {
  const missing = KEY_NAMES.filter((name) => !env[name] && !readKeyFile(dir, name));
  // A lone VAPID file is a half-written pair (crash between the two writes):
  // regenerate both rather than refuse forever. A half from the env stays an error.
  const pub = missing.includes('VAPID_PUBLIC_KEY');
  const priv = missing.includes('VAPID_PRIVATE_KEY');
  if (pub !== priv && !env.VAPID_PUBLIC_KEY && !env.VAPID_PRIVATE_KEY) {
    missing.push(pub ? 'VAPID_PRIVATE_KEY' : 'VAPID_PUBLIC_KEY');
  }
  return missing;
}

/** Fresh values for `missing`; the VAPID pair is only ever generated together. */
export function generateKeys(missing: KeyName[]): Partial<Record<KeyName, string>> {
  const has = (name: KeyName): boolean => missing.includes(name);
  if (has('VAPID_PUBLIC_KEY') !== has('VAPID_PRIVATE_KEY')) {
    throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY belong together: set both or neither.');
  }
  const keys: Partial<Record<KeyName, string>> = {};
  if (has('VAPID_PUBLIC_KEY')) {
    const vapid = webpush.generateVAPIDKeys();
    keys.VAPID_PUBLIC_KEY = vapid.publicKey;
    keys.VAPID_PRIVATE_KEY = vapid.privateKey;
  }
  // 32 random bytes each, as email-crypto.ts expects; distinct by construction.
  if (has('PLAINSPACE_EMAIL_INDEX_KEY')) {
    keys.PLAINSPACE_EMAIL_INDEX_KEY = randomBytes(32).toString('base64');
  }
  if (has('PLAINSPACE_EMAIL_ENC_KEY')) {
    keys.PLAINSPACE_EMAIL_ENC_KEY = randomBytes(32).toString('base64');
  }
  return keys;
}

/** Writes each key atomically (temp file + rename), owner-only (0600: a leftover temp file stays writable), in KEY_FILES order. */
export function writeKeys(dir: string, keys: Partial<Record<KeyName, string>>): void {
  for (const name of KEY_NAMES) {
    const value = keys[name];
    if (value === undefined) continue;
    const file = path.join(dir, KEY_FILES[name]);
    writeFileSync(`${file}.tmp`, value, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}

export interface EnsureKeysOptions {
  env: Env;
  dir: string;
  /** True when the database already holds tables, i.e. data encrypted with earlier keys. */
  databaseHasData: () => Promise<boolean>;
}

/**
 * Generates any missing key into `dir`. Refuses when the database already has
 * data: new email keys could not read the stored addresses, so a lost keys
 * volume must be restored, not replaced. Returns the names it generated.
 */
export async function ensureKeys({
  env,
  dir,
  databaseHasData,
}: EnsureKeysOptions): Promise<KeyName[]> {
  const missing = findMissingKeys(env, dir);
  if (missing.length === 0) return [];
  if (await databaseHasData()) {
    throw new Error(
      `Plainspace's keys (${missing.join(', ')}) are missing from the environment and ${dir}, ` +
        'but the database already has data. Restore the keys from your backup; ' +
        'new keys could not read the stored email addresses.',
    );
  }
  writeKeys(dir, generateKeys(missing));
  return missing;
}
