import { GeocodingSuggestion } from '../../domain/interfaces/IGeocoder';
import { Coordinate } from '../../domain/models/Coordinate';
import {
  BrazilianAddressFormatter,
  ParsedBrazilianAddress,
} from './BrazilianAddressFormatter';

export interface ArcGisGeocodeMatch {
  coordinate: Coordinate;
  street: string;
  number: string;
  district: string;
  city: string;
  state: string;
  cep: string;
  addrType: string;
  score: number;
}

interface ArcGisCandidateAttributes {
  Addr_type?: string;
  Match_addr?: string;
  Place_addr?: string;
  PlaceName?: string;
  Score?: number;
  StAddr?: string;
  AddNum?: string;
  StName?: string;
  Nbrhd?: string;
  District?: string;
  City?: string;
  RegionAbbr?: string;
  Postal?: string;
}

interface ArcGisCandidate {
  address: string;
  score: number;
  location: { x: number; y: number };
  attributes: ArcGisCandidateAttributes;
}

interface ArcGisCandidatesResponse {
  candidates?: ArcGisCandidate[];
}

interface ArcGisSuggestResponse {
  suggestions?: Array<{
    text?: string;
    magicKey?: string;
    isCollection?: boolean;
  }>;
}

interface ArcGisReverseResponse {
  address?: {
    Match_addr?: string;
    ShortLabel?: string;
    Addr_type?: string;
    AddNum?: string;
    Address?: string;
    Neighborhood?: string;
    District?: string;
    City?: string;
    RegionAbbr?: string;
    Postal?: string;
  };
}

const ARCGIS_FIND_URL =
  'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates';
const ARCGIS_SUGGEST_URL =
  'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest';
const ARCGIS_REVERSE_URL =
  'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode';

const HOUSE_LEVEL_TYPES = new Set([
  'PointAddress',
  'Subaddress',
  'Parcel',
  'StreetAddress',
  'StreetAddressExt',
  'StreetInt',
]);

const STREET_LEVEL_TYPES = new Set(['StreetName', 'StreetMidBlock']);
const MAX_CORRIDOR_OUTLIER_KM = 3.2;

export class ArcGisAddressClient {
  public async geocode(
    parts: ParsedBrazilianAddress,
    corridorAnchor?: Coordinate | null
  ): Promise<ArcGisGeocodeMatch | null> {
    if (!parts.street && !parts.city && !parts.cep) return null;

    const queryWithCep = this.composeSearchLine(parts, true, true);
    const primaryCandidates = await this.fetchCandidates(
      queryWithCep,
      corridorAnchor
    );
    let bestMatch = this.pickBestCandidate(
      primaryCandidates,
      parts,
      corridorAnchor
    );

    const needsRetry =
      Boolean(parts.street) &&
      (!bestMatch ||
        (Boolean(parts.primaryNumber) &&
          !HOUSE_LEVEL_TYPES.has(bestMatch.addrType)));

    if (needsRetry) {
      const retryVariants = [
        this.composeSearchLine(parts, false, true),
        this.composeSearchLine(parts, false, false),
      ];
      for (const retryLine of retryVariants) {
        if (!retryLine || retryLine === queryWithCep) continue;
        const retryCandidates = await this.fetchCandidates(
          retryLine,
          corridorAnchor
        );
        const retryBest = this.pickBestCandidate(
          retryCandidates,
          parts,
          corridorAnchor
        );
        if (this.isBetterMatch(retryBest, bestMatch, Boolean(parts.primaryNumber))) {
          bestMatch = retryBest;
        }
        if (bestMatch && HOUSE_LEVEL_TYPES.has(bestMatch.addrType)) {
          break;
        }
      }
    }

    return bestMatch;
  }

