import { AppEvents } from '../core/events/AppEvents';
import { EventBus } from '../core/events/EventBus';
import { IGeocoder } from '../domain/interfaces/IGeocoder';
import { IKeyValueStore } from '../domain/interfaces/IKeyValueStore';
import { IRepository } from '../domain/interfaces/IRepository';
import { Coordinate } from '../domain/models/Coordinate';
import { Driver } from '../domain/models/Driver';
import { OriginLocation } from '../domain/models/OriginLocation';
import { TruckProfile } from '../domain/models/TruckProfile';
import { Waypoint } from '../domain/models/Waypoint';

const DRIVER_DEPARTURE_TIMES_KEY = 'driver-departure-times';

interface OriginPreviewSnapshot {
  cacheKey: string;
  fullAddress: string;
  coordinate: Coordinate;
}

export class DriverController {
  private drivers: Driver[];
  private lastOriginPreview: OriginPreviewSnapshot | null = null;
  private isDriversTabActive = false;
  private previewRequestId = 0;

  constructor(
    private readonly eventBus: EventBus<AppEvents>,
    private readonly repository: IRepository<Driver>,
    private readonly geocoder: IGeocoder,
    private readonly stateStore: IKeyValueStore
  ) {
    const savedDepartureTimes =
      this.stateStore.get<Record<string, string>>(DRIVER_DEPARTURE_TIMES_KEY) ??
      {};
    this.drivers = this.repository.getAll().map((driver) => {
      const savedTime = savedDepartureTimes[driver.id];
      return savedTime && !driver.departureTime
        ? driver.withDepartureTime(savedTime)
        : driver;
    });
    this.registerEventListeners();
  }

  public initialize(): void {
    this.emitDriversChanged();
  }

  private registerEventListeners(): void {
    this.eventBus.on(
      'driver:origin-preview-requested',
      ({ address, streetNumber }) => {
        void this.previewDriverOrigin(address, streetNumber);
      }
    );

    this.eventBus.on(
      'driver:create-requested',
      ({
        name,
        licenseCategory,
        plate,
        phone,
        truckProfile,
        originAddress,
        originNumber,
        departureTime,
      }) => {
        void this.createDriver(
          name,
          licenseCategory,
          plate,
          phone,
          truckProfile,
          originAddress,
          originNumber,
          departureTime
        );
      }
    );

    this.eventBus.on(
      'driver:update-requested',
      ({
        driverId,
        name,
        licenseCategory,
        plate,
        phone,
        truckProfile,
        originAddress,
        originNumber,
        departureTime,
      }) => {
        void this.updateDriver(
          driverId,
          name,
          licenseCategory,
          plate,
          phone,
          truckProfile,
          originAddress,
          originNumber,
          departureTime
        );
      }
    );

    this.eventBus.on('driver:delete-requested', ({ driverId }) => {
      this.removeDriver(driverId);
    });

    this.eventBus.on('nav:tab-changed', ({ tab }) => {
      this.isDriversTabActive = tab === 'drivers';
      if (!this.isDriversTabActive) {
        this.lastOriginPreview = null;
      }
    });

    this.eventBus.on('map:clicked', ({ coordinate }) => {
      if (!this.isDriversTabActive || !this.lastOriginPreview) return;
      this.lastOriginPreview = { ...this.lastOriginPreview, coordinate };
      this.eventBus.emit('waypoints:changed', {
        waypoints: [
          new Waypoint('driver-origin-preview', 'Saída do motorista', coordinate),
        ],
      });
    });
  }

  private async createDriver(
    name: string,
    licenseCategory: string,
    plate: string,
    phone: string,
    truckProfile: TruckProfile,
    originAddress: string,
    originNumber: string,
    departureTime: string
  ): Promise<void> {
    if (!name.trim()) return;

    const customOrigin = await this.resolveCustomOrigin(
      name,
      originAddress,
      originNumber
    );

    this.addDriver(
      Driver.create(
        name,
        licenseCategory,
        plate,
        phone,
        truckProfile,
        customOrigin,
        departureTime.trim() || null
      )
    );
    this.lastOriginPreview = null;
  }

