import {
  GeocodingResult,
  GeocodingSuggestion,
  IGeocoder,
} from '../../domain/interfaces/IGeocoder';
import { Coordinate } from '../../domain/models/Coordinate';
import { ArcGisAddressClient } from './ArcGisAddressClient';
import {
  BrazilianAddressFormatter,
  ParsedBrazilianAddress,
} from './BrazilianAddressFormatter';
import { PhotonAddressClient } from './PhotonAddressClient';
import { PostalCepClient, PostalCepInfo } from './PostalCepClient';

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

const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';

export class NominatimGeocoder implements IGeocoder {
  private readonly cepClient = new PostalCepClient();
  private readonly photonClient = new PhotonAddressClient();
  private readonly arcGisClient = new ArcGisAddressClient();

  public async search(
    query: string,
    streetNumber?: string
  ): Promise<GeocodingResult | null> {
    const trimmed = query.trim();
    if (!trimmed) return null;

    const parsed = BrazilianAddressFormatter.parseAddress(trimmed, streetNumber);
    if (parsed.isCepOnly) {
      return this.resolveCepOnlyQuery(parsed);
    }

    return this.resolveAddressQuery(parsed, trimmed);
  }

  public async suggest(query: string): Promise<GeocodingSuggestion[]> {
    const trimmed = query.trim();
    if (trimmed.length < 3) return [];

    const cepDigits = BrazilianAddressFormatter.extractCepDigits(trimmed);
    if (cepDigits && trimmed.replace(/[\d.\-\s]/g, '').length === 0) {
      const cepInfo = await this.cepClient.lookup(cepDigits);
      if (!cepInfo) return [];
      const fullAddress = BrazilianAddressFormatter.formatFullAddress({
        street: cepInfo.street,
        district: cepInfo.district,
        city: cepInfo.city,
        state: cepInfo.state,
        cep: cepInfo.cep,
      });
      return [
        {
          label: cepInfo.street || `CEP ${cepInfo.cep}`,
          subtitle: [
            cepInfo.district,
            [cepInfo.city, cepInfo.state].filter(Boolean).join(' - '),
            cepInfo.cep,
          ]
            .filter(Boolean)
            .join(', '),
          fullAddress,
          coordinate: cepInfo.anchorCoordinate ?? undefined,
        },
      ];
    }

    const [photonSuggestions, arcGisSuggestions] = await Promise.all([
      this.photonClient.suggest(trimmed),
      this.arcGisClient.suggest(trimmed),
    ]);

    const merged: GeocodingSuggestion[] = [];
    const seen = new Set<string>();

    for (const item of [...photonSuggestions, ...arcGisSuggestions]) {
      const key = BrazilianAddressFormatter.normalizeForComparison(
        item.fullAddress
      );
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
      if (merged.length >= 6) break;
    }

    return merged;
  }

  public async resolveSuggestion(
    suggestion: GeocodingSuggestion
  ): Promise<GeocodingResult | null> {
    if (suggestion.coordinate) {
      return {
        label: suggestion.label,
        fullAddress: suggestion.fullAddress,
        coordinate: suggestion.coordinate,
      };
    }

    if (suggestion.magicKey) {
      const resolved = await this.arcGisClient.resolveSuggestion(
        suggestion.fullAddress,
        suggestion.magicKey
      );
      if (resolved) {
        const fullAddress =
          BrazilianAddressFormatter.formatFullAddress({
            street: resolved.street,
            number: resolved.number,
            district: resolved.district,
            city: resolved.city,
            state: resolved.state,
            cep: resolved.cep,
          }) || suggestion.fullAddress;

        return {
          label:
            BrazilianAddressFormatter.formatShortLabel({
              street: resolved.street,
              number: resolved.number,
              district: resolved.district,
            }) || suggestion.label,
          fullAddress,
          coordinate: resolved.coordinate,
        };
      }
    }

    return this.search(suggestion.fullAddress);
  }

