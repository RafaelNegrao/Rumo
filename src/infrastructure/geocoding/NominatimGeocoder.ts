import { GeocodingResult, IGeocoder } from '../../domain/interfaces/IGeocoder';
import { Coordinate } from '../../domain/models/Coordinate';

interface NominatimAddress {
  road?: string;
  pedestrian?: string;
  house_number?: string;
  suburb?: string;
  neighbourhood?: string;
  quarter?: string;
  city?: string;
  town?: string;
  municipality?: string;
  village?: string;
  state?: string;
  postcode?: string;
  'ISO3166-2-lvl4'?: string;
}

interface NominatimItem {
  display_name: string;
  lat: string;
  lon: string;
  address?: NominatimAddress;
}

interface AwesomeCepResponse {
  status?: number;
  code?: string;
  cep?: string;
  address?: string;
  district?: string;
  city?: string;
  state?: string;
  lat?: string;
  lng?: string;
}

interface ViaCepResponse {
  erro?: boolean;
  cep?: string;
  logradouro?: string;
  bairro?: string;
  localidade?: string;
  uf?: string;
}

const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const AWESOME_CEP_URL = 'https://cep.awesomeapi.com.br/json';
const VIACEP_BASE_URL = 'https://viacep.com.br/ws';
const CEP_EXTRACT_REGEX = /(?:^|\D)(\d{2}\.?\d{3}-?\d{3})(?:\D|$)/;
const MAX_NUMBER_REFINEMENT_DISTANCE_KM = 3;

export class NominatimGeocoder implements IGeocoder {
  public async search(
    query: string,
    streetNumber?: string
  ): Promise<GeocodingResult | null> {
    const trimmed = query.trim();
    const cleanNumber = streetNumber?.trim() ?? '';
    if (!trimmed) return null;

    const extractedCep = this.extractCepDigits(trimmed);
    if (extractedCep) {
      return this.searchByCep(extractedCep, cleanNumber);
    }

    return this.searchFreeText(trimmed, cleanNumber);
  }

  private extractCepDigits(input: string): string | null {
    const match = input.match(CEP_EXTRACT_REGEX);
    if (!match) return null;
    const digits = match[1].replace(/\D/g, '');
    return digits.length === 8 ? digits : null;
  }

  private async searchByCep(
    digits: string,
    streetNumber: string
  ): Promise<GeocodingResult | null> {
    const formattedCep = this.formatCepMask(digits);
    const awesome = await this.fetchAwesomeCep(digits);

    if (awesome) {
      const cleanStreet = this.stripRangeSuffix(awesome.address ?? '');
      const fullAddress = this.buildBrazilianAddress({
        street: cleanStreet,
        number: streetNumber,
        district: awesome.district,
        city: awesome.city,
        state: awesome.state,
        cep: formattedCep,
      });

      const baseLat = Number(awesome.lat);
      const baseLng = Number(awesome.lng);
      const hasValidCoords =
        Number.isFinite(baseLat) &&
        Number.isFinite(baseLng) &&
        (baseLat !== 0 || baseLng !== 0);

      if (hasValidCoords) {
        let coordinate = new Coordinate(baseLat, baseLng);
        if (streetNumber && cleanStreet && awesome.city) {
          coordinate = await this.tryRefineWithHouseNumber(
            cleanStreet,
            streetNumber,
            awesome.city,
            awesome.state,
            coordinate
          );
        }

        return {
          label: this.buildShortLabel(cleanStreet, streetNumber, awesome.district),
          fullAddress,
          coordinate,
        };
      }
    }

    return this.searchViaCepFallback(digits, streetNumber);
  }

  private async tryRefineWithHouseNumber(
    street: string,
    streetNumber: string,
    city: string,
    state: string | undefined,
    baseCoordinate: Coordinate
  ): Promise<Coordinate> {
    try {
      const refined = await this.queryNominatim(
        `${street}, ${streetNumber}, ${city} - ${state ?? ''}, Brasil`
      );
      if (
        refined &&
        baseCoordinate.distanceKmTo(refined.coordinate) <= MAX_NUMBER_REFINEMENT_DISTANCE_KM
      ) {
        return refined.coordinate;
      }
    } catch {
      return baseCoordinate;
    }
    return baseCoordinate;
  }

