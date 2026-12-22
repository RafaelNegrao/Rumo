const EARTH_RADIUS_KM = 6371;

export class Coordinate {
  constructor(
    public readonly lat: number,
    public readonly lng: number
  ) {}

  public toLngLat(): [number, number] {
    return [this.lng, this.lat];
  }

  public format(): string {
    return `${this.lat.toFixed(4)}, ${this.lng.toFixed(4)}`;
  }

  public distanceKmTo(other: Coordinate): number {
    const deltaLat = this.toRadians(other.lat - this.lat);
    const deltaLng = this.toRadians(other.lng - this.lng);

    const a =
      Math.sin(deltaLat / 2) ** 2 +
      Math.cos(this.toRadians(this.lat)) *
        Math.cos(this.toRadians(other.lat)) *
        Math.sin(deltaLng / 2) ** 2;

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return EARTH_RADIUS_KM * c;
  }

  private toRadians(degrees: number): number {
    return (degrees * Math.PI) / 180;
  }
}
