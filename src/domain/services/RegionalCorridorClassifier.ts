export type CorridorId =
  | 'capital-sp'
  | 'grande-sp-abc'
  | 'grande-sp-alto-tiete'
  | 'grande-sp-oeste'
  | 'litoral-sul'
  | 'litoral-norte'
  | 'vale-do-paraiba'
  | 'corredor-fernao-dias'
  | 'corredor-anhanguera-campinas'
  | 'corredor-castelo-sorocaba'
  | `sector-${number}`;

export type MacroRegionGroup =
  | 'metro'
  | 'litoral-sul'
  | 'litoral-norte'
  | 'vale-paraiba'
  | 'fernao-dias'
  | 'campinas-noroeste'
  | 'sorocaba-oeste'
  | 'dynamic-regional';

export interface StoreCorridorProfile {
  readonly corridorId: CorridorId;
  readonly macroGroup: MacroRegionGroup;
  readonly regionLabel: string;
  readonly distanceFromDepotKm: number;
  readonly bearingDeg: number;
}

interface CityCorridorRule {
  readonly corridorId: CorridorId;
  readonly macroGroup: MacroRegionGroup;
  readonly label: string;
  readonly keywords: ReadonlyArray<string>;
}

const SP_CORRIDOR_RULES: ReadonlyArray<CityCorridorRule> = [
  {
    corridorId: 'litoral-norte',
    macroGroup: 'litoral-norte',
    label: 'Litoral Norte',
    keywords: [
      'ubatuba',
      'caraguatatuba',
      'sao sebastiao',
      'ilhabela',
      'maresias',
      'boiçucanga',
      'boicucanga',
      'juquehy',
    ],
  },
  {
    corridorId: 'litoral-sul',
    macroGroup: 'litoral-sul',
    label: 'Baixada Santista / Litoral Sul',
    keywords: [
      'santos',
      'sao vicente',
      'praia grande',
      'guaruja',
      'cubatao',
      'bertioga',
      'mongagua',
      'itanhaem',
      'peruibe',
      'registro',
      'iguape',
    ],
  },
  {
    corridorId: 'vale-do-paraiba',
    macroGroup: 'vale-paraiba',
    label: 'Vale do Paraíba (Dutra)',
    keywords: [
      'jacarei',
      'sao jose dos campos',
      'cacapava',
      'taubate',
      'pindamonhangaba',
      'guaratingueta',
      'lorena',
      'aparecida',
      'cruzeiro',
      'campos do jordao',
      'tremembe',
      'cachoeira paulista',
    ],
  },
  {
    corridorId: 'corredor-fernao-dias',
    macroGroup: 'fernao-dias',
    label: 'Bragança / Atibaia (Fernão Dias)',
    keywords: [
      'mairipora',
      'atibaia',
      'braganca paulista',
      'bom jesus dos perdoes',
      'nazare paulista',
      'piracaia',
      'joanopolis',
      'extrema',
      'socorro',
      'amparo',
    ],
  },
  {
    corridorId: 'corredor-anhanguera-campinas',
    macroGroup: 'campinas-noroeste',
    label: 'Jundiaí / Campinas / Interior (Anhanguera-Bandeirantes)',
    keywords: [
      'caieiras',
      'franco da rocha',
      'francisco morato',
      'cajamar',
      'jundiai',
      'varzea paulista',
      'campo limpo paulista',
      'jarinu',
      'itupeva',
      'louveira',
      'vinhedo',
      'valinhos',
      'itatiba',
      'campinas',
      'hortolandia',
      'sumare',
      'paulinia',
      'indaiatuba',
      'americana',
      'santa barbara',
      'nova odessa',
      'monte mor',
      'capivari',
      'piracicaba',
      'limeira',
      'rio claro',
      'araras',
      'leme',
      'mogi mirim',
      'mogi guacu',
      'sao carlos',
      'araraquara',
      'ribeirao preto',
      'sao jose do rio preto',
      'rio preto',
      'catanduva',
      'barretos',
      'jaboticabal',
      'sertãozinho',
      'sertaozinho',
      'franca',
      'sao joao da boa vista',
    ],
  },
  {
    corridorId: 'corredor-castelo-sorocaba',
    macroGroup: 'sorocaba-oeste',
    label: 'Sorocaba / Itu (Castelo-Raposo)',
    keywords: [
      'aracariguama',
      'sao roque',
      'mairinque',
      'aluminio',
      'itu',
      'salto',
      'porto feliz',
      'cabreuva',
      'sorocaba',
      'votorantim',
      'boituva',
      'tatui',
      'itapetininga',
      'botucatu',
      'avare',
      'bauru',
      'marilia',
      'presidente prudente',
    ],
  },
  {
    corridorId: 'grande-sp-abc',
    macroGroup: 'metro',
    label: 'Grande SP (ABC)',
    keywords: [
      'santo andre',
      'sao bernardo do campo',
      'sao caetano do sul',
      'diadema',
      'maua',
      'ribeirao pires',
      'rio grande da serra',
    ],
  },
  {
    corridorId: 'grande-sp-alto-tiete',
    macroGroup: 'metro',
    label: 'Grande SP (Guarulhos / Alto Tietê)',
    keywords: [
      'guarulhos',
      'aruja',
      'santa isabel',
      'itaquaquecetuba',
      'suzano',
      'poa',
      'ferraz de vasconcelos',
      'mogi das cruzes',
      'salesopolis',
      'biritiba',
    ],
  },
  {
    corridorId: 'grande-sp-oeste',
    macroGroup: 'metro',
    label: 'Grande SP (Oeste)',
    keywords: [
      'osasco',
      'carapicuiba',
      'barueri',
      'alphaville',
      'santana de parnaiba',
      'jandira',
      'itapevi',
      'cotia',
      'vargem grande paulista',
      'taboao da serra',
      'embu das artes',
      'embu-guacu',
      'itapecerica da serra',
    ],
  },
  {
    corridorId: 'capital-sp',
    macroGroup: 'metro',
    label: 'São Paulo Capital',
    keywords: ['sao paulo'],
  },
];

