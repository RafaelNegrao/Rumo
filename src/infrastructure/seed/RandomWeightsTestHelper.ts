import { DriverRouteAssignment } from '../../domain/models/DriverRouteAssignment';

/**
 * TEMPORARY TEST HELPER — safe to delete once weight testing is finished.
 */
export function generateRandomStoreWeightKg(minKg = 10, maxKg = 700): number {
  return Math.floor(Math.random() * (maxKg - minKg + 1)) + minKg;
}

export function assignRandomStoreWeights(
  rows: ReadonlyArray<DriverRouteAssignment>,
  minKg = 10,
  maxKg = 700
): DriverRouteAssignment[] {
  return rows.map((row) => {
    const entries = row.getFilledEntries();
    if (entries.length === 0) return row;

    const randomized = entries.map((entry) => ({
      storeId: entry.storeId,
      weightKg: generateRandomStoreWeightKg(minKg, maxKg),
    }));

    return row.withEntries(randomized, row.storeIds.length);
  });
}
