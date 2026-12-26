import { GeocodingSuggestion } from '../../domain/interfaces/IGeocoder';
import { Coordinate } from '../../domain/models/Coordinate';
import {
  BrazilianAddressFormatter,
  ParsedBrazilianAddress,
} from './BrazilianAddressFormatter';

export interface PhotonRooftopResult {
  rooftopCoordinate: Coordinate | null;
  roadAnchorCoordinate: Coordinate | null;
  street: string;
  number: string;
  district: string;
  city: string;
  state: string;
  cep: string;
}

interface PhotonProperties {
  osm_key?: string;
  osm_value?: string;
  type?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  locality?: string;
  district?: string;
  city?: string;
  state?: string;
  postcode?: string;
  countrycode?: string;
}

interface PhotonFeature {
  geometry?: {
    type?: string;
    coordinates?: [number, number];
  };
  properties?: PhotonProperties;
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

const PHOTON_SEARCH_URL = 'https://photon.komoot.io/api/';
const PHOTON_REVERSE_URL = 'https://photon.komoot.io/reverse';
const MAX_REVERSE_BUILDING_DISTANCE_KM = 0.065;
const PHOTON_TIMEOUT_MS = 2200;

export class PhotonAddressClient {
  public async searchRooftopAndRoadAnchor(
    parts: ParsedBrazilianAddress
  ): Promise<PhotonRooftopResult> {
    const empty: PhotonRooftopResult = {
      rooftopCoordinate: null,
      roadAnchorCoordinate: null,
      street: '',
      number: '',
      district: '',
      city: '',
      state: '',
      cep: '',
    };
    if (!parts.street) return empty;

    // Query street + number + city + state without neighborhood first so neighborhood naming
    // differences (e.g. Vila Dalila vs Vila Matilde, Jardim Yoneda vs Jardim Lorena) never hide rooftop nodes.
    const primaryQuery = [
      parts.street,
      parts.primaryNumber || parts.number,
      parts.city,
      parts.state,
    ]
      .filter(Boolean)
      .join(', ');

    const features = await this.fetchFeatures(primaryQuery, 8);
    if (features.length === 0 && parts.district) {
      const fallbackWithDistrict = [
        parts.street,
        parts.district,
        parts.city,
        parts.state,
      ]
        .filter(Boolean)
        .join(', ');
      features.push(...(await this.fetchFeatures(fallbackWithDistrict, 6)));
    }

    let rooftopMatch: { feature: PhotonFeature; coord: Coordinate; sim: number } | null =
      null;
    let roadAnchor: Coordinate | null = null;

    for (const feature of features) {
      const props = feature.properties ?? {};
      if (props.countrycode && props.countrycode.toUpperCase() !== 'BR') {
        continue;
      }

      const coord = this.extractCoordinate(feature);
      if (!coord) continue;

      const featureCity = props.city ?? '';
      if (parts.city && featureCity && !BrazilianAddressFormatter.citiesMatch(parts.city, featureCity)) {
        continue;
      }

      const candidateStreet = props.street || props.name || '';
      const similarity = BrazilianAddressFormatter.computeStreetSimilarity(
        parts.street,
        candidateStreet
      );
      if (similarity < 0.5) continue;

      if (!roadAnchor) {
        roadAnchor = coord;
      }

      const featureNum = BrazilianAddressFormatter.extractPrimaryNumber(
        props.housenumber ?? ''
      );
      if (
        parts.primaryNumber &&
        featureNum &&
        featureNum === parts.primaryNumber
      ) {
        if (!rooftopMatch || similarity > rooftopMatch.sim) {
          rooftopMatch = { feature, coord, sim: similarity };
        }
      }
    }

    if (rooftopMatch) {
      const props = rooftopMatch.feature.properties ?? {};
      const cepDigits = (props.postcode ?? '').replace(/\D/g, '');
      return {
        rooftopCoordinate: rooftopMatch.coord,
        roadAnchorCoordinate: roadAnchor ?? rooftopMatch.coord,
        street: (props.street || parts.street).trim(),
        number: (props.housenumber || parts.number).trim(),
        district: (props.locality || props.district || parts.district).trim(),
        city: (props.city || parts.city).trim(),
        state: BrazilianAddressFormatter.toStateUf(props.state) || parts.state,
        cep:
          cepDigits.length === 8
            ? BrazilianAddressFormatter.formatCep(cepDigits)
            : parts.cep,
      };
    }

    return {
      ...empty,
      roadAnchorCoordinate: roadAnchor,
    };
  }

