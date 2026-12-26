import { OriginLocation, OriginLocationProps } from './OriginLocation';
import { DEFAULT_VEHICLE_CAPACITY_KG } from './TruckProfile';

export interface AppSettingsProps {
  headquarters?: OriginLocationProps | null;
  dieselPricePerLiter?: number;
  truckKmPerLiter?: number;
  unloadingMinutesPerStore?: number;
  defaultVehicleCapacityKg?: number;
  defaultDepartureTime?: string;
}

const DEFAULT_DIESEL_PRICE = 6.2;
const DEFAULT_KM_PER_LITER = 3.5;
const DEFAULT_UNLOADING_MINUTES = 20;
const DEFAULT_DEPARTURE_TIME = '06:00';
const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export class AppSettings {
  public readonly headquarters: OriginLocation | null;
  public readonly dieselPricePerLiter: number;
  public readonly truckKmPerLiter: number;
  public readonly unloadingMinutesPerStore: number;
  public readonly defaultVehicleCapacityKg: number;
  public readonly defaultDepartureTime: string;

  constructor(props: AppSettingsProps = {}) {
    this.headquarters = props.headquarters
      ? new OriginLocation(props.headquarters)
      : null;
    this.dieselPricePerLiter =
      typeof props.dieselPricePerLiter === 'number' && props.dieselPricePerLiter > 0
        ? props.dieselPricePerLiter
        : DEFAULT_DIESEL_PRICE;
    this.truckKmPerLiter =
      typeof props.truckKmPerLiter === 'number' && props.truckKmPerLiter > 0
        ? props.truckKmPerLiter
        : DEFAULT_KM_PER_LITER;
    this.unloadingMinutesPerStore =
      typeof props.unloadingMinutesPerStore === 'number' &&
      props.unloadingMinutesPerStore >= 0
        ? props.unloadingMinutesPerStore
        : DEFAULT_UNLOADING_MINUTES;
    this.defaultVehicleCapacityKg =
      typeof props.defaultVehicleCapacityKg === 'number' &&
      props.defaultVehicleCapacityKg > 0
        ? Math.round(props.defaultVehicleCapacityKg)
        : DEFAULT_VEHICLE_CAPACITY_KG;
    this.defaultDepartureTime =
      typeof props.defaultDepartureTime === 'string' &&
      TIME_HH_MM_REGEX.test(props.defaultDepartureTime.trim())
        ? props.defaultDepartureTime.trim()
        : DEFAULT_DEPARTURE_TIME;
  }

  public getDepartureMinutes(): number {
    const match = this.defaultDepartureTime.match(TIME_HH_MM_REGEX);
    if (!match) return 6 * 60;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  public static createDefault(): AppSettings {
    return new AppSettings();
  }

  public estimateDieselCost(
    distanceKm: number,
    estimatedTrafficLights = 0,
    heavyManeuvers = 0
  ): number {
    if (distanceKm <= 0 || this.truckKmPerLiter <= 0) return 0;
    const baseLiters = distanceKm / this.truckKmPerLiter;
    const stopAndGoLiters =
      estimatedTrafficLights * 0.032 + heavyManeuvers * 0.018;
    return (baseLiters + stopAndGoLiters) * this.dieselPricePerLiter;
  }

  public withHeadquarters(headquarters: OriginLocation | null): AppSettings {
    return new AppSettings({
      headquarters: headquarters
        ? {
            label: headquarters.label,
            address: headquarters.address,
            coordinate: headquarters.coordinate
              ? {
                  lat: headquarters.coordinate.lat,
                  lng: headquarters.coordinate.lng,
                }
              : null,
          }
        : null,
      dieselPricePerLiter: this.dieselPricePerLiter,
      truckKmPerLiter: this.truckKmPerLiter,
      unloadingMinutesPerStore: this.unloadingMinutesPerStore,
      defaultVehicleCapacityKg: this.defaultVehicleCapacityKg,
      defaultDepartureTime: this.defaultDepartureTime,
    });
  }

  public withDepartureTime(defaultDepartureTime: string): AppSettings {
    return new AppSettings({
      headquarters: this.headquarters
        ? {
            label: this.headquarters.label,
            address: this.headquarters.address,
            coordinate: this.headquarters.coordinate
              ? {
                  lat: this.headquarters.coordinate.lat,
                  lng: this.headquarters.coordinate.lng,
                }
              : null,
          }
        : null,
      dieselPricePerLiter: this.dieselPricePerLiter,
      truckKmPerLiter: this.truckKmPerLiter,
      unloadingMinutesPerStore: this.unloadingMinutesPerStore,
      defaultVehicleCapacityKg: this.defaultVehicleCapacityKg,
      defaultDepartureTime,
    });
  }

  public withOperationConfig(
    dieselPricePerLiter: number,
    truckKmPerLiter: number,
    unloadingMinutesPerStore: number,
    defaultVehicleCapacityKg: number,
    defaultDepartureTime?: string
  ): AppSettings {
    return new AppSettings({
      headquarters: this.headquarters
        ? {
            label: this.headquarters.label,
            address: this.headquarters.address,
            coordinate: this.headquarters.coordinate
              ? {
                  lat: this.headquarters.coordinate.lat,
                  lng: this.headquarters.coordinate.lng,
                }
              : null,
          }
        : null,
      dieselPricePerLiter,
      truckKmPerLiter,
      unloadingMinutesPerStore,
      defaultVehicleCapacityKg,
      defaultDepartureTime: defaultDepartureTime ?? this.defaultDepartureTime,
    });
  }
}
