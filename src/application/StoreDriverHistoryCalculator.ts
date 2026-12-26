import { DailyItinerary } from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';

export interface StoreDriverHistoryEntry {
  driverName: string;
  count: number;
}

const IGNORED_DRIVER_NAMES = new Set([
  '',
  'Sem motorista',
  'Motorista não definido',
]);

export class StoreDriverHistoryCalculator {
  public computeForStore(params: {
    storeId: string;
    itineraries: ReadonlyArray<DailyItinerary>;
    drivers?: ReadonlyArray<Driver>;
  }): StoreDriverHistoryEntry[] {
    const { storeId, itineraries, drivers = [] } = params;
    const counts = new Map<string, number>();

    for (const itinerary of itineraries) {
      for (const route of itinerary.routes) {
        if (!route.storeIds.includes(storeId)) continue;
        const resolvedName = this.resolveDriverName(
          route.driverId,
          route.driverName,
          drivers
        );
        if (!resolvedName) continue;
        counts.set(resolvedName, (counts.get(resolvedName) ?? 0) + 1);
      }
    }

    return Array.from(counts.entries())
      .map(([driverName, count]) => ({ driverName, count }))
      .sort(
        (a, b) =>
          b.count - a.count || a.driverName.localeCompare(b.driverName, 'pt-BR')
      );
  }

  private resolveDriverName(
    driverId: string | null,
    savedDriverName: string,
    drivers: ReadonlyArray<Driver>
  ): string | null {
    const cleanSaved = savedDriverName.trim();
    if (cleanSaved && !IGNORED_DRIVER_NAMES.has(cleanSaved)) {
      return cleanSaved;
    }
    if (driverId) {
      const matched = drivers.find((d) => d.id === driverId);
      if (matched?.name.trim()) return matched.name.trim();
    }
    return null;
  }
}
