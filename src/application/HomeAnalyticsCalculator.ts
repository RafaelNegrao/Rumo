import { AppSettings } from '../domain/models/AppSettings';
import { DailyItinerary } from '../domain/models/DailyItinerary';
import { Driver } from '../domain/models/Driver';
import { Store } from '../domain/models/Store';

export interface DailySeriesPoint {
  itineraryId: string;
  date: string;
  shortDate: string;
  totalDistanceKm: number;
  totalDieselCost: number;
  totalWeightKg: number;
  routeCount: number;
  deliveryCount: number;
}

export interface RankedMetricItem {
  id: string;
  label: string;
  subtitle: string;
  primaryValue: string;
  secondaryValue: string;
  ratio: number;
}

export interface RegionDistributionItem {
  region: string;
  count: number;
  percent: number;
  colorClass: string;
}

export interface OptimizationComparison {
  baselineDieselCost: number;
  optimizedDieselCost: number;
  savingDieselCost: number;
  savingPercent: number;
  baselineDistanceKm: number;
  optimizedDistanceKm: number;
  savingDistanceKm: number;
  avgSavingPerItinerary: number;
  avgSavingPerRoute: number;
  comparedRoutesCount: number;
  totalRoutesCount: number;
}

export interface HomeAnalyticsSnapshot {
  totalItineraries: number;
  totalRoutes: number;
  totalDeliveries: number;
  totalDistanceKm: number;
  totalDieselCost: number;
  totalWeightKg: number;
  avgDistancePerRouteKm: number;
  avgCostPerKm: number;
  avgStoresPerRoute: number;
  registeredStoresCount: number;
  geocodedStoresCount: number;
  registeredDriversCount: number;
  totalFleetCapacityKg: number;
  comparison: OptimizationComparison;
  dailySeries: DailySeriesPoint[];
  recentItineraries: DailySeriesPoint[];
  topDrivers: RankedMetricItem[];
  topStores: RankedMetricItem[];
  regionDistribution: RegionDistributionItem[];
  dieselPricePerLiter: number;
  truckKmPerLiter: number;
}

const COASTAL_CITIES = [
  'santos',
  'são vicente',
  'sao vicente',
  'praia grande',
  'guarujá',
  'guaruja',
  'cubatão',
  'cubatao',
  'bertioga',
  'mongaguá',
  'mongagua',
  'itanhaém',
  'itanhaem',
  'peruíbe',
  'peruibe',
  'são sebastião',
  'sao sebastiao',
  'caraguatatuba',
  'ubatuba',
  'ilhabela',
];

const METRO_SP_CITIES = [
  'são paulo',
  'sao paulo',
  'guarulhos',
  'osasco',
  'santo andré',
  'santo andre',
  'são bernardo',
  'sao bernardo',
  'são caetano',
  'sao caetano',
  'diadema',
  'mauá',
  'maua',
  'barueri',
  'cotia',
  'taboão da serra',
  'taboao da serra',
  'suzano',
  'mogi das cruzes',
  'itaquaquecetuba',
  'carapicuíba',
  'carapicuiba',
  'embu das artes',
  'santana de parnaíba',
  'santana de parnaiba',
  'itapevi',
  'ferraz de vasconcelos',
  'poá',
  'poa',
  'ribeirão pires',
  'ribeirao pires',
  'caieiras',
  'franco da rocha',
  'arujá',
  'aruja',
];

