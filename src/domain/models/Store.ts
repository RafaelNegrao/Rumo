import { Coordinate } from './Coordinate';

export interface StoreCoordinateData {
  lat: number;
  lng: number;
}

export interface StoreProps {
  id: string;
  name: string;
  address: string;
  receivingStartTime?: string | null;
  coordinate?: StoreCoordinateData | null;
}

export class Store {
  public readonly id: string;
  public readonly name: string;
  public readonly address: string;
  public readonly receivingStartTime: string | null;
  public readonly coordinate: Coordinate | null;

  constructor(props: StoreProps) {
    this.id = props.id;
    this.name = props.name;
    this.address = props.address;
    this.receivingStartTime = props.receivingStartTime?.trim() || null;
    this.coordinate = props.coordinate
      ? new Coordinate(props.coordinate.lat, props.coordinate.lng)
      : null;
  }

  public static create(
    name: string,
    address: string,
    coordinate: Coordinate | null = null,
    receivingStartTime: string | null = null
  ): Store {
    return new Store({
      id: crypto.randomUUID(),
      name: name.trim(),
      address: address.trim(),
      receivingStartTime: receivingStartTime?.trim() || null,
      coordinate: coordinate ? { lat: coordinate.lat, lng: coordinate.lng } : null,
    });
  }

  public getReceivingStartMinutes(): number | null {
    if (!this.receivingStartTime) return null;
    const [hoursStr, minutesStr] = this.receivingStartTime.split(':');
    const hours = Number(hoursStr);
    const minutes = Number(minutesStr);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    return hours * 60 + minutes;
  }
}
