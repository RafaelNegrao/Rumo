import { OriginLocation, OriginLocationProps } from './OriginLocation';
import { TruckProfile, TruckProfileProps } from './TruckProfile';

export interface DriverProps {
  id: string;
  name: string;
  licenseCategory: string;
  plate: string;
  phone: string;
  truckProfile?: TruckProfileProps;
  customOrigin?: OriginLocationProps | null;
  departureTime?: string | null;
}

const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export class Driver {
  public readonly id: string;
  public readonly name: string;
  public readonly licenseCategory: string;
  public readonly plate: string;
  public readonly phone: string;
  public readonly truckProfile: TruckProfile;
  public readonly customOrigin: OriginLocation | null;
  public readonly departureTime: string | null;

  constructor(props: DriverProps) {
    this.id = props.id;
    this.name = props.name;
    this.licenseCategory = props.licenseCategory;
    this.plate = props.plate;
    this.phone = props.phone;
    this.truckProfile = props.truckProfile
      ? new TruckProfile(props.truckProfile)
      : TruckProfile.createDefault();
    this.customOrigin = props.customOrigin
      ? new OriginLocation(props.customOrigin)
      : null;
    this.departureTime =
      typeof props.departureTime === 'string' &&
      TIME_HH_MM_REGEX.test(props.departureTime.trim())
        ? props.departureTime.trim()
        : null;
  }

  public getDepartureMinutes(fallbackMinutes: number): number {
    if (!this.departureTime) return fallbackMinutes;
    const match = this.departureTime.match(TIME_HH_MM_REGEX);
    if (!match) return fallbackMinutes;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  public withDepartureTime(departureTime: string | null): Driver {
    return new Driver({
      id: this.id,
      name: this.name,
      licenseCategory: this.licenseCategory,
      plate: this.plate,
      phone: this.phone,
      truckProfile: { weightTons: this.truckProfile.weightTons },
      customOrigin: this.customOrigin
        ? {
            label: this.customOrigin.label,
            address: this.customOrigin.address,
            coordinate: this.customOrigin.coordinate
              ? {
                  lat: this.customOrigin.coordinate.lat,
                  lng: this.customOrigin.coordinate.lng,
                }
              : null,
          }
        : null,
      departureTime,
    });
  }

  public static create(
    name: string,
    licenseCategory: string,
    plate: string,
    phone: string,
    truckProfile: TruckProfile,
    customOrigin: OriginLocation | null = null,
    departureTime: string | null = null
  ): Driver {
    return new Driver({
      id: crypto.randomUUID(),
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
      departureTime,
    });
  }
}