export class HomeAnalyticsCalculator {
  public calculate(params: {
    itineraries: ReadonlyArray<DailyItinerary>;
    stores: ReadonlyArray<Store>;
    drivers: ReadonlyArray<Driver>;
    settings: AppSettings;
  }): HomeAnalyticsSnapshot {
    const { itineraries, stores, drivers, settings } = params;

    let totalRoutes = 0;
    let totalDeliveries = 0;
    let totalDistanceKm = 0;
    let totalDieselCost = 0;
    let totalWeightKg = 0;
    let baselineDieselCost = 0;
    let baselineDistanceKm = 0;
    let comparedRoutesCount = 0;

    const driverStats = new Map<
      string,
      { name: string; routes: number; deliveries: number; distanceKm: number }
    >();
    const storeStats = new Map<
      string,
      { name: string; deliveries: number; weightKg: number }
    >();

    const points: DailySeriesPoint[] = [];

    for (const itinerary of itineraries) {
      let dayDistanceKm = 0;
      let dayDieselCost = 0;
      let dayDeliveries = 0;

      for (const route of itinerary.routes) {
        totalRoutes += 1;
        dayDeliveries += route.storeIds.length;
        dayDistanceKm += route.totalDistanceKm;
        dayDieselCost += route.estimatedDieselCost;

        const trials = route.trials ?? [];
        if (trials.length > 0) {
          comparedRoutesCount += 1;
          baselineDieselCost += Math.max(
            route.estimatedDieselCost,
            ...trials.map((t) => t.estimatedDieselCost)
          );
          baselineDistanceKm += Math.max(
            route.totalDistanceKm,
            ...trials.map((t) => t.totalDistanceKm)
          );
        } else {
          baselineDieselCost += route.estimatedDieselCost;
          baselineDistanceKm += route.totalDistanceKm;
        }

        const driverName = route.driverName?.trim() ?? '';
        if (
          driverName &&
          driverName !== 'Sem motorista' &&
          driverName !== 'Motorista não definido'
        ) {
          const driverKey = route.driverId ?? `name:${driverName}`;
          const existingDriver = driverStats.get(driverKey) ?? {
            name: driverName,
            routes: 0,
            deliveries: 0,
            distanceKm: 0,
          };
          existingDriver.routes += 1;
          existingDriver.deliveries += route.storeIds.length;
          existingDriver.distanceKm += route.totalDistanceKm;
          driverStats.set(driverKey, existingDriver);
        }

        route.storeIds.forEach((storeId, idx) => {
          const storeName =
            route.storeNames[idx] ??
            stores.find((s) => s.id === storeId)?.name ??
            'Loja';
          const weight = route.storeWeights?.[idx] ?? 0;
          const existingStore = storeStats.get(storeId) ?? {
            name: storeName,
            deliveries: 0,
            weightKg: 0,
          };
          existingStore.deliveries += 1;
          existingStore.weightKg += weight ?? 0;
          storeStats.set(storeId, existingStore);
        });
      }

      const dayWeightKg = itinerary.getTotalWeightKg();
      totalDeliveries += dayDeliveries;
      totalDistanceKm += dayDistanceKm;
      totalDieselCost += dayDieselCost;
      totalWeightKg += dayWeightKg;

      points.push({
        itineraryId: itinerary.id,
        date: itinerary.date,
        shortDate: this.formatShortDate(itinerary.date),
        totalDistanceKm: dayDistanceKm,
        totalDieselCost: dayDieselCost,
        totalWeightKg: dayWeightKg,
        routeCount: itinerary.routes.length,
        deliveryCount: dayDeliveries,
      });
    }

    const savingDieselCost = Math.max(0, baselineDieselCost - totalDieselCost);
    const savingDistanceKm = Math.max(0, baselineDistanceKm - totalDistanceKm);
    const savingPercent =
      baselineDieselCost > 0
        ? (savingDieselCost / baselineDieselCost) * 100
        : 0;

    const chronologicalPoints = [...points].sort((a, b) =>
      a.date.localeCompare(b.date)
    );

    const geocodedStoresCount = stores.filter((s) => Boolean(s.coordinate)).length;
    const totalFleetCapacityKg = drivers.reduce(
      (sum, d) => sum + d.truckProfile.getCapacityKg(),
      0
    );

    return {
      totalItineraries: itineraries.length,
      totalRoutes,
      totalDeliveries,
      totalDistanceKm,
      totalDieselCost,
      totalWeightKg,
      avgDistancePerRouteKm: totalRoutes > 0 ? totalDistanceKm / totalRoutes : 0,
      avgCostPerKm: totalDistanceKm > 0 ? totalDieselCost / totalDistanceKm : 0,
      avgStoresPerRoute: totalRoutes > 0 ? totalDeliveries / totalRoutes : 0,
      registeredStoresCount: stores.length,
      geocodedStoresCount,
      registeredDriversCount: drivers.length,
      totalFleetCapacityKg,
      comparison: {
        baselineDieselCost,
        optimizedDieselCost: totalDieselCost,
        savingDieselCost,
        savingPercent,
        baselineDistanceKm,
        optimizedDistanceKm: totalDistanceKm,
        savingDistanceKm,
        avgSavingPerItinerary:
          itineraries.length > 0 ? savingDieselCost / itineraries.length : 0,
        avgSavingPerRoute:
          comparedRoutesCount > 0 ? savingDieselCost / comparedRoutesCount : 0,
        comparedRoutesCount,
        totalRoutesCount: totalRoutes,
      },
      dailySeries: chronologicalPoints.slice(-10),
      recentItineraries: [...chronologicalPoints].reverse().slice(0, 5),
      topDrivers: this.buildTopDrivers(driverStats, drivers),
      topStores: this.buildTopStores(storeStats),
      regionDistribution: this.buildRegionDistribution(stores),
      dieselPricePerLiter: settings.dieselPricePerLiter,
      truckKmPerLiter: settings.truckKmPerLiter,
    };
  }