  private async updateDriver(
    driverId: string,
    name: string,
    licenseCategory: string,
    plate: string,
    phone: string,
    truckProfile: TruckProfile,
    originAddress: string,
    originNumber: string,
    departureTime: string
  ): Promise<void> {
    const existing = this.drivers.find((d) => d.id === driverId);
    if (!existing || !name.trim()) return;

    const originUnchanged =
      existing.customOrigin &&
      existing.customOrigin.address.trim().toLowerCase() ===
        originAddress.trim().toLowerCase() &&
      !originNumber.trim();

    const customOrigin = originUnchanged
      ? existing.customOrigin
      : await this.resolveCustomOrigin(name, originAddress, originNumber);

    const updated = new Driver({
      id: existing.id,
      name: name.trim(),
      licenseCategory: licenseCategory.trim().toUpperCase(),
      plate: plate.trim().toUpperCase(),
      phone: phone.trim(),
      truckProfile,
      customOrigin: customOrigin
        ? {
            label: customOrigin.label,
            address: customOrigin.address,
            coordinate: customOrigin.coordinate
              ? {
                  lat: customOrigin.coordinate.lat,
                  lng: customOrigin.coordinate.lng,
                }
              : null,
          }
        : null,
      departureTime: departureTime.trim() || null,
    });

    this.drivers = this.drivers.map((d) => (d.id === driverId ? updated : d));
    this.repository.saveAll(this.drivers);
    this.persistDriverDepartureTimes();
    this.lastOriginPreview = null;
    this.emitDriversChanged();
  }

  private async resolveCustomOrigin(
    driverName: string,
    originAddress: string,
    originNumber: string
  ): Promise<OriginLocation | null> {
    const trimmed = originAddress.trim();
    if (!trimmed) return null;

    const label = `Saída (${driverName.trim()})`;
    const key = this.buildCacheKey(trimmed, originNumber);

    if (this.lastOriginPreview?.cacheKey === key) {
      return OriginLocation.create(
        label,
        this.lastOriginPreview.fullAddress,
        this.lastOriginPreview.coordinate
      );
    }

    try {
      const resolved = await this.geocoder.search(trimmed, originNumber);
      if (resolved) {
        return OriginLocation.create(label, resolved.fullAddress, resolved.coordinate);
      }
    } catch {
      // Fallback below
    }

    const fallback = [trimmed, originNumber.trim()].filter(Boolean).join(', ');
    return OriginLocation.create(label, fallback, null);
  }

  private async previewDriverOrigin(
    address: string,
    streetNumber: string
  ): Promise<void> {
    const trimmed = address.trim();
    if (trimmed.length < 4) return;

    const currentRequest = ++this.previewRequestId;
    this.eventBus.emit('map:visibility-changed', {
      isOpen: true,
      title: 'Saída do motorista',
      subtitle: trimmed,
      showOptimizeAction: false,
    });
    this.eventBus.emit('route:cleared', undefined);
    this.eventBus.emit('route:calculating', { message: 'Localizando saída...' });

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

      this.lastOriginPreview = {
        cacheKey: this.buildCacheKey(trimmed, streetNumber),
        fullAddress: result.fullAddress,
        coordinate: result.coordinate,
      };

      this.eventBus.emit('driver:origin-resolved', {
        fullAddress: result.fullAddress,
      });

      this.eventBus.emit('map:visibility-changed', {
        isOpen: true,
        title: 'Saída do motorista',
        subtitle: result.fullAddress,
        showOptimizeAction: false,
      });
      this.eventBus.emit('route:cleared', undefined);
      this.eventBus.emit('waypoints:changed', {
        waypoints: [
          new Waypoint('driver-origin-preview', 'Saída do motorista', result.coordinate),
        ],
      });
    } catch {
      if (currentRequest !== this.previewRequestId) return;
      this.eventBus.emit('app:error', {
        message: 'Erro ao localizar endereço de saída.',
      });
    }
  }

  private buildCacheKey(address: string, streetNumber: string): string {
    return `${address.trim().toLowerCase()}|${streetNumber.trim().toLowerCase()}`;
  }

  private addDriver(driver: Driver): void {
    this.drivers = [driver, ...this.drivers];
    this.repository.saveAll(this.drivers);
    this.persistDriverDepartureTimes();
    this.emitDriversChanged();
  }

  private removeDriver(driverId: string): void {
    this.drivers = this.drivers.filter((driver) => driver.id !== driverId);
    this.repository.saveAll(this.drivers);
    this.persistDriverDepartureTimes();
    this.emitDriversChanged();
  }

  private persistDriverDepartureTimes(): void {
    const map: Record<string, string> = {};
    for (const driver of this.drivers) {
      if (driver.departureTime) {
        map[driver.id] = driver.departureTime;
      }
    }
    this.stateStore.set(DRIVER_DEPARTURE_TIMES_KEY, map);
  }

  private emitDriversChanged(): void {
    this.eventBus.emit('drivers:changed', {
      drivers: this.drivers,
      selectedDriverId: null,
    });
  }
}
