import { IKeyValueStore } from '../../domain/interfaces/IKeyValueStore';
import { SqliteStorageClient } from './SqliteStorageClient';

export class SqliteKeyValueStore implements IKeyValueStore {
  constructor(private readonly client: SqliteStorageClient) {}

  public get<T>(key: string): T | null {
    return this.client.getState<T>(key);
  }

  public set<T>(key: string, value: T): void {
    this.client.setState(key, value);
  }

  public delete(key: string): void {
    this.client.deleteState(key);
  }
}