  public async reverseRooftop(
    coordinate: Coordinate
  ): Promise<PhotonRooftopResult | null> {
    const params = new URLSearchParams({
      lat: String(coordinate.lat),
      lon: String(coordinate.lng),
      limit: '5',
    });

    const controller = new AbortController();
    const timer = globalThis.setTimeout(
      () => controller.abort(),
      PHOTON_TIMEOUT_MS
    );

    try {
      const response = await fetch(`${PHOTON_REVERSE_URL}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) return null;

      const data = (await response.json()) as PhotonResponse;
      const features = data.features ?? [];

      for (const feature of features) {
        const props = feature.properties ?? {};
        const featCoord = this.extractCoordinate(feature);
        if (!featCoord) continue;

        const distKm = coordinate.distanceKmTo(featCoord);
        const street = (props.street ?? '').trim();
        const houseNumber = (props.housenumber ?? '').trim();

        if (street && houseNumber && distKm <= MAX_REVERSE_BUILDING_DISTANCE_KM) {
          const cepDigits = (props.postcode ?? '').replace(/\D/g, '');
          return {
            rooftopCoordinate: coordinate,
            roadAnchorCoordinate: featCoord,
            street,
            number: houseNumber,
            district: (props.locality || props.district || '').trim(),
            city: (props.city ?? '').trim(),
            state: BrazilianAddressFormatter.toStateUf(props.state),
            cep:
              cepDigits.length === 8
                ? BrazilianAddressFormatter.formatCep(cepDigits)
                : '',
          };
        }
      }

      return null;
    } catch {
      return null;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  public async suggest(query: string): Promise<GeocodingSuggestion[]> {
    const trimmed = query.trim();
    if (trimmed.length < 3) return [];

    // Bias search around Greater São Paulo (-23.55, -46.63) like Google Maps viewport bias
    const features = await this.fetchFeatures(trimmed, 6, -23.5505, -46.6333);
    const suggestions: GeocodingSuggestion[] = [];
    const seen = new Set<string>();

    for (const feature of features) {
      const props = feature.properties ?? {};
      if (props.countrycode && props.countrycode.toUpperCase() !== 'BR') {
        continue;
      }

      const coord = this.extractCoordinate(feature);
      if (!coord) continue;

      const street = (props.street || (props.type === 'street' ? props.name : '') || '').trim();
      const placeName = (props.name && props.name !== street ? props.name : '').trim();
      const number = (props.housenumber ?? '').trim();
      const district = (props.locality || props.district || '').trim();
      const city = (props.city ?? '').trim();
      const state = BrazilianAddressFormatter.toStateUf(props.state);
      const cepDigits = (props.postcode ?? '').replace(/\D/g, '');
      const cep =
        cepDigits.length === 8
          ? BrazilianAddressFormatter.formatCep(cepDigits)
          : '';

      if (!street && !placeName) continue;

      const fullAddress = BrazilianAddressFormatter.formatFullAddress({
        street: street || placeName,
        number,
        district,
        city,
        state,
        cep,
      });
      if (!fullAddress) continue;

      const dedupeKey = BrazilianAddressFormatter.normalizeForComparison(fullAddress);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const primaryTitle = placeName
        ? `${placeName}${street ? ` · ${street}${number ? `, ${number}` : ''}` : ''}`
        : [street, number].filter(Boolean).join(', ');

      const subtitle = [district, [city, state].filter(Boolean).join(' - '), cep]
        .filter(Boolean)
        .join(', ');

      suggestions.push({
        label: primaryTitle || fullAddress,
        subtitle,
        fullAddress,
        coordinate: coord,
      });
    }

    return suggestions;
  }

  private async fetchFeatures(
    query: string,
    limit: number,
    biasLat?: number,
    biasLon?: number
  ): Promise<PhotonFeature[]> {
    const params = new URLSearchParams({
      q: query,
      limit: String(limit),
    });
    if (biasLat !== undefined && biasLon !== undefined) {
      params.set('lat', String(biasLat));
      params.set('lon', String(biasLon));
    }

    const controller = new AbortController();
    const timer = globalThis.setTimeout(
      () => controller.abort(),
      PHOTON_TIMEOUT_MS
    );

    try {
      const response = await fetch(`${PHOTON_SEARCH_URL}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) return [];
      const data = (await response.json()) as PhotonResponse;
      return data.features ?? [];
    } catch {
      return [];
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  private extractCoordinate(feature: PhotonFeature): Coordinate | null {
    const coords = feature.geometry?.coordinates;
    if (!coords || coords.length < 2) return null;
    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return new Coordinate(lat, lng);
  }
}
