export interface TruckProfileProps {
  weightTons: number;
}

export class TruckProfile {
  public readonly weightTons: number;

  constructor(props: TruckProfileProps) {
    this.weightTons = props.weightTons;
  }

  public static createDefault(): TruckProfile {
    return new TruckProfile({ weightTons: 23 });
  }

  public getTruckDurationMultiplier(): number {
    const baseTruckFactor = 1.18;
    const heavyLoadPenalty = this.weightTons > 25 ? 0.1 : 0;
    return baseTruckFactor + heavyLoadPenalty;
  }
}
