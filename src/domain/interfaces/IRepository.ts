export interface IRepository<T> {
  getAll(): T[];
  saveAll(items: ReadonlyArray<T>): void;
}