export class RegionalCorridorClassifier {
  public classify(
    item: { name: string; address: string; lat: number; lng: number },
    depot: { lat: number; lng: number }
  ): StoreCorridorProfile {
    const distanceFromDepotKm = this.haversineKm(
      depot.lat,
      depot.lng,
      item.lat,
      item.lng
    );
    const bearingDeg = this.computeBearingDeg(
      depot.lat,
      depot.lng,
      item.lat,
      item.lng
    );

    const extractedCity = this.extractCityFromAddress(item.address);
    if (extractedCity) {
      for (const rule of SP_CORRIDOR_RULES) {
        if (this.matchesAnyKeyword(extractedCity, rule.keywords)) {
          return {
            corridorId: rule.corridorId,
            macroGroup: rule.macroGroup,
            regionLabel: rule.label,
            distanceFromDepotKm,
            bearingDeg,
          };
        }
      }
    }

    // Coordinate classification for São Paulo state (immune to street names like "Alameda Santos" or "Estrada de Cabreúva")
    if (
      item.lat >= -25.2 &&
      item.lat <= -20.0 &&
      item.lng >= -53.2 &&
      item.lng <= -44.1
    ) {
      const coordFallback = this.classifySpByCoordinates(
        item.lat,
        item.lng,
        distanceFromDepotKm
      );
      if (coordFallback) {
        return {
          ...coordFallback,
          distanceFromDepotKm,
          bearingDeg,
        };
      }
    }

    // Secondary name fallback only when city pattern and coordinates didn't resolve
    const normalizedName = this.normalizeText(item.name);
    for (const rule of SP_CORRIDOR_RULES) {
      if (this.matchesAnyKeyword(normalizedName, rule.keywords)) {
        return {
          corridorId: rule.corridorId,
          macroGroup: rule.macroGroup,
          regionLabel: rule.label,
          distanceFromDepotKm,
          bearingDeg,
        };
      }
    }

    // Universal fallback for any depot city in Brazil/world: metro ring + 8 angular corridors
    if (distanceFromDepotKm <= 28) {
      return {
        corridorId: 'capital-sp',
        macroGroup: 'metro',
        regionLabel: 'Região Metropolitana Central',
        distanceFromDepotKm,
        bearingDeg,
      };
    }

    const sectorIdx = Math.floor(((bearingDeg + 22.5) % 360) / 45);
    return {
      corridorId: `sector-${sectorIdx}`,
      macroGroup: 'dynamic-regional',
      regionLabel: `Corredor Regional ${sectorIdx + 1}`,
      distanceFromDepotKm,
      bearingDeg,
    };
  }

