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
}

export class Driver {
  public readonly id: string;
  public readonly name: string;
  public readonly licenseCategory: string;
  public readonly plate: string;
  public readonly phone: string;
  public readonly truckProfile: TruckProfile;
  public readonly customOrigin: OriginLocation | null;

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
  }

  public static create(
    name: string,
    licenseCategory: string,
    plate: string,
    phone: string,
    truckProfile: TruckProfile,
    customOrigin: OriginLocation | null = null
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
    });
  }
}