  public async reverse(coordinate: Coordinate): Promise<GeocodingResult | null> {
    // Tier 1: Surveyed building rooftop within 65m (exact physical house number & street)
    const [photonRooftop, arcGisMatch] = await Promise.all([
      this.photonClient.reverseRooftop(coordinate),
      this.arcGisClient.reverse(coordinate),
    ]);

    if (photonRooftop) {
      let cep = photonRooftop.cep || arcGisMatch?.cep || '';
      let district = photonRooftop.district || arcGisMatch?.district || '';
      let city = photonRooftop.city || arcGisMatch?.city || '';
      let state = photonRooftop.state || arcGisMatch?.state || '';

      if (cep && !district) {
        const cepInfo = await this.cepClient.lookup(cep);
        if (cepInfo) {
          district = district || cepInfo.district;
          city = city || cepInfo.city;
          state = state || cepInfo.state;
        }
      }

      const fullAddress = BrazilianAddressFormatter.formatFullAddress({
        street: photonRooftop.street,
        number: photonRooftop.number,
        district,
        city,
        state,
        cep,
      });

      return {
        label:
          BrazilianAddressFormatter.formatShortLabel({
            street: photonRooftop.street,
            number: photonRooftop.number,
            district,
          }) || photonRooftop.street,
        fullAddress: fullAddress || photonRooftop.street,
        coordinate,
      };
    }

    // Tier 2: Interpolated street segment + official Correios CEP enrichment
    if (arcGisMatch) {
      let district = arcGisMatch.district;
      let street = arcGisMatch.street;

      if (arcGisMatch.cep) {
        const cepInfo = await this.cepClient.lookup(arcGisMatch.cep);
        if (cepInfo) {
          district = cepInfo.district || district;
          // Keep ArcGIS street unless empty, or use ViaCEP canonical spelling if same street
          if (
            !street ||
            (cepInfo.street &&
              BrazilianAddressFormatter.computeStreetSimilarity(
                street,
                cepInfo.street
              ) >= 0.5)
          ) {
            street = cepInfo.street || street;
          }
        }
      }

      const fullAddress = BrazilianAddressFormatter.formatFullAddress({
        street,
        number: arcGisMatch.number,
        district,
        city: arcGisMatch.city,
        state: arcGisMatch.state,
        cep: arcGisMatch.cep,
      });

      return {
        label:
          BrazilianAddressFormatter.formatShortLabel({
            street,
            number: arcGisMatch.number,
            district,
          }) || street,
        fullAddress: fullAddress || street,
        coordinate,
      };
    }

    return this.reverseWithNominatim(coordinate);
  }

  private async resolveCepOnlyQuery(
    parsed: ParsedBrazilianAddress
  ): Promise<GeocodingResult | null> {
    const cepInfo = await this.cepClient.lookup(parsed.cepDigits);
    if (!cepInfo) {
      return this.searchWithNominatimFreeText(
        `${parsed.cep}, Brasil`,
        parsed.number
      );
    }

    const enriched: ParsedBrazilianAddress = {
      street: cepInfo.street,
      number: parsed.number,
      primaryNumber: parsed.primaryNumber,
      district: cepInfo.district,
      city: cepInfo.city,
      state: cepInfo.state,
      cep: cepInfo.cep,
      cepDigits: parsed.cepDigits,
      isCepOnly: false,
    };

    const fullAddress = BrazilianAddressFormatter.formatFullAddress(enriched);
    const label =
      BrazilianAddressFormatter.formatShortLabel(enriched) ||
      cepInfo.district ||
      cepInfo.city;

    const coordinate = await this.resolveBestCoordinate(
      enriched,
      cepInfo.anchorCoordinate
    );

    if (coordinate) {
      return { label, fullAddress, coordinate };
    }

    return null;
  }