  /**
   * Computes a domain penalty (in km-equivalent cost units) against placing two deliveries
   * on the same truck when they belong to incompatible geographic regions or highway corridors.
   */
  public computePairIncompatibilityPenalty(
    a: StoreCorridorProfile,
    b: StoreCorridorProfile,
    roadLegKm: number
  ): number {
    // Same exact corridor
    if (a.corridorId === b.corridorId) {
      if (a.macroGroup === 'metro') {
        return roadLegKm > 38 ? (roadLegKm - 38) * 1.4 : 0;
      }
      return roadLegKm > 75 ? (roadLegKm - 75) * 1.5 : 0;
    }

    // Both inside Greater Metropolitan SP
    if (a.macroGroup === 'metro' && b.macroGroup === 'metro') {
      return 16 + Math.max(0, roadLegKm - 30) * 1.2;
    }

    const isCoastA =
      a.macroGroup === 'litoral-norte' || a.macroGroup === 'litoral-sul';
    const isCoastB =
      b.macroGroup === 'litoral-norte' || b.macroGroup === 'litoral-sul';

    // Litoral Norte <-> Litoral Sul (different coastal highways)
    if (isCoastA && isCoastB) {
      return 270;
    }

    // Litoral <-> Interior / Vale do Paraíba (Serra barrier: NEVER mix Campinas/Taubaté with Ubatuba/Santos)
    if (isCoastA !== isCoastB) {
      const other = isCoastA ? b : a;
      if (other.macroGroup === 'metro') {
        const angDiff = this.angularDifferenceDeg(a.bearingDeg, b.bearingDeg);
        // Gateway cities on Southeast/East (ABC / Mogi) are much better buffers than West/North metro
        return angDiff <= 45 ? 125 : 250;
      }
      return 560;
    }

    // Metro <-> Interior / Vale highway corridor
    if (a.macroGroup === 'metro' || b.macroGroup === 'metro') {
      const angDiff = this.angularDifferenceDeg(a.bearingDeg, b.bearingDeg);
      // Allow gateway city along exact same highway exit when vehicles are scarce, penalize cross-city
      return angDiff <= 28 ? 115 : 240;
    }

    // Two different Interior / Regional highway corridors (e.g. Bragança/Fernão Dias vs Taubaté/Dutra, Campinas vs Sorocaba)
    const angDiff = this.angularDifferenceDeg(a.bearingDeg, b.bearingDeg);
    const angularPenalty = angDiff * 2.4;
    const baseCrossCorridor =
      (a.macroGroup === 'vale-paraiba' && b.macroGroup === 'fernao-dias') ||
      (a.macroGroup === 'fernao-dias' && b.macroGroup === 'vale-paraiba')
        ? 320
        : 250;

    return baseCrossCorridor + angularPenalty + Math.max(0, roadLegKm - 45) * 1.5;
  }

