import { Coordinate } from './Coordinate';
import { OriginLocation, OriginLocationProps } from './OriginLocation';
import { DEFAULT_VEHICLE_CAPACITY_KG } from './TruckProfile';

export type AiProviderType = 'gemini' | 'groq' | 'local';

export interface AppSettingsProps {
  headquarters?: OriginLocationProps | null;
  dieselPricePerLiter?: number;
  truckKmPerLiter?: number;
  unloadingMinutesPerStore?: number;
  defaultVehicleCapacityKg?: number;
  defaultDepartureTime?: string;
  defaultMapCity?: string;
  defaultMapCenter?: { lat: number; lng: number } | null;
  aiProvider?: AiProviderType;
  aiModel?: string;
  aiApiKey?: string;
}

const DEFAULT_DIESEL_PRICE = 6.2;
const DEFAULT_KM_PER_LITER = 3.5;
const DEFAULT_UNLOADING_MINUTES = 20;
const DEFAULT_DEPARTURE_TIME = '06:00';
const DEFAULT_MAP_CITY = 'São Paulo, SP';
const DEFAULT_MAP_LAT = -23.5505;
const DEFAULT_MAP_LNG = -46.6333;
const DEFAULT_AI_PROVIDER: AiProviderType = 'gemini';
const DEFAULT_GEMINI_MODEL = 'gemini-3-flash-preview';
const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';
const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export class AppSettings {
  public readonly headquarters: OriginLocation | null;
  public readonly dieselPricePerLiter: number;
  public readonly truckKmPerLiter: number;
  public readonly unloadingMinutesPerStore: number;
  public readonly defaultVehicleCapacityKg: number;
  public readonly defaultDepartureTime: string;
  public readonly defaultMapCity: string;
  public readonly defaultMapCenter: Coordinate;
  public readonly aiProvider: AiProviderType;
  public readonly aiModel: string;
  public readonly aiApiKey: string;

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
    this.defaultMapCity =
      typeof props.defaultMapCity === 'string' && props.defaultMapCity.trim()
        ? props.defaultMapCity.trim()
        : DEFAULT_MAP_CITY;
    this.defaultMapCenter =
      props.defaultMapCenter &&
      typeof props.defaultMapCenter.lat === 'number' &&
      typeof props.defaultMapCenter.lng === 'number' &&
      Number.isFinite(props.defaultMapCenter.lat) &&
      Number.isFinite(props.defaultMapCenter.lng)
        ? new Coordinate(props.defaultMapCenter.lat, props.defaultMapCenter.lng)
        : new Coordinate(DEFAULT_MAP_LAT, DEFAULT_MAP_LNG);
    this.aiProvider =
      props.aiProvider === 'gemini' ||
      props.aiProvider === 'groq' ||
      props.aiProvider === 'local'
        ? props.aiProvider
        : DEFAULT_AI_PROVIDER;
    this.aiModel =
      typeof props.aiModel === 'string' && props.aiModel.trim()
        ? props.aiModel.trim()
        : this.aiProvider === 'groq'
          ? DEFAULT_GROQ_MODEL
          : DEFAULT_GEMINI_MODEL;
    this.aiApiKey =
      typeof props.aiApiKey === 'string' ? props.aiApiKey.trim() : '';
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
      ...this.toProps(),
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
    });
  }

  public withDepartureTime(defaultDepartureTime: string): AppSettings {
    return new AppSettings({
      ...this.toProps(),
      defaultDepartureTime,
    });
  }

  public withDefaultMapCity(
    defaultMapCity: string,
    defaultMapCenter?: Coordinate | null
  ): AppSettings {
    return new AppSettings({
      ...this.toProps(),
      defaultMapCity,
      defaultMapCenter: defaultMapCenter
        ? { lat: defaultMapCenter.lat, lng: defaultMapCenter.lng }
        : { lat: this.defaultMapCenter.lat, lng: this.defaultMapCenter.lng },
    });
  }

  public withAiConfig(
    aiProvider: AiProviderType,
    aiModel: string,
    aiApiKey: string
  ): AppSettings {
    return new AppSettings({
      ...this.toProps(),
      aiProvider,
      aiModel,
      aiApiKey,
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
      ...this.toProps(),
      dieselPricePerLiter,
      truckKmPerLiter,
      unloadingMinutesPerStore,
      defaultVehicleCapacityKg,
      defaultDepartureTime: defaultDepartureTime ?? this.defaultDepartureTime,
    });
  }

  private toProps(): AppSettingsProps {
    return {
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
      defaultDepartureTime: this.defaultDepartureTime,
      defaultMapCity: this.defaultMapCity,
      defaultMapCenter: {
        lat: this.defaultMapCenter.lat,
        lng: this.defaultMapCenter.lng,
      },
      aiProvider: this.aiProvider,
      aiModel: this.aiModel,
      aiApiKey: this.aiApiKey,
    };
  }
}
