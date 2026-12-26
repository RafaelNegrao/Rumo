import { invoke } from '@tauri-apps/api/core';

export type SqliteCollectionName =
  | 'stores'
  | 'drivers'
  | 'matrix'
  | 'itineraries'
  | 'settings';

interface DatabaseSnapshot {
  dbPath: string;
  stores: unknown[];
  drivers: unknown[];
  matrix: unknown[];
  itineraries: unknown[];
  settings: unknown[];
  state: Record<string, unknown>;
}

const LEGACY_COLLECTION_STORAGE_KEYS: Record<SqliteCollectionName, string> = {
  stores: 'rumo:stores',
  drivers: 'rumo:drivers',
  matrix: 'rumo:matrix',
  itineraries: 'rumo:itineraries',
  settings: 'rumo:settings',
};

const LEGACY_STATE_STORAGE_KEYS: Record<string, string> = {
  'matrix-endpoints': 'rumo:matrix-endpoints',
  'optimize-redistribute': 'rumo:optimize-redistribute',
  'optimization-priority': 'rumo:optimization-priority',
  'row-metrics': 'rumo:row-metrics',
  'row-trials': 'rumo:row-trials',
  'daily-orders': 'rumo:daily-orders',
  'seeded-sp-markets-v1': 'rumo:seeded-sp-markets-v1',
};

export class SqliteStorageClient {
  private readonly collections = new Map<SqliteCollectionName, unknown[]>();
  private readonly state = new Map<string, unknown>();
  private readonly writeQueues = new Map<string, Promise<void>>();
  private tauriAvailable = false;
  private databasePath = '';

  public async initialize(): Promise<void> {
    this.tauriAvailable = this.detectTauriRuntime();

    if (!this.tauriAvailable) {
      this.loadFromBrowserStorageFallback();
      return;
    }

    const snapshot = await invoke<DatabaseSnapshot>('db_load_snapshot');
    this.databasePath = snapshot.dbPath;

    this.collections.set('stores', snapshot.stores ?? []);
    this.collections.set('drivers', snapshot.drivers ?? []);
    this.collections.set('matrix', snapshot.matrix ?? []);
    this.collections.set('itineraries', snapshot.itineraries ?? []);
    this.collections.set('settings', snapshot.settings ?? []);

    this.state.clear();
    Object.entries(snapshot.state ?? {}).forEach(([key, value]) => {
      this.state.set(key, value);
    });

    if (this.isDatabaseEmpty()) {
      await this.migrateBrowserDataToSqlite();
    }
  }

  public getDatabasePath(): string {
    return this.databasePath;
  }

  public isUsingSqlite(): boolean {
    return this.tauriAvailable;
  }

  public getCollection(name: SqliteCollectionName): unknown[] {
    return [...(this.collections.get(name) ?? [])];
  }

  public saveCollection(
    name: SqliteCollectionName,
    items: ReadonlyArray<unknown>
  ): void {
    const serialized = JSON.parse(JSON.stringify(items)) as unknown[];
    this.collections.set(name, serialized);

    if (!this.tauriAvailable) {
      const storageKey = LEGACY_COLLECTION_STORAGE_KEYS[name];
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(serialized));
      } catch {
        // Ignore browser storage quota errors in fallback mode
      }
      return;
    }

    this.enqueueWrite(`collection:${name}`, async () => {
      await invoke('db_save_collection', {
        collection: name,
        items: serialized,
      });
    });
  }

  public getState<T>(key: string): T | null {
    if (!this.state.has(key)) return null;
    return this.state.get(key) as T;
  }

  public setState<T>(key: string, value: T): void {
    const cloned = JSON.parse(JSON.stringify(value)) as T;
    this.state.set(key, cloned);

    if (!this.tauriAvailable) {
      const storageKey = LEGACY_STATE_STORAGE_KEYS[key] ?? `rumo:${key}`;
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(cloned));
      } catch {
        // Ignore browser storage errors in fallback mode
      }
      return;
    }

    this.enqueueWrite(`state:${key}`, async () => {
      await invoke('db_set_state', { key, value: cloned });
    });
  }

  public deleteState(key: string): void {
    this.state.delete(key);

    if (!this.tauriAvailable) {
      const storageKey = LEGACY_STATE_STORAGE_KEYS[key] ?? `rumo:${key}`;
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // Ignore browser storage errors
      }
      return;
    }

    this.enqueueWrite(`state:${key}`, async () => {
      await invoke('db_delete_state', { key });
    });
  }

  private detectTauriRuntime(): boolean {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  }

  private isDatabaseEmpty(): boolean {
    const hasCollections = Array.from(this.collections.values()).some(
      (items) => items.length > 0
    );
    return !hasCollections && this.state.size === 0;
  }

  private async migrateBrowserDataToSqlite(): Promise<void> {
    const pendingSaves: Array<Promise<void>> = [];

    (Object.keys(LEGACY_COLLECTION_STORAGE_KEYS) as SqliteCollectionName[]).forEach(
      (name) => {
        const storageKey = LEGACY_COLLECTION_STORAGE_KEYS[name];
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return;

        try {
          const parsed = JSON.parse(raw) as unknown;
          if (!Array.isArray(parsed)) return;

          this.collections.set(name, parsed);
          pendingSaves.push(
            invoke<void>('db_save_collection', {
              collection: name,
              items: parsed,
            }).then(() => {
              window.localStorage.removeItem(storageKey);
            })
          );
        } catch {
          // Ignore malformed legacy entries
        }
      }
    );

    Object.entries(LEGACY_STATE_STORAGE_KEYS).forEach(([stateKey, storageKey]) => {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return;

      let parsedValue: unknown;
      try {
        parsedValue = JSON.parse(raw);
      } catch {
        parsedValue = raw;
      }

      this.state.set(stateKey, parsedValue);
      pendingSaves.push(
        invoke<void>('db_set_state', {
          key: stateKey,
          value: parsedValue,
        }).then(() => {
          window.localStorage.removeItem(storageKey);
        })
      );
    });

    if (pendingSaves.length > 0) {
      await Promise.all(pendingSaves);
    }
  }

  private loadFromBrowserStorageFallback(): void {
    (Object.keys(LEGACY_COLLECTION_STORAGE_KEYS) as SqliteCollectionName[]).forEach(
      (name) => {
        const storageKey = LEGACY_COLLECTION_STORAGE_KEYS[name];
        try {
          const raw = window.localStorage.getItem(storageKey);
          const parsed = raw ? (JSON.parse(raw) as unknown) : [];
          this.collections.set(name, Array.isArray(parsed) ? parsed : []);
        } catch {
          this.collections.set(name, []);
        }
      }
    );

    Object.entries(LEGACY_STATE_STORAGE_KEYS).forEach(([stateKey, storageKey]) => {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return;
      try {
        this.state.set(stateKey, JSON.parse(raw));
      } catch {
        this.state.set(stateKey, raw);
      }
    });
  }

  private enqueueWrite(queueKey: string, operation: () => Promise<void>): void {
    const previous = this.writeQueues.get(queueKey) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(operation)
      .catch((error) => {
        console.error(`[SQLite] Failed write for ${queueKey}:`, error);
      });
    this.writeQueues.set(queueKey, next);
  }
}
