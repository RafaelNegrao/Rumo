import { Coordinate } from './Coordinate';

export interface OriginCoordinateData {
  lat: number;
  lng: number;
}

export interface OriginLocationProps {
  label: string;
  address: string;
  coordinate?: OriginCoordinateData | null;
}

export class OriginLocation {
  public readonly label: string;
  public readonly address: string;
  public readonly coordinate: Coordinate | null;

  constructor(props: OriginLocationProps) {
    this.label = props.label.trim() || 'Matriz';
    this.address = props.address.trim();
    this.coordinate = props.coordinate
      ? new Coordinate(props.coordinate.lat, props.coordinate.lng)
      : null;
  }

  public static create(
    label: string,
    address: string,
    coordinate: Coordinate | null = null
  ): OriginLocation {
    return new OriginLocation({
      label,
      address,
      coordinate: coordinate ? { lat: coordinate.lat, lng: coordinate.lng } : null,
    });
  }
}
