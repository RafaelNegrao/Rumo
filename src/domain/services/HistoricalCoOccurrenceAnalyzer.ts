import { DailyItinerary } from '../models/DailyItinerary';

export interface HistoricalCoOccurrenceMatrix {
  getPairCount(storeIdA: string, storeIdB: string): number;
  getPairAffinity(storeIdA: string, storeIdB: string): number;
  getTopPartners(
    storeId: string,
    allowedStoreIds: ReadonlySet<string>,
    limit?: number
  ): Array<{ storeId: string; count: number; affinity: number }>;
  toAffinityMap(allowedStoreIds: ReadonlySet<string>): Map<string, number>;
}

export class HistoricalCoOccurrenceAnalyzer {
  public analyze(
    itineraries: ReadonlyArray<DailyItinerary>
  ): HistoricalCoOccurrenceMatrix {
    const storeFreq = new Map<string, number>();
    const pairCounts = new Map<string, number>();
    const partnersByStore = new Map<string, Set<string>>();

    for (const itinerary of itineraries) {
      for (const route of itinerary.routes) {
        const uniqueIds = Array.from(
          new Set(route.storeIds.filter((id): id is string => Boolean(id)))
        );
        if (uniqueIds.length === 0) continue;

        for (const id of uniqueIds) {
          storeFreq.set(id, (storeFreq.get(id) ?? 0) + 1);
        }

        for (let i = 0; i < uniqueIds.length; i += 1) {
          for (let j = i + 1; j < uniqueIds.length; j += 1) {
            const a = uniqueIds[i];
            const b = uniqueIds[j];
            const key = this.pairKey(a, b);
            pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);

            if (!partnersByStore.has(a)) partnersByStore.set(a, new Set());
            if (!partnersByStore.has(b)) partnersByStore.set(b, new Set());
            partnersByStore.get(a)!.add(b);
            partnersByStore.get(b)!.add(a);
          }
        }
      }
    }

    const getPairCount = (storeIdA: string, storeIdB: string): number => {
      if (storeIdA === storeIdB) return 0;
      return pairCounts.get(this.pairKey(storeIdA, storeIdB)) ?? 0;
    };

    const getPairAffinity = (storeIdA: string, storeIdB: string): number => {
      const count = getPairCount(storeIdA, storeIdB);
      if (count < 1) return 0;
      const minFreq = Math.min(
        storeFreq.get(storeIdA) ?? count,
        storeFreq.get(storeIdB) ?? count
      );
      if (minFreq <= 0) return 0;
      const ratio = count / minFreq;
      // Scales smoothly from 1 saved occurrence up to frequent recurring pairs
      const frequencyBoost = count === 1 ? 0.85 : Math.min(2.6, Math.log2(1 + count));
      return Number((ratio * frequencyBoost).toFixed(3));
    };

    const getTopPartners = (
      storeId: string,
      allowedStoreIds: ReadonlySet<string>,
      limit = 4
    ): Array<{ storeId: string; count: number; affinity: number }> => {
      const partners = partnersByStore.get(storeId);
      if (!partners) return [];

      const ranked: Array<{ storeId: string; count: number; affinity: number }> =
        [];
      partners.forEach((otherId) => {
        if (!allowedStoreIds.has(otherId)) return;
        const count = getPairCount(storeId, otherId);
        const affinity = getPairAffinity(storeId, otherId);
        if (count >= 1 && affinity > 0) {
          ranked.push({ storeId: otherId, count, affinity });
        }
      });

      ranked.sort((a, b) => b.affinity - a.affinity || b.count - a.count);
      return ranked.slice(0, limit);
    };

    const toAffinityMap = (
      allowedStoreIds: ReadonlySet<string>
    ): Map<string, number> => {
      const map = new Map<string, number>();
      pairCounts.forEach((_, key) => {
        const [a, b] = key.split('||');
        if (!allowedStoreIds.has(a) || !allowedStoreIds.has(b)) return;
        const affinity = getPairAffinity(a, b);
        if (affinity > 0) map.set(key, affinity);
      });
      return map;
    };

    return {
      getPairCount,
      getPairAffinity,
      getTopPartners,
      toAffinityMap,
    };
  }

  private pairKey(a: string, b: string): string {
    return a < b ? `${a}||${b}` : `${b}||${a}`;
  }
}