  private async resolveAddressQuery(
    parsed: ParsedBrazilianAddress,
    rawQuery: string
  ): Promise<GeocodingResult | null> {
    let cepInfo: PostalCepInfo | null = null;
    if (parsed.cepDigits) {
      cepInfo = await this.cepClient.lookup(parsed.cepDigits);
    }

    // Check if the user edited the street to something unrelated to the CEP in the form:
    // If so, ignore the stale CEP instead of letting it pull the pin to the old neighborhood!
    const cepMatchesTypedStreet =
      !parsed.street ||
      !cepInfo?.street ||
      BrazilianAddressFormatter.computeStreetSimilarity(
        parsed.street,
        cepInfo.street
      ) >= 0.45;

    const validCep = cepMatchesTypedStreet ? parsed.cep || cepInfo?.cep || '' : '';
    const validCepDigits = cepMatchesTypedStreet ? parsed.cepDigits : '';
    const validAnchor = cepMatchesTypedStreet
      ? cepInfo?.anchorCoordinate ?? null
      : null;

    const enriched: ParsedBrazilianAddress = {
      street: parsed.street || cepInfo?.street || '',
      number: parsed.number,
      primaryNumber: parsed.primaryNumber,
      district:
        parsed.district || (cepMatchesTypedStreet ? cepInfo?.district ?? '' : ''),
      city: parsed.city || cepInfo?.city || '',
      state: parsed.state || cepInfo?.state || '',
      cep: validCep,
      cepDigits: validCepDigits,
      isCepOnly: false,
    };

    // Run Tier 1 (Surveyed OSM/Photon Rooftop) and Tier 2 (Corridor-Biased ArcGIS) in parallel for fast response
    const [photonResult, initialArcGisMatch] = await Promise.all([
      this.photonClient.searchRooftopAndRoadAnchor(enriched),
      this.arcGisClient.geocode(enriched, validAnchor),
    ]);

    if (photonResult.rooftopCoordinate) {
      const street = enriched.street || photonResult.street;
      const number = enriched.number || photonResult.number;
      const district = enriched.district || photonResult.district;
      const city = enriched.city || photonResult.city;
      const state = enriched.state || photonResult.state;
      const cep = enriched.cep || photonResult.cep;

      const fullAddress =
        BrazilianAddressFormatter.formatFullAddress({
          street,
          number,
          district,
          city,
          state,
          cep,
        }) || rawQuery;

      const label =
        BrazilianAddressFormatter.formatShortLabel({
          street,
          number,
          district,
        }) || street;

      return {
        label,
        fullAddress,
        coordinate: photonResult.rooftopCoordinate,
      };
    }

    // Re-evaluate ArcGIS with road geometry corridor anchor only if initial match was an outlier > 3.2 km from road
    let arcGisMatch = initialArcGisMatch;
    if (
      photonResult.roadAnchorCoordinate &&
      arcGisMatch &&
      photonResult.roadAnchorCoordinate.distanceKmTo(arcGisMatch.coordinate) > 3.2
    ) {
      arcGisMatch =
        (await this.arcGisClient.geocode(
          enriched,
          photonResult.roadAnchorCoordinate
        )) ?? arcGisMatch;
    }

    if (arcGisMatch) {
      const street = enriched.street || arcGisMatch.street;
      const number = enriched.number || arcGisMatch.number;
      const district = enriched.district || arcGisMatch.district;
      const city = enriched.city || arcGisMatch.city;
      const state = enriched.state || arcGisMatch.state;
      const cep = enriched.cep || arcGisMatch.cep;

      const fullAddress =
        BrazilianAddressFormatter.formatFullAddress({
          street,
          number,
          district,
          city,
          state,
          cep,
        }) || rawQuery;

      const label =
        BrazilianAddressFormatter.formatShortLabel({
          street,
          number,
          district,
        }) || street;

      return {
        label,
        fullAddress,
        coordinate: arcGisMatch.coordinate,
      };
    }

    // Tier 3: Road anchor or Enriched OSM Nominatim
    const fallbackCoord =
      photonResult.roadAnchorCoordinate ??
      (await this.resolveNominatimCoordinate(enriched)) ??
      validAnchor;

    if (fallbackCoord) {
      const fullAddress =
        BrazilianAddressFormatter.formatFullAddress(enriched) || rawQuery;
      const label =
        BrazilianAddressFormatter.formatShortLabel(enriched) ||
        enriched.street ||
        rawQuery;
      return {
        label,
        fullAddress,
        coordinate: fallbackCoord,
      };
    }

    return this.searchWithNominatimFreeText(rawQuery, enriched.number);
  }

  private async resolveBestCoordinate(
    parts: ParsedBrazilianAddress,
    cepAnchor: Coordinate | null
  ): Promise<Coordinate | null> {
    const [photonResult, arcGisMatch] = await Promise.all([
      this.photonClient.searchRooftopAndRoadAnchor(parts),
      this.arcGisClient.geocode(parts, cepAnchor),
    ]);
    if (photonResult.rooftopCoordinate) {
      return photonResult.rooftopCoordinate;
    }
    if (arcGisMatch) {
      return arcGisMatch.coordinate;
    }

    return (
      photonResult.roadAnchorCoordinate ??
      (await this.resolveNominatimCoordinate(parts)) ??
      cepAnchor
    );
  }

