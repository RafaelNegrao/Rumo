import { Coordinate } from '../../domain/models/Coordinate';
import { BrazilianAddressFormatter } from './BrazilianAddressFormatter';

export interface PostalCepInfo {
  cep: string;
  street: string;
  district: string;
  city: string;
  state: string;
  anchorCoordinate: Coordinate | null;
}

interface ViaCepPayload {
  erro?: boolean;
  cep?: string;
  logradouro?: string;
  bairro?: string;
  localidade?: string;
  uf?: string;
}

interface AwesomeCepPayload {
  status?: number;
  code?: string;
  address?: string;
  district?: string;
  city?: string;
  state?: string;
  lat?: string;
  lng?: string;
}

interface BrasilApiCepPayload {
  cep?: string;
  state?: string;
  city?: string;
  neighborhood?: string;
  street?: string;
  location?: {
    coordinates?: {
      longitude?: string | number;
      latitude?: string | number;
    };
  };
}

const VIACEP_BASE_URL = 'https://viacep.com.br/ws';
const AWESOME_CEP_URL = 'https://cep.awesomeapi.com.br/json';
const BRASILAPI_CEP_URL = 'https://brasilapi.com.br/api/cep/v2';

export class PostalCepClient {
  private readonly cache = new Map<string, PostalCepInfo>();

  public async lookup(cepDigits: string): Promise<PostalCepInfo | null> {
    const cleanDigits = cepDigits.replace(/\D/g, '');
    if (cleanDigits.length !== 8) return null;

    const cached = this.cache.get(cleanDigits);
    if (cached) return cached;

    const [viaCep, brasilApi, awesome] = await Promise.all([
      this.fetchViaCep(cleanDigits),
      this.fetchBrasilApiCep(cleanDigits),
      this.fetchAwesomeCep(cleanDigits),
    ]);

    if (!viaCep && !brasilApi && !awesome) return null;

    const rawStreet =
      viaCep?.logradouro || brasilApi?.street || awesome?.address || '';
    const street = this.stripStreetRangeSuffix(rawStreet);
    const district = (
      viaCep?.bairro ||
      brasilApi?.neighborhood ||
      awesome?.district ||
      ''
    ).trim();
    const city = (
      viaCep?.localidade ||
      brasilApi?.city ||
      awesome?.city ||
      ''
    ).trim();
    const state = (
      viaCep?.uf ||
      brasilApi?.state ||
      awesome?.state ||
      ''
    )
      .trim()
      .toUpperCase();

    const awesomeCoord = this.parseCoordinate(awesome?.lat, awesome?.lng);
    const brasilCoord = this.parseCoordinate(
      brasilApi?.location?.coordinates?.latitude,
      brasilApi?.location?.coordinates?.longitude
    );
    const anchorCoordinate = this.selectBestCepCoordinate(
      awesomeCoord,
      brasilCoord
    );

    const info: PostalCepInfo = {
      cep: BrazilianAddressFormatter.formatCep(cleanDigits),
      street,
      district,
      city,
      state,
      anchorCoordinate,
    };

    this.cache.set(cleanDigits, info);
    return info;
  }

  private selectBestCepCoordinate(
    awesomeCoord: Coordinate | null,
    brasilCoord: Coordinate | null
  ): Coordinate | null {
    if (awesomeCoord && brasilCoord) {
      // When both agree within 2.5 km, average or prefer AwesomeAPI street-centroid.
      // Notice BrasilAPI v2 occasionally returns exact SP city-hall centroid (-23.5475, -46.63611) when unknown.
      const isBrasilGenericCityCentroid =
        Math.abs(brasilCoord.lat - -23.5475) < 0.0005 &&
        Math.abs(brasilCoord.lng - -46.63611) < 0.0005;
      if (isBrasilGenericCityCentroid) return awesomeCoord;
      return awesomeCoord;
    }
    return awesomeCoord ?? brasilCoord;
  }

  private async fetchViaCep(digits: string): Promise<ViaCepPayload | null> {
    try {
      const response = await fetch(`${VIACEP_BASE_URL}/${digits}/json/`);
      if (!response.ok) return null;
      const data = (await response.json()) as ViaCepPayload;
      return data.erro ? null : data;
    } catch {
      return null;
    }
  }

  private async fetchBrasilApiCep(
    digits: string
  ): Promise<BrasilApiCepPayload | null> {
    try {
      const response = await fetch(`${BRASILAPI_CEP_URL}/${digits}`);
      if (!response.ok) return null;
      return (await response.json()) as BrasilApiCepPayload;
    } catch {
      return null;
    }
  }

  private async fetchAwesomeCep(digits: string): Promise<AwesomeCepPayload | null> {
    try {
      const response = await fetch(`${AWESOME_CEP_URL}/${digits}`);
      if (!response.ok) return null;
      const data = (await response.json()) as AwesomeCepPayload;
      return data.status === 404 || data.code === 'not_found' ? null : data;
    } catch {
      return null;
    }
  }

  private parseCoordinate(
    latRaw?: string | number,
    lngRaw?: string | number
  ): Coordinate | null {
    if (latRaw === undefined || lngRaw === undefined) return null;
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat === 0 && lng === 0) return null;
    return new Coordinate(lat, lng);
  }

  private stripStreetRangeSuffix(street: string): string {
    return street.split(' - ')[0].trim();
  }
}
