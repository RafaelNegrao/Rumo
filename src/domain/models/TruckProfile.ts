export interface TruckProfileProps {
  weightTons: number;
}

export const DEFAULT_VEHICLE_CAPACITY_KG = 2000;

export class TruckProfile {
  public readonly weightTons: number;

  constructor(props: TruckProfileProps) {
    this.weightTons = props.weightTons;
  }

  public static createDefault(
    capacityKg = DEFAULT_VEHICLE_CAPACITY_KG
  ): TruckProfile {
    const safeKg =
      Number.isFinite(capacityKg) && capacityKg > 0
        ? capacityKg
        : DEFAULT_VEHICLE_CAPACITY_KG;
    return new TruckProfile({ weightTons: safeKg / 1000 });
  }

  public static fromCapacityKg(capacityKg: number): TruckProfile {
    return TruckProfile.createDefault(capacityKg);
  }

  public getCapacityKg(): number {
    if (!Number.isFinite(this.weightTons) || this.weightTons <= 0) {
      return DEFAULT_VEHICLE_CAPACITY_KG;
    }
    return this.weightTons <= 100
      ? Math.round(this.weightTons * 1000)
      : Math.round(this.weightTons);
  }

  public getTruckDurationMultiplier(): number {
    const baseTruckFactor = 1.18;
    const heavyLoadPenalty = this.getCapacityKg() > 25000 ? 0.1 : 0;
    return baseTruckFactor + heavyLoadPenalty;
  }
}