  private async resolveNominatimCoordinate(
    parts: ParsedBrazilianAddress
  ): Promise<Coordinate | null> {
    const queries = [
      parts.street && parts.city
        ? [
            parts.street,
            parts.primaryNumber || parts.number,
            parts.district,
            `${parts.city}${parts.state ? ` - ${parts.state}` : ''}`,
            'Brasil',
          ]
            .filter(Boolean)
            .join(', ')
        : '',
      parts.street && parts.city
        ? `${parts.street}, ${parts.city}${parts.state ? ` - ${parts.state}` : ''}, Brasil`
        : '',
      parts.district && parts.city
        ? `${parts.district}, ${parts.city}${parts.state ? ` - ${parts.state}` : ''}, Brasil`
        : '',
    ].filter(Boolean);

    for (const candidate of queries) {
      const found = await this.queryNominatim(candidate);
      if (found) return found.coordinate;
    }
    return null;
  }

  private async searchWithNominatimFreeText(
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

    const fullAddress = BrazilianAddressFormatter.formatFullAddress({
      street,
      number: resolvedNumber,
      district,
      city,
      state,
      cep,
    });

    return {
      label:
        BrazilianAddressFormatter.formatShortLabel({
          street,
          number: resolvedNumber,
          district,
        }) || found.shortLabel,
      fullAddress: fullAddress || found.item.display_name,
      coordinate: found.coordinate,
    };
  }

  private async reverseWithNominatim(
    coordinate: Coordinate
  ): Promise<GeocodingResult | null> {
    const params = new URLSearchParams({
      lat: String(coordinate.lat),
      lon: String(coordinate.lng),
      format: 'json',
      addressdetails: '1',
      zoom: '18',
    });

    try {
      const response = await fetch(
        `${NOMINATIM_REVERSE_URL}?${params.toString()}`,
        {
          headers: {
            Accept: 'application/json',
            'Accept-Language': 'pt-BR,pt;q=0.9',
          },
        }
      );
      if (!response.ok) return null;

      const item = (await response.json()) as NominatimItem;
      if (!item || !item.display_name) return null;

      const addr = item.address;
      const street =
        addr?.road ??
        addr?.pedestrian ??
        item.display_name.split(',')[0]?.trim() ??
        '';
      const number = addr?.house_number ?? '';
      const district = addr?.suburb ?? addr?.neighbourhood ?? addr?.quarter;
      const city =
        addr?.city ?? addr?.town ?? addr?.municipality ?? addr?.village;
      const state = this.extractStateUf(addr);
      const cep = addr?.postcode;

      const fullAddress = BrazilianAddressFormatter.formatFullAddress({
        street,
        number,
        district,
        city,
        state,
        cep,
      });

      return {
        label:
          BrazilianAddressFormatter.formatShortLabel({
            street,
            number,
            district,
          }) || street,
        fullAddress: fullAddress || item.display_name,
        coordinate,
      };
    } catch {
      return null;
    }
  }

  private async queryNominatim(
    query: string
  ): Promise<{
    item: NominatimItem;
    shortLabel: string;
    coordinate: Coordinate;
  } | null> {
    const params = new URLSearchParams({
      q: query,
      format: 'json',
      addressdetails: '1',
      limit: '1',
      countrycodes: 'br',
    });

    try {
      const response = await fetch(
        `${NOMINATIM_SEARCH_URL}?${params.toString()}`,
        {
          headers: {
            Accept: 'application/json',
            'Accept-Language': 'pt-BR,pt;q=0.9',
          },
        }
      );

      if (!response.ok) return null;

      const results = (await response.json()) as NominatimItem[];
      const match = results[0];
      if (!match) return null;

      return {
        item: match,
        shortLabel: match.display_name
          .split(',')
          .slice(0, 2)
          .map((part) => part.trim())
          .join(', '),
        coordinate: new Coordinate(Number(match.lat), Number(match.lon)),
      };
    } catch {
      return null;
    }
  }

  private extractStateUf(addr?: NominatimAddress): string | undefined {
    const iso = addr?.['ISO3166-2-lvl4'];
    if (iso?.startsWith('BR-')) return iso.slice(3);
    return BrazilianAddressFormatter.toStateUf(addr?.state);
  }
}
