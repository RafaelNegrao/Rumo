import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { IGeocoder } from '../domain/interfaces/IGeocoder';
import { IKeyValueStore } from '../domain/interfaces/IKeyValueStore';
import { IRepository } from '../domain/interfaces/IRepository';
import { AiProviderType, AppSettings } from '../domain/models/AppSettings';
import { Coordinate } from '../domain/models/Coordinate';
import { OriginLocation } from '../domain/models/OriginLocation';
import { Waypoint } from '../domain/models/Waypoint';
import { BrazilianAddressFormatter } from '../infrastructure/geocoding/BrazilianAddressFormatter';

const DEFAULT_DEPARTURE_STATE_KEY = 'default-departure-time';
const DEFAULT_MAP_CITY_STATE_KEY = 'default-map-city';
const AI_PROVIDER_STATE_KEY = 'ai-provider-config';

interface SavedMapCityState {
  city: string;
  lat: number;
  lng: number;
}

interface SavedAiConfigState {
  provider: AiProviderType;
  model: string;
  apiKey: string;
}

interface HqPreviewSnapshot {
  cacheKey: string;
  label: string;
  fullAddress: string;
  coordinate: Coordinate;
}

export class SettingsController {
  private settings: AppSettings;
  private lastPreview: HqPreviewSnapshot | null = null;
  private isSettingsTabActive = false;
  private previewRequestId = 0;

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly repository: IRepository<AppSettings>,
    private readonly geocoder: IGeocoder,
    private readonly stateStore: IKeyValueStore
  ) {
    const stored = this.repository.getAll();
    let hydrated = stored[0] ?? AppSettings.createDefault();
    const savedDeparture = this.stateStore.get<string>(DEFAULT_DEPARTURE_STATE_KEY);
    if (savedDeparture) {
      hydrated = hydrated.withDepartureTime(savedDeparture);
    }
    const savedMapCity = this.stateStore.get<SavedMapCityState>(
      DEFAULT_MAP_CITY_STATE_KEY
    );
    if (
      savedMapCity &&
      typeof savedMapCity.city === 'string' &&
      typeof savedMapCity.lat === 'number' &&
      typeof savedMapCity.lng === 'number'
    ) {
      hydrated = hydrated.withDefaultMapCity(
        savedMapCity.city,
        new Coordinate(savedMapCity.lat, savedMapCity.lng)
      );
    }
    const savedAi = this.stateStore.get<SavedAiConfigState>(AI_PROVIDER_STATE_KEY);
    if (savedAi && savedAi.provider) {
      hydrated = hydrated.withAiConfig(
        savedAi.provider,
        savedAi.model ?? '',
        savedAi.apiKey ?? ''
      );
    }
    this.settings = hydrated;
    this.registerEventListeners();
  }

  public initialize(): void {
    this.eventBus.emit('settings:changed', { settings: this.settings });
  }

  private registerEventListeners(): void {
    this.eventBus.on(
      'settings:hq-preview-requested',
      ({ name, address, streetNumber }) => {
        void this.previewHeadquarters(name, address, streetNumber);
      }
    );

    this.eventBus.on(
      'settings:hq-save-requested',
      ({ name, address, streetNumber }) => {
        void this.saveHeadquarters(name, address, streetNumber);
      }
    );

    this.eventBus.on('settings:hq-clear-requested', () => {
      this.settings = this.settings.withHeadquarters(null);
      this.repository.saveAll([this.settings]);
      this.lastPreview = null;
      this.eventBus.emit('settings:changed', { settings: this.settings });
    });

    this.eventBus.on(
      'settings:fuel-save-requested',
      ({
        dieselPricePerLiter,
        truckKmPerLiter,
        unloadingMinutesPerStore,
        defaultVehicleCapacityKg,
        defaultDepartureTime,
        defaultMapCity,
      }) => {
        void this.saveOperationSettings({
          dieselPricePerLiter,
          truckKmPerLiter,
          unloadingMinutesPerStore,
          defaultVehicleCapacityKg,
          defaultDepartureTime,
          defaultMapCity,
        });
      }
    );

    this.eventBus.on(
      'settings:ai-save-requested',
      ({ aiProvider, aiModel, aiApiKey }) => {
        this.settings = this.settings.withAiConfig(aiProvider, aiModel, aiApiKey);
        this.stateStore.set<SavedAiConfigState>(AI_PROVIDER_STATE_KEY, {
          provider: this.settings.aiProvider,
          model: this.settings.aiModel,
          apiKey: this.settings.aiApiKey,
        });
        this.eventBus.emit('settings:changed', { settings: this.settings });
      }
    );

    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.isSettingsTabActive = tab === 'settings';
      if (!this.isSettingsTabActive) {
        this.lastPreview = null;
      }
    });

    this.eventBus.on('map:clicked', ({ coordinate }) => {
      if (!this.isSettingsTabActive || !this.lastPreview) return;
      this.lastPreview = { ...this.lastPreview, coordinate };
      this.eventBus.emit('waypoints:changed', {
        waypoints: [new Waypoint('hq-preview', this.lastPreview.label, coordinate)],
      });
    });
  }

  private async saveOperationSettings(params: {
    dieselPricePerLiter: number;
    truckKmPerLiter: number;
    unloadingMinutesPerStore: number;
    defaultVehicleCapacityKg: number;
    defaultDepartureTime: string;
    defaultMapCity: string;
  }): Promise<void> {
    const trimmedCity = params.defaultMapCity.trim() || this.settings.defaultMapCity;
    const cityChanged =
      trimmedCity.toLowerCase() !== this.settings.defaultMapCity.toLowerCase();

    let nextCenter = this.settings.defaultMapCenter;
    if (cityChanged) {
      try {
        const resolved = await this.geocoder.search(trimmedCity);
        if (resolved?.coordinate) {
          nextCenter = resolved.coordinate;
        }
      } catch {
        // Keep previous center if geocoding fails
      }
    }

    this.settings = this.settings
      .withOperationConfig(
        params.dieselPricePerLiter,
        params.truckKmPerLiter,
        params.unloadingMinutesPerStore,
        params.defaultVehicleCapacityKg,
        params.defaultDepartureTime
      )
      .withDefaultMapCity(trimmedCity, nextCenter);

    this.repository.saveAll([this.settings]);
    this.stateStore.set(
      DEFAULT_DEPARTURE_STATE_KEY,
      this.settings.defaultDepartureTime
    );
    this.stateStore.set<SavedMapCityState>(DEFAULT_MAP_CITY_STATE_KEY, {
      city: this.settings.defaultMapCity,
      lat: this.settings.defaultMapCenter.lat,
      lng: this.settings.defaultMapCenter.lng,
    });
    this.eventBus.emit('settings:changed', { settings: this.settings });
  }

  private async saveHeadquarters(
    name: string,
    address: string,
    streetNumber: string
  ): Promise<void> {
    if (!address.trim()) return;
    const label = name.trim() || 'Matriz';
    const key = this.buildCacheKey(address, streetNumber);

    if (this.lastPreview?.cacheKey === key) {
      this.persistHeadquarters(
        OriginLocation.create(
          label,
          this.lastPreview.fullAddress,
          this.lastPreview.coordinate
        )
      );
      return;
    }

    try {
      const resolved = await this.geocoder.search(address, streetNumber);
      if (resolved) {
        this.persistHeadquarters(
          OriginLocation.create(label, resolved.fullAddress, resolved.coordinate)
        );
        return;
      }
    } catch {
      // Fallback to raw address below
    }

    const fallbackAddress = [address.trim(), streetNumber.trim()]
      .filter(Boolean)
      .join(', ');
    this.persistHeadquarters(OriginLocation.create(label, fallbackAddress, null));
  }

  private persistHeadquarters(origin: OriginLocation): void {
    this.settings = this.settings.withHeadquarters(origin);
    this.repository.saveAll([this.settings]);
    this.lastPreview = null;
    this.eventBus.emit('settings:changed', { settings: this.settings });
  }

  private async previewHeadquarters(
    name: string,
    address: string,
    streetNumber: string
  ): Promise<void> {
    const trimmed = address.trim();
    if (trimmed.length < 4) return;

    const currentRequest = ++this.previewRequestId;
    const title = name.trim() || 'Matriz';

    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title,
      subtitle: trimmed,
      showOptimizeAction: false,
    });
    this.eventBus.emit('route:cleared', undefined);
    this.eventBus.emit('route:calculating', { message: 'Localizando Matriz...' });

    try {
      const result = await this.geocoder.search(trimmed, streetNumber);
      if (currentRequest !== this.previewRequestId) return;

      if (!result) {
        this.eventBus.emit('waypoints:changed', { waypoints: [] });
        this.eventBus.emit('app:error', {
          message: `Endereço não encontrado: "${trimmed}"`,
        });
        return;
      }

      this.lastPreview = {
        cacheKey: this.buildCacheKey(trimmed, streetNumber),
        label: title,
        fullAddress: result.fullAddress,
        coordinate: result.coordinate,
      };

      this.eventBus.emit('settings:hq-resolved', {
        fullAddress: result.fullAddress,
      });

      this.eventBus.emit('map:visibility-changed', {
        isOpen: true,
        title,
        subtitle: result.fullAddress,
        showOptimizeAction: false,
      });
      this.eventBus.emit('route:cleared', undefined);
      this.eventBus.emit('waypoints:changed', {
        waypoints: [new Waypoint('hq-preview', title, result.coordinate)],
      });
    } catch {
      if (currentRequest !== this.previewRequestId) return;
      this.eventBus.emit('app:error', {
        message: 'Erro ao localizar a Matriz. Verifique sua conexão.',
      });
    }
  }

  private buildCacheKey(address: string, streetNumber: string): string {
    const parsed = BrazilianAddressFormatter.parseAddress(address, streetNumber);
    if (parsed.isCepOnly) {
      return `cep:${parsed.cepDigits}|num:${parsed.number.toLowerCase()}`;
    }
    return [
      BrazilianAddressFormatter.normalizeForComparison(parsed.street),
      parsed.number.toLowerCase(),
      BrazilianAddressFormatter.normalizeForComparison(parsed.district),
      BrazilianAddressFormatter.normalizeForComparison(parsed.city),
      parsed.cepDigits,
    ].join('|');
  }
}
