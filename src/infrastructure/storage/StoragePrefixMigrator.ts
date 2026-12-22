export class StoragePrefixMigrator {
  private readonly migrationFlagKey: string;

  constructor(
    private readonly legacyPrefix: string,
    private readonly currentPrefix: string,
    private readonly storage: Storage = window.localStorage
  ) {
    this.migrationFlagKey = `${this.currentPrefix}legacy-storage-migrated`;
  }

  public migrate(): void {
    try {
      if (this.storage.getItem(this.migrationFlagKey) === '1') {
        return;
      }

      const legacyKeys = this.collectLegacyKeys();
      for (const oldKey of legacyKeys) {
        const value = this.storage.getItem(oldKey);
        if (value === null) continue;

        const newKey = `${this.currentPrefix}${oldKey.slice(this.legacyPrefix.length)}`;
        this.storage.setItem(newKey, value);
        this.storage.removeItem(oldKey);
      }

      this.storage.setItem(this.migrationFlagKey, '1');
    } catch {
      // Ignore storage quota or access errors during migration
    }
  }

  private collectLegacyKeys(): string[] {
    const keys: string[] = [];
    for (let index = 0; index < this.storage.length; index += 1) {
      const key = this.storage.key(index);
      if (key?.startsWith(this.legacyPrefix)) {
        keys.push(key);
      }
    }
    return keys;
  }
}
