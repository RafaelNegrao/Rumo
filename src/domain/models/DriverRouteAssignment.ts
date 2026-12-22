export interface DriverRouteAssignmentProps {
  id: string;
  driverId: string | null;
  storeIds: Array<string | null>;
  storeWeights?: Array<number | null>;
}

export interface StoreEntryWithWeight {
  storeId: string;
  weightKg: number | null;
}

export class DriverRouteAssignment {
  public readonly id: string;
  public readonly driverId: string | null;
  public readonly storeIds: ReadonlyArray<string | null>;
  public readonly storeWeights: ReadonlyArray<number | null>;

  constructor(props: DriverRouteAssignmentProps) {
    this.id = props.id;
    this.driverId = props.driverId;
    this.storeIds = [...props.storeIds];
    this.storeWeights = this.storeIds.map(
      (_, idx) => props.storeWeights?.[idx] ?? null
    );
  }

  public static createEmpty(
    columnCount: number,
    driverId: string | null = null
  ): DriverRouteAssignment {
    return new DriverRouteAssignment({
      id: crypto.randomUUID(),
      driverId,
      storeIds: Array.from({ length: columnCount }, () => null),
      storeWeights: Array.from({ length: columnCount }, () => null),
    });
  }

  public withDriver(driverId: string | null): DriverRouteAssignment {
    return new DriverRouteAssignment({
      id: this.id,
      driverId,
      storeIds: [...this.storeIds],
      storeWeights: [...this.storeWeights],
    });
  }

  public withStoreAt(
    columnIndex: number,
    storeId: string | null
  ): DriverRouteAssignment {
    const nextIds = [...this.storeIds];
    const nextWeights = [...this.storeWeights];
    while (nextIds.length <= columnIndex) {
      nextIds.push(null);
      nextWeights.push(null);
    }
    nextIds[columnIndex] = storeId;
    if (!storeId) nextWeights[columnIndex] = null;

    return new DriverRouteAssignment({
      id: this.id,
      driverId: this.driverId,
      storeIds: nextIds,
      storeWeights: nextWeights,
    });
  }

  public withWeightAtFilledIndex(
    filledIndex: number,
    weightKg: number | null
  ): DriverRouteAssignment {
    const entries = this.getFilledEntries();
    if (filledIndex < 0 || filledIndex >= entries.length) return this;
    entries[filledIndex] = { ...entries[filledIndex], weightKg };
    return this.withEntries(entries, this.storeIds.length);
  }

  public withEntries(
    entries: ReadonlyArray<StoreEntryWithWeight>,
    minColumns: number
  ): DriverRouteAssignment {
    const totalCols = Math.max(minColumns, entries.length);
    const storeIds: Array<string | null> = Array.from(
      { length: totalCols },
      (_, i) => entries[i]?.storeId ?? null
    );
    const storeWeights: Array<number | null> = Array.from(
      { length: totalCols },
      (_, i) => entries[i]?.weightKg ?? null
    );
    return new DriverRouteAssignment({
      id: this.id,
      driverId: this.driverId,
      storeIds,
      storeWeights,
    });
  }

  public withOrderedStores(
    orderedStoreIds: ReadonlyArray<string>,
    minColumns: number
  ): DriverRouteAssignment {
    const remainingByStore = new Map<string, Array<number | null>>();
    this.getFilledEntries().forEach((entry) => {
      const list = remainingByStore.get(entry.storeId) ?? [];
      list.push(entry.weightKg);
      remainingByStore.set(entry.storeId, list);
    });

    const entries: StoreEntryWithWeight[] = orderedStoreIds.map((storeId) => {
      const queue = remainingByStore.get(storeId);
      const weightKg = queue && queue.length > 0 ? (queue.shift() ?? null) : null;
      return { storeId, weightKg };
    });

    return this.withEntries(entries, minColumns);
  }

  public getFilledStoreIds(): string[] {
    return this.storeIds.filter((id): id is string => Boolean(id));
  }

  public getFilledEntries(): StoreEntryWithWeight[] {
    const result: StoreEntryWithWeight[] = [];
    this.storeIds.forEach((storeId, idx) => {
      if (storeId) {
        result.push({ storeId, weightKg: this.storeWeights[idx] ?? null });
      }
    });
    return result;
  }

  public getTotalWeightKg(): number {
    return this.getFilledEntries().reduce(
      (sum, entry) => sum + (entry.weightKg ?? 0),
      0
    );
  }
}
