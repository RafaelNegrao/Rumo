export interface ParsedBrazilianAddress {
  street: string;
  number: string;
  primaryNumber: string;
  district: string;
  city: string;
  state: string;
  cep: string;
  cepDigits: string;
  isCepOnly: boolean;
}

const CEP_PATTERN = /(?:^|\D)(\d{2}\.?\d{3}-?\d{3})(?:\D|$)/;
const TRAILING_CEP_CLEANUP = /,?\s*(?:CEP\s*:?\s*)?\d{2}\.?\d{3}-?\d{3}\b/gi;
const HOUSE_NUMBER_TOKEN = /^(?:n[º°.]?\s*)?(\d{1,5}[A-Za-z]?(?:\/\d{1,5}[A-Za-z]?)?|s\/n)$/i;
const LEADING_NUMBER_DIGITS = /^(\d{1,5})/;
const CITY_UF_DASH_PATTERN = /^(.+?)\s*-\s*([A-Za-z]{2})$/;
const CITY_UF_COMMA_OR_SLASH = /^(.+?)\s*[,/]\s*([A-Za-z]{2})$/;

const BRAZIL_STATE_TO_UF: Readonly<Record<string, string>> = {
  acre: 'AC',
  alagoas: 'AL',
  amapa: 'AP',
  amazonas: 'AM',
  bahia: 'BA',
  ceara: 'CE',
  'distrito federal': 'DF',
  'espirito santo': 'ES',
  goias: 'GO',
  maranhao: 'MA',
  'mato grosso': 'MT',
  'mato grosso do sul': 'MS',
  'minas gerais': 'MG',
  para: 'PA',
  paraiba: 'PB',
  parana: 'PR',
  pernambuco: 'PE',
  piaui: 'PI',
  'rio de janeiro': 'RJ',
  'rio grande do norte': 'RN',
  'rio grande do sul': 'RS',
  rondonia: 'RO',
  roraima: 'RR',
  'santa catarina': 'SC',
  'sao paulo': 'SP',
  sergipe: 'SE',
  tocantins: 'TO',
};

const STREET_STOPWORDS = new Set([
  'r',
  'rua',
  'av',
  'avenida',
  'estr',
  'estrada',
  'rod',
  'rodovia',
  'al',
  'alameda',
  'tv',
  'trav',
  'travessa',
  'pcy',
  'pc',
  'praca',
  'lg',
  'largo',
  'viela',
  'via',
  'dr',
  'doutor',
  'dra',
  'doutora',
  'prof',
  'professor',
  'profa',
  'professora',
  'ver',
  'vereador',
  'eng',
  'engenheiro',
  'gen',
  'general',
  'cel',
  'coronel',
  'cap',
  'capitao',
  'mal',
  'marechal',
  'dep',
  'deputado',
  'sen',
  'senador',
  'pres',
  'presidente',
  'pe',
  'padre',
  'dom',
  'sao',
  'santa',
  'santo',
  'de',
  'da',
  'do',
  'das',
  'dos',
  'e',
]);

export class BrazilianAddressFormatter {
  public static toStateUf(stateOrUf?: string): string {
    const raw = (stateOrUf ?? '').trim();
    if (!raw) return '';
    if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
    const key = this.normalizeForComparison(raw);
    return BRAZIL_STATE_TO_UF[key] ?? raw;
  }

  public static extractCoreStreetTokens(street: string): string[] {
    const normalized = this.normalizeForComparison(street);
    if (!normalized) return [];
    const tokens = normalized.split(' ').filter((token) => token.length > 1);
    const core = tokens.filter((token) => !STREET_STOPWORDS.has(token));
    return core.length > 0 ? core : tokens;
  }

  public static computeStreetSimilarity(
    streetA: string,
    streetB: string
  ): number {
    const tokensA = this.extractCoreStreetTokens(streetA);
    const tokensB = this.extractCoreStreetTokens(streetB);
    if (tokensA.length === 0 || tokensB.length === 0) return 0;

    let matches = 0;
    for (const tokenA of tokensA) {
      const matched = tokensB.some(
        (tokenB) =>
          tokenA === tokenB ||
          (tokenA.length >= 4 &&
            tokenB.length >= 4 &&
            (tokenA.startsWith(tokenB) ||
              tokenB.startsWith(tokenA) ||
              this.editDistanceLeqOne(tokenA, tokenB)))
      );
      if (matched) matches++;
    }

    return matches / Math.min(tokensA.length, tokensB.length);
  }

  public static citiesMatch(cityA: string, cityB: string): boolean {
    const normA = this.normalizeForComparison(cityA);
    const normB = this.normalizeForComparison(cityB);
    if (!normA || !normB) return true;
    return normA === normB || normA.includes(normB) || normB.includes(normA);
  }

