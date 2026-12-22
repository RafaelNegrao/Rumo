export interface SavedDriverRouteItem {
  driverId: string | null;
  driverName: string;
  originLabel: string | null;
  storeIds: string[];
  storeNames: string[];
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  estimatedDieselCost: number;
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
}
