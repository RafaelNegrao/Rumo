import { DriverRouteAssignment } from '../../domain/models/DriverRouteAssignment';
import { Store } from '../../domain/models/Store';

export interface SimulatedDailyOrder {
  storeId: string;
  weightKg: number;
}

/**
 * TEMPORARY TEST HELPER — safe to delete once weight and daily-order simulation testing is finished.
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

/**
 * Picks a realistic share of stores (between 45% and 100%) that have orders on a given day,
 * then assigns a random weight in kg to each selected store.
 */
export function simulateDailyOrders(
  stores: ReadonlyArray<Store>,
  minKg = 10,
  maxKg = 700
): SimulatedDailyOrder[] {
  if (stores.length === 0) return [];

  const participationRatio = pickDailyParticipationRatio();
  const targetCount = Math.max(
    1,
    Math.min(stores.length, Math.round(stores.length * participationRatio))
  );

  const shuffled = [...stores];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled.slice(0, targetCount).map((store) => ({
    storeId: store.id,
    weightKg: generateRandomStoreWeightKg(minKg, maxKg),
  }));
}

function pickDailyParticipationRatio(): number {
  const presets = [0.5, 0.65, 0.8, 0.9, 1.0];
  const base = presets[Math.floor(Math.random() * presets.length)];
  const jitter = (Math.random() - 0.5) * 0.12;
  return Math.max(0.45, Math.min(1, base + jitter));
}
