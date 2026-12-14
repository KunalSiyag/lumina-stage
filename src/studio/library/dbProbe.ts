import { DB_NAME } from '../../shared/store';

/**
 * Checks whether the `lumina-studio` IndexedDB database already exists without creating it.
 * Keeping read-only boot/library probes lazy ensures visiting `#/samples` never creates a database
 * until the user actually saves a project.
 */
export async function studioDatabaseExists(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases !== 'function') return true;
  try {
    const databases = await indexedDB.databases();
    return databases.some((entry) => entry.name === DB_NAME);
  } catch {
    return true;
  }
}
