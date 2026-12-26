import { IRepository } from '../../domain/interfaces/IRepository';
import {
  SqliteCollectionName,
  SqliteStorageClient,
} from './SqliteStorageClient';

export class SqliteRepository<T> implements IRepository<T> {
  constructor(
    private readonly client: SqliteStorageClient,
    private readonly collection: SqliteCollectionName,
    private readonly hydrate: (raw: unknown) => T
  ) {}

  public getAll(): T[] {
    return this.client
      .getCollection(this.collection)
      .map((item) => this.hydrate(item));
  }

  public saveAll(items: ReadonlyArray<T>): void {
    this.client.saveCollection(this.collection, items);
  }
}
