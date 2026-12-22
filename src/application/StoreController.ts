import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { IGeocoder } from '../domain/interfaces/IGeocoder';
import { IRepository } from '../domain/interfaces/IRepository';
import { Coordinate } from '../domain/models/Coordinate';
import { Store } from '../domain/models/Store';
import { Waypoint } from '../domain/models/Waypoint';
import { createSaoPauloMarketSeeds } from '../infrastructure/seed/SaoPauloMarketsSeed';

const SP_MARKETS_SEED_FLAG = 'rumo:seeded-sp-markets-v1';

interface PreviewSnapshot {
  cacheKey: string;
  label: string;
  fullAddress: string;
  coordinate: Coordinate;
}

export class StoreController {
  private stores: Store[];
  private lastPreview: PreviewSnapshot | null = null;
  private isStoresTabActive = false;
  private previewRequestId = 0;

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly repository: IRepository<Store>,
    private readonly geocoder: IGeocoder
  ) {
    this.stores = this.repository.getAll();
    this.applyInitialSeedIfNeeded();
    this.registerEventListeners();
  }

  private applyInitialSeedIfNeeded(): void {
    if (localStorage.getItem(SP_MARKETS_SEED_FLAG)) return;

    const existingIds = new Set(this.stores.map((s) => s.id));
    const seeds = createSaoPauloMarketSeeds().filter((s) => !existingIds.has(s.id));

    if (seeds.length > 0) {
      this.stores = [...this.stores, ...seeds];
      this.repository.saveAll(this.stores);
    }
    localStorage.setItem(SP_MARKETS_SEED_FLAG, 'true');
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

    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.isStoresTabActive = tab === 'stores';
      if (!this.isStoresTabActive) {
        this.lastPreview = null;
      }
    });

    this.eventBus.on('map:clicked', ({ coordinate }) => {
      if (!this.isStoresTabActive || !this.lastPreview) return;
      this.lastPreview = { ...this.lastPreview, coordinate };
      this.eventBus.emit('waypoints:changed', {
        waypoints: [new Waypoint('store-preview', this.lastPreview.label, coordinate)],
      });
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
    if (this.lastPreview?.cacheKey === key) {
      this.addStore(
        Store.create(
          name,
          this.lastPreview.fullAddress,
          this.lastPreview.coordinate,
          receivingStartTime
        )
      );
      this.lastPreview = null;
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

    const addressUnchanged =
      existing.address.trim().toLowerCase() === address.trim().toLowerCase() &&
      !streetNumber.trim();

    let resolvedAddress = existing.address;
    let resolvedCoord = existing.coordinate;

    if (!addressUnchanged) {
      const key = this.buildCacheKey(address, streetNumber);
      if (this.lastPreview?.cacheKey === key) {
        resolvedAddress = this.lastPreview.fullAddress;
        resolvedCoord = this.lastPreview.coordinate;
      } else {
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
    this.eventBus.emit('stores:changed', { stores: this.stores });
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

      this.lastPreview = {
        cacheKey: this.buildCacheKey(trimmed, streetNumber),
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

  private buildCacheKey(address: string, streetNumber: string): string {
    return `${address.trim().toLowerCase()}|${streetNumber.trim().toLowerCase()}`;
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