  private static editDistanceLeqOne(a: string, b: string): boolean {
    if (Math.abs(a.length - b.length) > 1) return false;
    let diffs = 0;
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        i++;
        j++;
      } else {
        diffs++;
        if (diffs > 1) return false;
        if (a.length > b.length) i++;
        else if (b.length > a.length) j++;
        else {
          i++;
          j++;
        }
      }
    }
    return true;
  }
  public static parseAddress(
    rawInput: string,
    explicitNumber = ''
  ): ParsedBrazilianAddress {
    const trimmed = rawInput.trim();
    const cepDigits = this.extractCepDigits(trimmed);
    const cep = cepDigits ? this.formatCep(cepDigits) : '';

    const withoutCep = trimmed
      .replace(TRAILING_CEP_CLEANUP, '')
      .replace(/\bCEP\s*:?\s*/gi, '')
      .replace(/^[\s,-]+|[\s,-]+$/g, '')
      .trim();

    if (!withoutCep) {
      const cleanExplicit = this.cleanHouseNumber(explicitNumber);
      return {
        street: '',
        number: cleanExplicit,
        primaryNumber: this.extractPrimaryNumber(cleanExplicit),
        district: '',
        city: '',
        state: '',
        cep,
        cepDigits,
        isCepOnly: Boolean(cepDigits),
      };
    }

    const { headSegment, tailSegment } = this.splitStreetAndLocation(withoutCep);
    const headTokens = headSegment
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    const street = headTokens[0] ?? '';
    let detectedNumber = '';
    let remainingTokens: string[] = [];

    if (headTokens[1] && HOUSE_NUMBER_TOKEN.test(headTokens[1])) {
      detectedNumber = this.cleanHouseNumber(headTokens[1]);
      remainingTokens = headTokens.slice(2);
    } else {
      remainingTokens = headTokens.slice(1);
    }

    const locationTokens = [
      ...remainingTokens,
      ...(tailSegment
        ? tailSegment
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
        : []),
    ];

    const { district, city, state } = this.extractLocationParts(locationTokens);
    const finalNumber = this.cleanHouseNumber(explicitNumber) || detectedNumber;

    return {
      street,
      number: finalNumber,
      primaryNumber: this.extractPrimaryNumber(finalNumber),
      district,
      city,
      state,
      cep,
      cepDigits,
      isCepOnly: false,
    };
  }

  public static extractCepDigits(input: string): string {
    const match = input.match(CEP_PATTERN);
    if (!match) return '';
    const digits = match[1].replace(/\D/g, '');
    return digits.length === 8 ? digits : '';
  }

  public static formatCep(digitsOrCep: string): string {
    const digits = digitsOrCep.replace(/\D/g, '');
    if (digits.length !== 8) return digitsOrCep.trim();
    return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  }

  public static formatFullAddress(parts: {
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

    const cleanCity = parts.city?.trim() ?? '';
    const cleanState = parts.state?.trim().toUpperCase() ?? '';
    const cityAlreadyHasState =
      Boolean(cleanState) &&
      new RegExp(`-\\s*${cleanState}$`, 'i').test(cleanCity);

    const cityState = cityAlreadyHasState
      ? cleanCity
      : [cleanCity, cleanState].filter(Boolean).join(' - ');

    const formattedCep = parts.cep ? this.formatCep(parts.cep) : '';
    const locationTail = [parts.district?.trim(), cityState, formattedCep]
      .filter(Boolean)
      .join(', ');

    return [streetWithNumber, locationTail].filter(Boolean).join(' - ');
  }

  public static formatShortLabel(parts: {
    street?: string;
    number?: string;
    district?: string;
  }): string {
    const head = [parts.street?.trim(), parts.number?.trim()]
      .filter(Boolean)
      .join(', ');
    return [head, parts.district?.trim()].filter(Boolean).join(' - ');
  }

  public static normalizeForComparison(text: string): string {
    return text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  public static extractPrimaryNumber(numberValue: string): string {
    const match = numberValue.trim().match(LEADING_NUMBER_DIGITS);
    return match ? match[1] : '';
  }

  private static cleanHouseNumber(value: string): string {
    return value
      .trim()
      .replace(/^n[º°.]?\s*/i, '')
      .trim();
  }

  private static splitStreetAndLocation(withoutCep: string): {
    headSegment: string;
    tailSegment: string;
  } {
    const separator = ' - ';
    let searchFrom = 0;

    while (searchFrom < withoutCep.length) {
      const idx = withoutCep.indexOf(separator, searchFrom);
      if (idx === -1) break;

      const rightSide = withoutCep.slice(idx + separator.length).trim();
      const isStateOnlySuffix = /^[A-Za-z]{2}$/.test(rightSide);
      if (!isStateOnlySuffix) {
        return {
          headSegment: withoutCep.slice(0, idx).trim(),
          tailSegment: rightSide,
        };
      }
      searchFrom = idx + separator.length;
    }

    return { headSegment: withoutCep, tailSegment: '' };
  }

  private static extractLocationParts(tokens: string[]): {
    district: string;
    city: string;
    state: string;
  } {
    if (tokens.length === 0) {
      return { district: '', city: '', state: '' };
    }

    const working = [...tokens];
    let state = '';
    let city = '';

    const lastToken = working[working.length - 1] ?? '';
    if (/^[A-Za-z]{2}$/.test(lastToken) && working.length >= 2) {
      state = lastToken.toUpperCase();
      working.pop();
    }

    const cityCandidate = working.pop() ?? '';
    const dashMatch = cityCandidate.match(CITY_UF_DASH_PATTERN);
    const slashMatch = cityCandidate.match(CITY_UF_COMMA_OR_SLASH);

    if (dashMatch) {
      city = dashMatch[1].trim();
      state = state || dashMatch[2].toUpperCase();
    } else if (slashMatch) {
      city = slashMatch[1].trim();
      state = state || slashMatch[2].toUpperCase();
    } else {
      city = cityCandidate.trim();
    }

    const district = working.join(', ').trim();
    return { district, city, state };
  }
}