  private classifySpByCoordinates(
    lat: number,
    lng: number,
    distFromDepotKm: number
  ): {
    corridorId: CorridorId;
    macroGroup: MacroRegionGroup;
    regionLabel: string;
  } | null {
    // Litoral Norte (east of Serra do Mar, south of -23.30)
    if (lat <= -23.32 && lng >= -45.88 && lat <= -23.45 + (lng + 45.88) * 0.45) {
      return {
        corridorId: 'litoral-norte',
        macroGroup: 'litoral-norte',
        regionLabel: 'Litoral Norte',
      };
    }

    // Baixada Santista / Litoral Sul
    if (lat <= -23.86 && lng >= -47.05 && lng <= -45.88) {
      return {
        corridorId: 'litoral-sul',
        macroGroup: 'litoral-sul',
        regionLabel: 'Baixada Santista / Litoral Sul',
      };
    }

    if (distFromDepotKm <= 30) {
      return {
        corridorId: 'capital-sp',
        macroGroup: 'metro',
        regionLabel: 'Grande São Paulo',
      };
    }

    // Vale do Paraíba
    if (lng >= -46.12 && lat >= -23.45 && lat <= -22.4) {
      return {
        corridorId: 'vale-do-paraiba',
        macroGroup: 'vale-paraiba',
        regionLabel: 'Vale do Paraíba (Dutra)',
      };
    }

    // Fernão Dias (Atibaia / Bragança)
    if (lng >= -46.72 && lng < -46.12 && lat > -23.3) {
      return {
        corridorId: 'corredor-fernao-dias',
        macroGroup: 'fernao-dias',
        regionLabel: 'Bragança / Atibaia (Fernão Dias)',
      };
    }

    // Sorocaba / Castelo / Raposo
    if (lng < -47.0 && lat <= -23.22) {
      return {
        corridorId: 'corredor-castelo-sorocaba',
        macroGroup: 'sorocaba-oeste',
        regionLabel: 'Sorocaba / Itu (Castelo-Raposo)',
      };
    }

    // Campinas / Jundiaí / Interior Noroeste
    if (lng < -46.72 && lat > -23.25) {
      return {
        corridorId: 'corredor-anhanguera-campinas',
        macroGroup: 'campinas-noroeste',
        regionLabel: 'Jundiaí / Campinas / Interior',
      };
    }

    return null;
  }

  private extractCityFromAddress(address: string): string | null {
    const normalized = this.normalizeText(address);
    // Matches "... - Bairro, Cidade - SP" or "..., Cidade - SP" or "Cidade / SP"
    const match = normalized.match(
      /(?:,|-)\s*([a-z0-9\s']+?)\s*(?:-\s*[a-z]{2}|\/[a-z]{2})(?:,|\s|$)/
    );
    if (match?.[1]) {
      return match[1].trim();
    }
    return null;
  }

  private matchesAnyKeyword(
    normalizedText: string,
    keywords: ReadonlyArray<string>
  ): boolean {
    for (const kw of keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`);
      if (regex.test(normalizedText)) {
        return true;
      }
    }
    return false;
  }

  private normalizeText(value: string): string {
    return value
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  private angularDifferenceDeg(a: number, b: number): number {
    const diff = Math.abs(a - b) % 360;
    return diff > 180 ? 360 - diff : diff;
  }

  private computeBearingDeg(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number
  ): number {
    const toRad = Math.PI / 180;
    const dLng = (lng2 - lng1) * toRad;
    const p1 = lat1 * toRad;
    const p2 = lat2 * toRad;
    const y = Math.sin(dLng) * Math.cos(p2);
    const x =
      Math.cos(p1) * Math.sin(p2) -
      Math.sin(p1) * Math.cos(p2) * Math.cos(dLng);
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  private haversineKm(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number
  ): number {
    const R = 6371;
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLng = (lng2 - lng1) * toRad;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * toRad) *
        Math.cos(lat2 * toRad) *
        Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
}
