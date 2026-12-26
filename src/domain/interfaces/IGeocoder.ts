import { Coordinate } from '../models/Coordinate';

export interface GeocodingResult {
  label: string;
  fullAddress: string;
  coordinate: Coordinate;
}

export interface GeocodingSuggestion {
  label: string;
  subtitle: string;
  fullAddress: string;
  coordinate?: Coordinate;
  magicKey?: string;
}

export interface IGeocoder {
  search(query: string, streetNumber?: string): Promise<GeocodingResult | null>;
  reverse?(coordinate: Coordinate): Promise<GeocodingResult | null>;
  suggest?(query: string): Promise<GeocodingSuggestion[]>;
  resolveSuggestion?(
    suggestion: GeocodingSuggestion
  ): Promise<GeocodingResult | null>;
}