  public async suggest(query: string): Promise<GeocodingSuggestion[]> {
    const trimmed = query.trim();
    if (trimmed.length < 3) return [];

    const params = new URLSearchParams({
      f: 'json',
      text: trimmed,
      countryCode: 'BRA',
      location: '-46.6333,-23.5505',
      maxSuggestions: '5',
    });

    try {
      const response = await fetch(`${ARCGIS_SUGGEST_URL}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return [];
      const data = (await response.json()) as ArcGisSuggestResponse;
      const results: GeocodingSuggestion[] = [];

      for (const item of data.suggestions ?? []) {
        if (item.isCollection || !item.text) continue;
        const cleanText = item.text.replace(/,\s*BRA$/i, '').trim();
        const commaIdx = cleanText.indexOf(',');
        const label =
          commaIdx > 0 ? cleanText.slice(0, commaIdx).trim() : cleanText;
        const subtitle =
          commaIdx > 0 ? cleanText.slice(commaIdx + 1).trim() : 'Brasil';

        results.push({
          label,
          subtitle,
          fullAddress: cleanText,
          magicKey: item.magicKey,
        });
      }

      return results;
    } catch {
      return [];
    }
  }

  public async resolveSuggestion(
    text: string,
    magicKey?: string
  ): Promise<ArcGisGeocodeMatch | null> {
    const params = new URLSearchParams({
      f: 'json',
      SingleLine: text,
      countryCode: 'BRA',
      maxLocations: '1',
      outFields:
        'Addr_type,Match_addr,Place_addr,PlaceName,Score,StAddr,AddNum,StName,Nbrhd,District,City,RegionAbbr,Postal',
    });
    if (magicKey) params.set('magicKey', magicKey);

    try {
      const response = await fetch(`${ARCGIS_FIND_URL}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as ArcGisCandidatesResponse;
      const first = payload.candidates?.[0];
      return first ? this.toGeocodeMatch(first) : null;
    } catch {
      return null;
    }
  }

  public async reverse(
    coordinate: Coordinate
  ): Promise<ArcGisGeocodeMatch | null> {
    const params = new URLSearchParams({
      f: 'json',
      location: `${coordinate.lng},${coordinate.lat}`,
      langCode: 'PT',
      featureTypes: 'PointAddress,StreetAddress,StreetInt,StreetName',
    });

    try {
      const response = await fetch(`${ARCGIS_REVERSE_URL}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return null;

      const data = (await response.json()) as ArcGisReverseResponse;
      const addr = data.address;
      if (!addr) return null;

      const number = (addr.AddNum ?? '').trim();
      const rawStreet = addr.Address || addr.ShortLabel || '';
      const street = this.cleanReverseStreet(rawStreet, number);
      if (!street) return null;

      const district = (addr.Neighborhood || addr.District || '').trim();
      const city = (addr.City || '').trim();
      const state = (addr.RegionAbbr || '').trim().toUpperCase();
      const cepDigits = (addr.Postal || '').replace(/\D/g, '');
      const cep =
        cepDigits.length === 8
          ? BrazilianAddressFormatter.formatCep(cepDigits)
          : '';

      return {
        coordinate,
        street,
        number,
        district,
        city,
        state,
        cep,
        addrType: addr.Addr_type ?? 'StreetAddress',
        score: 100,
      };
    } catch {
      return null;
    }
  }

  private composeSearchLine(
    parts: ParsedBrazilianAddress,
    includeCep: boolean,
    includeDistrict = true
  ): string {
    const streetAndNumber = [parts.street, parts.primaryNumber || parts.number]
      .filter(Boolean)
      .join(', ');

    const cityAndState = [parts.city, parts.state].filter(Boolean).join(' - ');

    return [
      streetAndNumber,
      includeDistrict ? parts.district : '',
      cityAndState,
      includeCep ? parts.cep : '',
    ]
      .filter(Boolean)
      .join(', ');
  }

  private async fetchCandidates(
    singleLine: string,
    corridorAnchor?: Coordinate | null
  ): Promise<ArcGisCandidate[]> {
    if (!singleLine.trim()) return [];

    const params = new URLSearchParams({
      f: 'json',
      SingleLine: singleLine,
      category: 'Address,POI',
      countryCode: 'BRA',
      maxLocations: '6',
      outFields:
        'Addr_type,Match_addr,Place_addr,PlaceName,Score,StAddr,AddNum,StName,Nbrhd,District,City,RegionAbbr,Postal',
    });
    if (corridorAnchor) {
      params.set('location', `${corridorAnchor.lng},${corridorAnchor.lat}`);
    }

    try {
      const response = await fetch(`${ARCGIS_FIND_URL}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return [];
      const payload = (await response.json()) as ArcGisCandidatesResponse;
      return payload.candidates ?? [];
    } catch {
      return [];
    }
  }

  private pickBestCandidate(
    candidates: ArcGisCandidate[],
    expected: ParsedBrazilianAddress,
    corridorAnchor?: Coordinate | null
  ): ArcGisGeocodeMatch | null {
    const wantsHouseNumber = Boolean(expected.primaryNumber);
    let best: { match: ArcGisGeocodeMatch; rank: number } | null = null;

    for (const candidate of candidates) {
      const score = candidate.score ?? 0;
      const attrs = candidate.attributes ?? {};
      const addrType = attrs.Addr_type ?? '';
      if (score < 78) continue;

      const candidateCity = (attrs.City ?? '').trim();
      if (
        expected.city &&
        candidateCity &&
        !BrazilianAddressFormatter.citiesMatch(expected.city, candidateCity)
      ) {
        continue;
      }

      const match = this.toGeocodeMatch(candidate);
      if (!match) continue;

      // Verify street similarity when user specified a street
      if (expected.street && match.street) {
        const sim = BrazilianAddressFormatter.computeStreetSimilarity(
          expected.street,
          match.street
        );
        if (sim < 0.45) continue;
      }

      // Guard against highway km-marker outliers far outside the verified road/postal corridor
      let corridorPenalty = 0;
      if (corridorAnchor) {
        const distFromCorridor = corridorAnchor.distanceKmTo(match.coordinate);
        if (distFromCorridor > MAX_CORRIDOR_OUTLIER_KM && addrType !== 'PointAddress') {
          corridorPenalty = 80;
        } else if (distFromCorridor > 4.0) {
          // Even PointAddress > 4 km from road/CEP corridor (e.g. highway km 20 vs #20 in town) is penalized
          corridorPenalty = 110;
        }
      }

      const rank =
        this.computeCandidateRank(
          candidate,
          addrType,
          score,
          wantsHouseNumber,
          expected.primaryNumber
        ) - corridorPenalty;
      if (rank < 0) continue;

      if (!best || rank > best.rank) {
        best = { match, rank };
      }
    }

    return best?.match ?? null;
  }

  private computeCandidateRank(
    candidate: ArcGisCandidate,
    addrType: string,
    score: number,
    wantsHouseNumber: boolean,
    expectedNumber: string
  ): number {
    const attrs = candidate.attributes ?? {};
    const candNumber = (attrs.AddNum ?? '').trim();

    if (HOUSE_LEVEL_TYPES.has(addrType)) {
      const exactNumberBonus =
        wantsHouseNumber && candNumber === expectedNumber ? 25 : 0;
      const rooftopBonus =
        addrType === 'PointAddress' || addrType === 'Subaddress' ? 12 : 0;
      return 200 + exactNumberBonus + rooftopBonus + score;
    }

    if (addrType === 'POI' && wantsHouseNumber && candNumber === expectedNumber) {
      return 225 + score;
    }

    if (STREET_LEVEL_TYPES.has(addrType)) {
      if (score < 84) return -1;
      return (wantsHouseNumber ? 90 : 180) + score;
    }

    if (addrType === 'PostalExt' || addrType === 'Postal') {
      if (wantsHouseNumber || score < 88) return -1;
      return 50 + score;
    }

    return score >= 92 ? 40 + score : -1;
  }

  private isBetterMatch(
    candidate: ArcGisGeocodeMatch | null,
    current: ArcGisGeocodeMatch | null,
    wantsHouseNumber: boolean
  ): boolean {
    if (!candidate) return false;
    if (!current) return true;

    const candIsHouse =
      HOUSE_LEVEL_TYPES.has(candidate.addrType) || candidate.addrType === 'POI';
    const currIsHouse =
      HOUSE_LEVEL_TYPES.has(current.addrType) || current.addrType === 'POI';

    if (wantsHouseNumber && candIsHouse && !currIsHouse) {
      return candidate.score >= 82;
    }

    return candidate.score > current.score;
  }

  private toGeocodeMatch(candidate: ArcGisCandidate): ArcGisGeocodeMatch | null {
    const lat = Number(candidate.location?.y);
    const lng = Number(candidate.location?.x);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const attrs = candidate.attributes ?? {};
    const number = (attrs.AddNum ?? '').trim();
    const stAddr = (attrs.StAddr ?? '').trim();
    let street = this.cleanReverseStreet(stAddr || attrs.StName || '', number);

    if (!street && attrs.Place_addr) {
      const parsedPlace = BrazilianAddressFormatter.parseAddress(attrs.Place_addr);
      street = parsedPlace.street;
    }

    const district = (attrs.Nbrhd || attrs.District || '').trim();
    const city = (attrs.City ?? '').trim();
    const state = (attrs.RegionAbbr ?? '').trim().toUpperCase();
    const postalDigits = (attrs.Postal ?? '').replace(/\D/g, '');
    const cep =
      postalDigits.length === 8
        ? BrazilianAddressFormatter.formatCep(postalDigits)
        : '';

    return {
      coordinate: new Coordinate(lat, lng),
      street,
      number,
      district,
      city,
      state,
      cep,
      addrType: attrs.Addr_type ?? '',
      score: candidate.score ?? 0,
    };
  }

  private cleanReverseStreet(rawStreet: string, number: string): string {
    let cleaned = rawStreet.trim();
    if (!cleaned) return '';

    cleaned = cleaned.replace(/\s+\d{1,5}\s*-\s*\d{1,5}$/, '').trim();
    if (number) {
      const escapedNum = number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cleaned = cleaned
        .replace(new RegExp(`[,\\s]+${escapedNum}$`, 'i'), '')
        .trim();
    }
    return cleaned;
  }
}
