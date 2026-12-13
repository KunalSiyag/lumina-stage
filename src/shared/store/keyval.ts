import { getStudioDb } from './db';
import { StoreError, toStoreError } from './errors';
import type { KeyvalSchema } from './types';

export const ACTIVE_PROJECT_KEY = 'activeProjectId' satisfies keyof KeyvalSchema;

// The BYOK key lives only in localStorage; a name that suggests a credential never reaches IndexedDB.
const CREDENTIAL_NAME = /gemini|api[-_ ]?key|secret|token|password/i;

function assertSettingName(key: string): void {
  if (CREDENTIAL_NAME.test(key)) throw new StoreError('invalid', `"${key}" looks like a credential and is never stored in IndexedDB.`);
}

export async function getKeyval<K extends keyof KeyvalSchema>(key: K): Promise<KeyvalSchema[K] | undefined> {
  const db = await getStudioDb();
  return (await db.get('keyval', key).catch((error: unknown) => {
    throw toStoreError(error);
  })) as KeyvalSchema[K] | undefined;
}

export async function setKeyval<K extends keyof KeyvalSchema>(key: K, value: KeyvalSchema[K]): Promise<void> {
  assertSettingName(key);
  const db = await getStudioDb();
  await db.put('keyval', value, key).catch((error: unknown) => {
    throw toStoreError(error);
  });
}

export async function deleteKeyval(key: keyof KeyvalSchema): Promise<void> {
  const db = await getStudioDb();
  await db.delete('keyval', key).catch((error: unknown) => {
    throw toStoreError(error);
  });
}
