import { Coordinate } from './Coordinate';

export type WaypointRole = 'origin' | 'stop' | 'destination';

export class Waypoint {
  constructor(
    public readonly id: string,
    public readonly label: string,
    public readonly coordinate: Coordinate,
    public readonly receivingStartMinutes: number | null = null,
    public readonly role: WaypointRole = 'stop',
    public readonly markerText?: string,
    public readonly address?: string
  ) {}

  public static create(
    label: string,
    coordinate: Coordinate,
    receivingStartMinutes: number | null = null,
    role: WaypointRole = 'stop',
    markerText?: string,
    address?: string
  ): Waypoint {
    return new Waypoint(
      crypto.randomUUID(),
      label,
      coordinate,
      receivingStartMinutes,
      role,
      markerText,
      address
    );
  }

  public formatReceivingTime(): string | null {
    if (this.receivingStartMinutes === null) return null;
    const hours = String(Math.floor(this.receivingStartMinutes / 60)).padStart(2, '0');
    const minutes = String(this.receivingStartMinutes % 60).padStart(2, '0');
    return `${hours}:${minutes}`;
  }
}
