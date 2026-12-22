export interface AppMetadata {
  readonly name: string;
  readonly version: string;
  readonly tagline: string;
  readonly description: string;
  readonly platform: string;
  readonly routingEngine: string;
  readonly mapsEngine: string;
}

export const APP_INFO: AppMetadata = {
  name: 'Rumo',
  version: '0.1.0',
  tagline: 'Planejamento e otimização inteligente de rotas de entrega',
  description:
    'Organize motoristas, cargas e janelas de recebimento em uma matriz visual com cálculo de trajeto, semáforos, trânsito, estimativa de diesel e otimização assistida por IA.',
  platform: 'Tauri Desktop · TypeScript',
  routingEngine: 'OSRM + Gemini IA',
  mapsEngine: 'MapLibre GL · OpenFreeMap',
};
