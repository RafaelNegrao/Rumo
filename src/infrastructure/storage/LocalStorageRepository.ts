import { IRepository } from '../../domain/interfaces/IRepository';

export class LocalStorageRepository<T> implements IRepository<T> {
  constructor(
    private readonly storageKey: string,
    private readonly hydrate: (raw: unknown) => T
  ) {}

  public getAll(): T[] {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown[];
      return Array.isArray(parsed) ? parsed.map((item) => this.hydrate(item)) : [];
    } catch {
      return [];
    }
  }

  public saveAll(items: ReadonlyArray<T>): void {
    localStorage.setItem(this.storageKey, JSON.stringify(items));
  }
}
