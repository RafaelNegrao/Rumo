interface IbgeMunicipality {
  nome?: string;
  microrregiao?: {
    mesorregiao?: {
      UF?: {
        sigla?: string;
      };
    };
  };
  'regiao-imediata'?: {
    'regiao-intermediaria'?: {
      UF?: {
        sigla?: string;
      };
    };
  };
}

interface CityEntry {
  label: string;
  normalized: string;
}

const IBGE_CITIES_URL =
  'https://servicodados.ibge.gov.br/api/v1/localidades/municipios?orderBy=nome';

const FALLBACK_CITIES: ReadonlyArray<string> = [
  'São Paulo, SP',
  'Campinas, SP',
  'Santos, SP',
  'Sorocaba, SP',
  'Jundiaí, SP',
  'São José dos Campos, SP',
  'Ribeirão Preto, SP',
  'Bauru, SP',
  'Piracicaba, SP',
  'Guarulhos, SP',
  'Osasco, SP',
  'Santo André, SP',
  'São Bernardo do Campo, SP',
  'Praia Grande, SP',
  'Guarujá, SP',
  'São Vicente, SP',
  'Taubaté, SP',
  'São José do Rio Preto, SP',
  'Marília, SP',
  'Presidente Prudente, SP',
  'Rio de Janeiro, RJ',
  'Belo Horizonte, MG',
  'Curitiba, PR',
  'Porto Alegre, RS',
  'Florianópolis, SC',
  'Brasília, DF',
  'Goiânia, GO',
  'Salvador, BA',
  'Recife, PE',
  'Fortaleza, CE',
];

export class BrazilianCityCatalog {
  private entries: CityEntry[] | null = null;
  private loadingPromise: Promise<CityEntry[]> | null = null;

  public async search(query: string, limit = 8): Promise<string[]> {
    const normalizedQuery = this.normalize(query);
    const catalog = await this.loadCatalog();

    if (!normalizedQuery) {
      return FALLBACK_CITIES.slice(0, limit);
    }

    const prefixMatches: string[] = [];
    const substringMatches: string[] = [];

    for (const entry of catalog) {
      if (entry.normalized.startsWith(normalizedQuery)) {
        prefixMatches.push(entry.label);
        if (prefixMatches.length >= limit) break;
      } else if (
        substringMatches.length < limit &&
        entry.normalized.includes(normalizedQuery)
      ) {
        substringMatches.push(entry.label);
      }
    }

    return [...prefixMatches, ...substringMatches].slice(0, limit);
  }

  private async loadCatalog(): Promise<CityEntry[]> {
    if (this.entries) return this.entries;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = this.fetchIbgeCities()
      .then((loaded) => {
        this.entries = loaded;
        return loaded;
      })
      .catch(() => {
        this.entries = FALLBACK_CITIES.map((label) => ({
          label,
          normalized: this.normalize(label),
        }));
        return this.entries;
      })
      .finally(() => {
        this.loadingPromise = null;
      });

    return this.loadingPromise;
  }

  private async fetchIbgeCities(): Promise<CityEntry[]> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 3500);
    try {
      const response = await fetch(IBGE_CITIES_URL, {
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`IBGE HTTP ${response.status}`);
      }
      const raw = (await response.json()) as IbgeMunicipality[];
      const list: CityEntry[] = [];
      for (const item of raw) {
        const name = item.nome?.trim();
        const uf =
          item.microrregiao?.mesorregiao?.UF?.sigla ??
          item['regiao-imediata']?.['regiao-intermediaria']?.UF?.sigla ??
          '';
        if (!name || !uf) continue;
        const label = `${name}, ${uf}`;
        list.push({ label, normalized: this.normalize(label) });
      }
      return list.length > 0
        ? list
        : FALLBACK_CITIES.map((label) => ({
            label,
            normalized: this.normalize(label),
          }));
    } finally {
      window.clearTimeout(timeout);
    }
  }

  private normalize(value: string): string {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[,/-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