  private async searchViaCepFallback(
    digits: string,
    streetNumber: string
  ): Promise<GeocodingResult | null> {
    const formattedCep = this.formatCepMask(digits);
    const viaCep = await this.fetchViaCep(digits);
    if (!viaCep) {
      return this.searchFreeText(`${formattedCep}, Brasil`, streetNumber);
    }

    const cleanStreet = this.stripRangeSuffix(viaCep.logradouro ?? '');
    const fullAddress = this.buildBrazilianAddress({
      street: cleanStreet,
      number: streetNumber,
      district: viaCep.bairro,
      city: viaCep.localidade,
      state: viaCep.uf,
      cep: formattedCep,
    });
    const shortLabel = this.buildShortLabel(cleanStreet, streetNumber, viaCep.bairro);

    const queries = [
      cleanStreet && viaCep.localidade
        ? `${cleanStreet}${streetNumber ? `, ${streetNumber}` : ''}, ${viaCep.localidade} - ${viaCep.uf ?? ''}, Brasil`
        : '',
      viaCep.bairro && viaCep.localidade
        ? `${viaCep.bairro}, ${viaCep.localidade} - ${viaCep.uf ?? ''}, Brasil`
        : '',
      viaCep.localidade
        ? `${viaCep.localidade} - ${viaCep.uf ?? ''}, Brasil`
        : '',
    ].filter(Boolean);

    for (const candidateQuery of queries) {
      const found = await this.queryNominatim(candidateQuery);
      if (found) {
        return {
          label: shortLabel || found.shortLabel,
          fullAddress,
          coordinate: found.coordinate,
        };
      }
    }

    return null;
  }

  private async searchFreeText(
    query: string,
    streetNumber: string
  ): Promise<GeocodingResult | null> {
    const queryWithNumber =
      streetNumber && !query.includes(streetNumber)
        ? `${query}, ${streetNumber}`
        : query;

    const found =
      (await this.queryNominatim(queryWithNumber)) ??
      (queryWithNumber !== query ? await this.queryNominatim(query) : null);

    if (!found) return null;

    const addr = found.item.address;
    const street =
      addr?.road ??
      addr?.pedestrian ??
      found.item.display_name.split(',')[0]?.trim() ??
      query;
    const resolvedNumber = streetNumber || addr?.house_number || '';
    const district = addr?.suburb ?? addr?.neighbourhood ?? addr?.quarter;
    const city = addr?.city ?? addr?.town ?? addr?.municipality ?? addr?.village;
    const state = this.extractStateUf(addr);
    const cep = addr?.postcode;

    const fullAddress = this.buildBrazilianAddress({
      street,
      number: resolvedNumber,
      district,
      city,
      state,
      cep,
    });

    return {
      label: this.buildShortLabel(street, resolvedNumber, district) || found.shortLabel,
      fullAddress: fullAddress || found.item.display_name,
      coordinate: found.coordinate,
    };
  }

  private async queryNominatim(
    query: string
  ): Promise<{ item: NominatimItem; shortLabel: string; coordinate: Coordinate } | null> {
    const params = new URLSearchParams({
      q: query,
      format: 'json',
      addressdetails: '1',
      limit: '1',
      countrycodes: 'br',
    });

    const response = await fetch(`${NOMINATIM_SEARCH_URL}?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Geocoding error (${response.status})`);
    }

    const results = (await response.json()) as NominatimItem[];
    const match = results[0];
    if (!match) return null;

    return {
      item: match,
      shortLabel: match.display_name
        .split(',')
        .slice(0, 2)
        .map((p) => p.trim())
        .join(', '),
      coordinate: new Coordinate(Number(match.lat), Number(match.lon)),
    };
  }

  private extractStateUf(addr?: NominatimAddress): string | undefined {
    const iso = addr?.['ISO3166-2-lvl4'];
    if (iso?.startsWith('BR-')) return iso.slice(3);
    return addr?.state;
  }

  private buildBrazilianAddress(parts: {
    street?: string;
    number?: string;
    district?: string;
    city?: string;
    state?: string;
    cep?: string;
  }): string {
    const streetWithNumber = [parts.street?.trim(), parts.number?.trim()]
      .filter(Boolean)
      .join(', ');

    const cityState = [parts.city?.trim(), parts.state?.trim()]
      .filter(Boolean)
      .join(' - ');

    const locationTail = [parts.district?.trim(), cityState, parts.cep?.trim()]
      .filter(Boolean)
      .join(', ');

    return [streetWithNumber, locationTail].filter(Boolean).join(' - ');
  }

  private buildShortLabel(
    street?: string,
    number?: string,
    district?: string
  ): string {
    const head = [street?.trim(), number?.trim()].filter(Boolean).join(', ');
    return [head, district?.trim()].filter(Boolean).join(' - ');
  }

  private async fetchAwesomeCep(digits: string): Promise<AwesomeCepResponse | null> {
    try {
      const response = await fetch(`${AWESOME_CEP_URL}/${digits}`);
      if (!response.ok) return null;
      const data = (await response.json()) as AwesomeCepResponse;
      return data.status === 404 || data.code === 'not_found' ? null : data;
    } catch {
      return null;
    }
  }

  private async fetchViaCep(digits: string): Promise<ViaCepResponse | null> {
    try {
      const response = await fetch(`${VIACEP_BASE_URL}/${digits}/json/`);
      if (!response.ok) return null;
      const data = (await response.json()) as ViaCepResponse;
      return data.erro ? null : data;
    } catch {
      return null;
    }
  }

  private stripRangeSuffix(street: string): string {
    return street.split(' - ')[0].trim();
  }

  private formatCepMask(digits: string): string {
    return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  }
}