  private buildTopDrivers(
    driverStats: Map<
      string,
      { name: string; routes: number; deliveries: number; distanceKm: number }
    >,
    drivers: ReadonlyArray<Driver>
  ): RankedMetricItem[] {
    if (driverStats.size > 0) {
      const sorted = Array.from(driverStats.entries())
        .sort(
          (a, b) =>
            b[1].deliveries - a[1].deliveries ||
            b[1].distanceKm - a[1].distanceKm
        )
        .slice(0, 5);
      const maxDeliveries = Math.max(1, sorted[0]?.[1].deliveries ?? 1);

      return sorted.map(([id, stat]) => ({
        id,
        label: stat.name,
        subtitle: `${stat.routes} ${stat.routes === 1 ? 'viagem' : 'viagens'}`,
        primaryValue: `${stat.deliveries} entregas`,
        secondaryValue: `${Math.round(stat.distanceKm).toLocaleString('pt-BR')} km`,
        ratio: stat.deliveries / maxDeliveries,
      }));
    }

    const byCapacity = [...drivers]
      .sort(
        (a, b) =>
          b.truckProfile.getCapacityKg() - a.truckProfile.getCapacityKg()
      )
      .slice(0, 5);
    const maxCap = Math.max(
      1,
      byCapacity[0]?.truckProfile.getCapacityKg() ?? 1
    );

    return byCapacity.map((driver) => {
      const cap = driver.truckProfile.getCapacityKg();
      return {
        id: driver.id,
        label: driver.name,
        subtitle: driver.plate || `CNH ${driver.licenseCategory}`,
        primaryValue: `${cap.toLocaleString('pt-BR')} kg`,
        secondaryValue: driver.departureTime
          ? `Saída ${driver.departureTime}`
          : 'Saída padrão',
        ratio: cap / maxCap,
      };
    });
  }

  private buildTopStores(
    storeStats: Map<
      string,
      { name: string; deliveries: number; weightKg: number }
    >
  ): RankedMetricItem[] {
    const sorted = Array.from(storeStats.entries())
      .sort(
        (a, b) =>
          b[1].deliveries - a[1].deliveries || b[1].weightKg - a[1].weightKg
      )
      .slice(0, 5);
    const maxDeliveries = Math.max(1, sorted[0]?.[1].deliveries ?? 1);

    return sorted.map(([id, stat]) => ({
      id,
      label: stat.name,
      subtitle:
        stat.weightKg > 0
          ? `${Math.round(stat.weightKg).toLocaleString('pt-BR')} kg`
          : '—',
      primaryValue: `${stat.deliveries}x`,
      secondaryValue: '',
      ratio: stat.deliveries / maxDeliveries,
    }));
  }

  private buildRegionDistribution(
    stores: ReadonlyArray<Store>
  ): RegionDistributionItem[] {
    const counts = {
      metro: 0,
      interior: 0,
      litoral: 0,
    };

    for (const store of stores) {
      const normalized = store.address.toLowerCase();
      if (COASTAL_CITIES.some((city) => normalized.includes(city))) {
        counts.litoral += 1;
      } else if (METRO_SP_CITIES.some((city) => normalized.includes(city))) {
        counts.metro += 1;
      } else {
        counts.interior += 1;
      }
    }

    const total = Math.max(1, stores.length);
    return [
      {
        region: 'Grande SP',
        count: counts.metro,
        percent: Math.round((counts.metro / total) * 100),
        colorClass: 'is-metro',
      },
      {
        region: 'Interior',
        count: counts.interior,
        percent: Math.round((counts.interior / total) * 100),
        colorClass: 'is-interior',
      },
      {
        region: 'Litoral',
        count: counts.litoral,
        percent: Math.round((counts.litoral / total) * 100),
        colorClass: 'is-litoral',
      },
    ];
  }

  private formatShortDate(isoDate: string): string {
    const [, month, day] = isoDate.split('-');
    if (!month || !day) return isoDate;
    return `${day}/${month}`;
  }
}
