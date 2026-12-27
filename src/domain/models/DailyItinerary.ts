import { RouteTrialEntry } from '../../core/events/AppEvents';

export interface SavedDriverRouteItem {
  driverId: string | null;
  driverName: string;
  originLabel: string | null;
  storeIds: string[];
  storeNames: string[];
  storeWeights?: Array<number | null>;
  trials?: RouteTrialEntry[];
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  estimatedDieselCost: number;
  estimatedTrafficLights?: number;
}

export interface DailyItineraryProps {
  id: string;
  date: string;
  savedAt: string;
  routes: SavedDriverRouteItem[];
}

export class DailyItinerary {
  public readonly id: string;
  public readonly date: string;
  public readonly savedAt: string;
  public readonly routes: ReadonlyArray<SavedDriverRouteItem>;

  constructor(props: DailyItineraryProps) {
    this.id = props.id;
    this.date = props.date;
    this.savedAt = props.savedAt;
    this.routes = props.routes.map((item) => ({
      ...item,
      storeIds: [...item.storeIds],
      storeNames: [...item.storeNames],
      storeWeights: item.storeIds.map(
        (_, idx) => item.storeWeights?.[idx] ?? null
      ),
      trials: item.trials
        ? item.trials.map((trial) => ({
            ...trial,
            storeIds: [...trial.storeIds],
            storeNames: [...trial.storeNames],
          }))
        : undefined,
    }));
  }

  public static create(
    date: string,
    routes: SavedDriverRouteItem[]
  ): DailyItinerary {
    return new DailyItinerary({
      id: crypto.randomUUID(),
      date,
      savedAt: new Date().toISOString(),
      routes,
    });
  }

  public getTotalDistanceKm(): number {
    return this.routes.reduce((sum, r) => sum + r.totalDistanceKm, 0);
  }

  public getTotalDieselCost(): number {
    return this.routes.reduce((sum, r) => sum + r.estimatedDieselCost, 0);
  }

  public getTotalWeightKg(): number {
    return this.routes.reduce(
      (sum, r) =>
        sum +
        (r.storeWeights ?? []).reduce<number>(
          (routeSum, weight) => routeSum + (weight ?? 0),
          0
        ),
      0
    );
  }
}
