import { Coordinate } from '../models/Coordinate';

export interface GeocodingResult {
  label: string;
  fullAddress: string;
  coordinate: Coordinate;
}

export interface IGeocoder {
  search(query: string, streetNumber?: string): Promise<GeocodingResult | null>;
}
