import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import {
  GeocodingSuggestion,
  IGeocoder,
} from '../domain/interfaces/IGeocoder';
import { IKeyValueStore } from '../domain/interfaces/IKeyValueStore';
import { IRepository } from '../domain/interfaces/IRepository';
import { Coordinate } from '../domain/models/Coordinate';
import { Store } from '../domain/models/Store';
import { Waypoint } from '../domain/models/Waypoint';
import { BrazilianAddressFormatter } from '../infrastructure/geocoding/BrazilianAddressFormatter';
import { createSaoPauloMarketSeeds } from '../infrastructure/seed/SaoPauloMarketsSeed';

const SP_MARKETS_SEED_KEY = 'seeded-sp-markets-v1';

interface PreviewSnapshot {
  cacheKey: string;
  label: string;
  fullAddress: string;
  coordinate: Coordinate;
  pickedFromMap?: boolean;
}

export class StoreController {
  private stores: Store[];
  private lastPreview: PreviewSnapshot | null = null;
  private isStoresTabActive = false;
  private isEditingStore = false;
  private editingStoreId: string | null = null;
  private isMapOpenedByStores = false;
  private previewRequestId = 0;
  private suggestRequestId = 0;

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly repository: IRepository<Store>,
    private readonly geocoder: IGeocoder,
    private readonly stateStore: IKeyValueStore
  ) {
    this.stores = this.repository.getAll();
    this.applyInitialSeedIfNeeded();
    this.registerEventListeners();
  }

  private applyInitialSeedIfNeeded(): void {
    if (this.stateStore.get<boolean | string>(SP_MARKETS_SEED_KEY)) return;

    const existingIds = new Set(this.stores.map((s) => s.id));
    const seeds = createSaoPauloMarketSeeds().filter((s) => !existingIds.has(s.id));

    if (seeds.length > 0) {
      this.stores = [...this.stores, ...seeds];
      this.repository.saveAll(this.stores);
    }
    this.stateStore.set(SP_MARKETS_SEED_KEY, true);
  }

  public initialize(): void {
    this.eventBus.emit('stores:changed', { stores: this.stores });
  }

  private registerEventListeners(): void {
    this.eventBus.on(
      'store:address-preview-requested',
      ({ name, address, streetNumber }) => {
        void this.previewAddressOnMap(name, address, streetNumber);
      }
    );

    this.eventBus.on('store:address-suggest-requested', ({ query }) => {
      void this.provideAddressSuggestions(query);
    });

    this.eventBus.on(
      'store:address-suggestion-selected',
      ({ name, suggestion }) => {
        void this.applySelectedAddressSuggestion(name, suggestion);
      }
    );

    this.eventBus.on(
      'store:create-requested',
      ({ name, address, streetNumber, receivingStartTime }) => {
        void this.createStoreWithResolvedAddress(
          name,
          address,
          streetNumber,
          receivingStartTime
        );
      }
    );

    this.eventBus.on(
      'store:update-requested',
      ({ storeId, name, address, streetNumber, receivingStartTime }) => {
        void this.updateStoreWithResolvedAddress(
          storeId,
          name,
          address,
          streetNumber,
          receivingStartTime
        );
      }
    );

    this.eventBus.on('store:delete-requested', ({ storeId }) => {
      this.removeStore(storeId);
    });

    this.eventBus.on('store:view-on-map-requested', ({ storeId }) => {
      void this.viewStoreOnMap(storeId);
    });

    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      const wasActive = this.isStoresTabActive;
      this.isStoresTabActive = tab === 'stores';
      if (this.isStoresTabActive) {
        if (!wasActive) {
          this.openStoresDefaultMap();
        }
      } else {
        this.lastPreview = null;
        if (wasActive && this.isMapOpenedByStores) {
          this.isMapOpenedByStores = false;
          this.eventBus.emit('map:close-requested', undefined);
        }
      }
    });

    this.eventBus.on('map:close-requested', () => {
      this.isMapOpenedByStores = false;
    });

    this.eventBus.on('store:editing-changed', ({ isEditing, storeId }) => {
      this.isEditingStore = isEditing;
      this.editingStoreId = isEditing ? (storeId ?? null) : null;
      if (!isEditing) {
        if (this.isStoresTabActive) {
          this.openStoresDefaultMap();
        } else {
          this.closeStoresMapIfOpen();
        }
      } else {
        this.lastPreview = null;
        if (this.isMapOpenedByStores && this.editingStoreId) {
          void this.viewStoreOnMap(this.editingStoreId);
        }
      }
    });

    this.eventBus.on('map:clicked', ({ coordinate }) => {
      if (!this.isStoresTabActive) return;
      void this.pickAddressFromMap(coordinate);
    });
  }

  private async createStoreWithResolvedAddress(
    name: string,
    address: string,
    streetNumber: string,
    receivingStartTime: string
  ): Promise<void> {
    if (!name.trim() || !address.trim()) return;

    const key = this.buildCacheKey(address, streetNumber);
    if (
      this.lastPreview &&
      (this.lastPreview.pickedFromMap || this.lastPreview.cacheKey === key)
    ) {
      this.addStore(
        Store.create(
          name,
          address.trim() || this.lastPreview.fullAddress,
          this.lastPreview.coordinate,
          receivingStartTime
        )
      );
      this.lastPreview = null;
      this.openStoresDefaultMap();
      return;
    }

    try {
      const resolved = await this.geocoder.search(address, streetNumber);
      if (resolved) {
        this.addStore(
          Store.create(
            name,
            resolved.fullAddress,
            resolved.coordinate,
            receivingStartTime
          )
        );
        this.lastPreview = null;
        this.openStoresDefaultMap();
        return;
      }
    } catch {
      // Fallback to raw typed address + number below if offline
    }

    const fallbackAddress = [address.trim(), streetNumber.trim()]
      .filter(Boolean)
      .join(', ');
    this.addStore(Store.create(name, fallbackAddress, null, receivingStartTime));
    this.lastPreview = null;
    this.openStoresDefaultMap();
  }

  private async updateStoreWithResolvedAddress(
    storeId: string,
    name: string,
    address: string,
    streetNumber: string,
    receivingStartTime: string
  ): Promise<void> {
    const existing = this.stores.find((s) => s.id === storeId);
    if (!existing || !name.trim() || !address.trim()) return;

    const key = this.buildCacheKey(address, streetNumber);
    const existingKey = this.buildCacheKey(existing.address, '');
    const addressUnchanged = key === existingKey;

    let resolvedAddress = existing.address;
    let resolvedCoord = existing.coordinate;

    if (
      this.lastPreview &&
      (this.lastPreview.pickedFromMap || this.lastPreview.cacheKey === key)
    ) {
      resolvedAddress = address.trim() || this.lastPreview.fullAddress;
      resolvedCoord = this.lastPreview.coordinate;
    } else if (!addressUnchanged || !existing.coordinate) {
      try {
        const resolved = await this.geocoder.search(address, streetNumber);
        if (resolved) {
          resolvedAddress = resolved.fullAddress;
          resolvedCoord = resolved.coordinate;
        } else {
          resolvedAddress = [address.trim(), streetNumber.trim()]
            .filter(Boolean)
            .join(', ');
          resolvedCoord = null;
        }
      } catch {
        resolvedAddress = [address.trim(), streetNumber.trim()]
          .filter(Boolean)
          .join(', ');
        resolvedCoord = null;
      }
    }

    const updated = new Store({
      id: existing.id,
      name: name.trim(),
      address: resolvedAddress,
      receivingStartTime: receivingStartTime.trim() || null,
      coordinate: resolvedCoord
        ? { lat: resolvedCoord.lat, lng: resolvedCoord.lng }
        : null,
    });

    this.stores = this.stores.map((s) => (s.id === storeId ? updated : s));
    this.repository.saveAll(this.stores);
    this.lastPreview = null;
    this.openStoresDefaultMap();
    this.eventBus.emit('stores:changed', { stores: this.stores });
  }

  private openStoresDefaultMap(): void {
    this.isMapOpenedByStores = true;
    this.eventBus.emit('map:store-details-changed', { details: null });
    this.eventBus.emit('route:cleared', undefined);
    this.eventBus.emit('waypoints:changed', { waypoints: [] });
    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title: 'Mapa de Lojas',
      subtitle: 'Busque um endereço ou clique no mapa para posicionar a loja',
      showOptimizeAction: false,
    });
  }

  private closeStoresMapIfOpen(): void {
    if (this.isMapOpenedByStores) {
      this.isMapOpenedByStores = false;
      this.eventBus.emit('map:close-requested', undefined);
    }
  }

  private async viewStoreOnMap(storeId: string): Promise<void> {
    const store = this.stores.find((s) => s.id === storeId);
    if (!store) return;

    this.isMapOpenedByStores = true;
    this.eventBus.emit('map:store-details-changed', { details: null });
    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title: store.name,
      subtitle: store.address,
      showOptimizeAction: false,
    });
    this.eventBus.emit('route:cleared', undefined);

    if (store.coordinate) {
      this.lastPreview = {
        cacheKey: this.buildCacheKey(store.address, ''),
        label: store.name,
        fullAddress: store.address,
        coordinate: store.coordinate,
      };
      this.eventBus.emit('waypoints:changed', {
        waypoints: [
          new Waypoint(
            this.isEditingStore ? 'store-preview' : store.id,
            store.name,
            store.coordinate,
            store.getReceivingStartMinutes(),
            'stop',
            undefined,
            store.address
          ),
        ],
      });
      return;
    }

    const currentRequest = ++this.previewRequestId;
    this.eventBus.emit('route:calculating', { message: 'Localizando endereço...' });

    try {
      const result = await this.geocoder.search(store.address);
      if (currentRequest !== this.previewRequestId) return;

      if (!result) {
        this.eventBus.emit('waypoints:changed', { waypoints: [] });
        this.eventBus.emit('app:error', {
          message: `Endereço não encontrado: "${store.address}"`,
        });
        return;
      }

      const updated = new Store({
        id: store.id,
        name: store.name,
        address: result.fullAddress,
        receivingStartTime: store.receivingStartTime,
        coordinate: { lat: result.coordinate.lat, lng: result.coordinate.lng },
      });
      this.stores = this.stores.map((s) => (s.id === store.id ? updated : s));
      this.repository.saveAll(this.stores);
      this.eventBus.emit('stores:changed', { stores: this.stores });

      this.eventBus.emit('map:visibility-changed', {
        isOpen: true,
        title: updated.name,
        subtitle: updated.address,
        showOptimizeAction: false,
      });
      this.eventBus.emit('waypoints:changed', {
        waypoints: [
          new Waypoint(
            updated.id,
            updated.name,
            result.coordinate,
            updated.getReceivingStartMinutes(),
            'stop',
            undefined,
            updated.address
          ),
        ],
      });
    } catch {
      if (currentRequest !== this.previewRequestId) return;
      this.eventBus.emit('app:error', {
        message: 'Erro ao buscar localização. Verifique sua conexão.',
      });
    }
  }

  private async pickAddressFromMap(coordinate: Coordinate): Promise<void> {
    const currentRequest = ++this.previewRequestId;
    const existingLabel = this.lastPreview?.label ?? 'Local selecionado';
    const existingAddress = this.lastPreview?.fullAddress ?? '';

    this.lastPreview = {
      cacheKey: this.lastPreview?.cacheKey ?? '',
      label: existingLabel,
      fullAddress: existingAddress,
      coordinate,
      pickedFromMap: true,
    };

    this.eventBus.emit('waypoints:changed', {
      waypoints: [new Waypoint('store-preview', existingLabel, coordinate)],
    });

    if (!this.geocoder.reverse) {
      return;
    }

    try {
      const result = await this.geocoder.reverse(coordinate);
      if (currentRequest !== this.previewRequestId || !result) return;

      this.lastPreview = {
        cacheKey: this.buildCacheKey(result.fullAddress, ''),
        label: existingLabel,
        fullAddress: result.fullAddress,
        coordinate,
        pickedFromMap: true,
      };

      this.eventBus.emit('map:visibility-changed', {
        isOpen: true,
        title: existingLabel,
        subtitle: result.fullAddress,
        showOptimizeAction: false,
      });
      this.eventBus.emit('store:address-picked-from-map', {
        fullAddress: result.fullAddress,
      });
    } catch {
      // Keep the manually picked coordinate in lastPreview even if reverse geocoding fails
    }
  }

  private async previewAddressOnMap(
    name: string,
    address: string,
    streetNumber: string
  ): Promise<void> {
    const trimmed = address.trim();
    if (trimmed.length < 4) return;

    const currentRequest = ++this.previewRequestId;
    const title = name.trim() || 'Prévia da loja';

    this.isMapOpenedByStores = true;
    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title,
      subtitle: trimmed,
      showOptimizeAction: false,
    });
    this.eventBus.emit('route:cleared', undefined);
    this.eventBus.emit('route:calculating', { message: 'Localizando endereço...' });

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

      const resolvedKey = this.buildCacheKey(result.fullAddress, streetNumber);
      this.lastPreview = {
        cacheKey: resolvedKey,
        label: title,
        fullAddress: result.fullAddress,
        coordinate: result.coordinate,
      };

      this.eventBus.emit('store:address-resolved', {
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
        waypoints: [new Waypoint('store-preview', title, result.coordinate)],
      });
    } catch {
      if (currentRequest !== this.previewRequestId) return;
      this.eventBus.emit('app:error', {
        message: 'Erro ao buscar localização. Verifique sua conexão.',
      });
    }
  }

  private async provideAddressSuggestions(query: string): Promise<void> {
    const trimmed = query.trim();
    const requestId = ++this.suggestRequestId;

    if (trimmed.length < 3 || !this.geocoder.suggest) {
      this.eventBus.emit('store:address-suggestions-updated', {
        suggestions: [],
      });
      return;
    }

    try {
      const suggestions = await this.geocoder.suggest(trimmed);
      if (requestId !== this.suggestRequestId) return;
      this.eventBus.emit('store:address-suggestions-updated', { suggestions });
    } catch {
      if (requestId !== this.suggestRequestId) return;
      this.eventBus.emit('store:address-suggestions-updated', {
        suggestions: [],
      });
    }
  }

  private async applySelectedAddressSuggestion(
    name: string,
    suggestion: GeocodingSuggestion
  ): Promise<void> {
    const currentRequest = ++this.previewRequestId;
    const title = name.trim() || suggestion.label || 'Prévia da loja';

    this.isMapOpenedByStores = true;
    this.eventBus.emit('store:address-suggestions-updated', {
      suggestions: [],
    });
    this.eventBus.emit('map:store-details-changed', { details: null });
    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title,
      subtitle: suggestion.fullAddress,
      showOptimizeAction: false,
    });
    this.eventBus.emit('route:cleared', undefined);
    this.eventBus.emit('route:calculating', {
      message: 'Localizando endereço...',
    });

    try {
      const result = this.geocoder.resolveSuggestion
        ? await this.geocoder.resolveSuggestion(suggestion)
        : await this.geocoder.search(suggestion.fullAddress);

      if (currentRequest !== this.previewRequestId || !result) return;

      this.lastPreview = {
        cacheKey: this.buildCacheKey(result.fullAddress, ''),
        label: title,
        fullAddress: result.fullAddress,
        coordinate: result.coordinate,
      };

      this.eventBus.emit('store:address-picked-from-map', {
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
        waypoints: [new Waypoint('store-preview', title, result.coordinate)],
      });
    } catch {
      if (currentRequest !== this.previewRequestId) return;
      this.eventBus.emit('app:error', {
        message: 'Erro ao buscar localização selecionada.',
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

  private addStore(store: Store): void {
    this.stores = [store, ...this.stores];
    this.repository.saveAll(this.stores);
    this.eventBus.emit('stores:changed', { stores: this.stores });
  }

  private removeStore(storeId: string): void {
    this.stores = this.stores.filter((store) => store.id !== storeId);
    this.repository.saveAll(this.stores);
    this.eventBus.emit('stores:changed', { stores: this.stores });
  }
}
