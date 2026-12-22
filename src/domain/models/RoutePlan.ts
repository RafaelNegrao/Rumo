import { RouteAlert, TrafficSegment } from '../interfaces/IRoutingProvider';
import { Coordinate } from './Coordinate';
import { TruckProfile } from './TruckProfile';
import { Waypoint } from './Waypoint';

export interface RoutePlanProps {
  orderedWaypoints: ReadonlyArray<Waypoint>;
  geometry: ReadonlyArray<Coordinate>;
  trafficSegments: ReadonlyArray<TrafficSegment>;
  trafficLightLocations: ReadonlyArray<Coordinate>;
  alerts: ReadonlyArray<RouteAlert>;
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  estimatedDieselCost: number;
  estimatedTrafficLights: number;
  heavyManeuvers: number;
  distanceSavedKm: number;
  truckProfile: TruckProfile;
}

export class RoutePlan {
  public readonly orderedWaypoints: ReadonlyArray<Waypoint>;
  public readonly geometry: ReadonlyArray<Coordinate>;
  public readonly trafficSegments: ReadonlyArray<TrafficSegment>;
  public readonly trafficLightLocations: ReadonlyArray<Coordinate>;
  public readonly alerts: ReadonlyArray<RouteAlert>;
  public readonly totalDistanceKm: number;
  public readonly estimatedDurationMinutes: number;
  public readonly estimatedDieselCost: number;
  public readonly estimatedTrafficLights: number;
  public readonly heavyManeuvers: number;
  public readonly distanceSavedKm: number;
  public readonly truckProfile: TruckProfile;

  constructor(props: RoutePlanProps) {
    this.orderedWaypoints = props.orderedWaypoints;
    this.geometry = props.geometry;
    this.trafficSegments = props.trafficSegments;
    this.trafficLightLocations = props.trafficLightLocations;
    this.alerts = props.alerts;
    this.totalDistanceKm = props.totalDistanceKm;
    this.estimatedDurationMinutes = props.estimatedDurationMinutes;
    this.estimatedDieselCost = props.estimatedDieselCost;
    this.estimatedTrafficLights = props.estimatedTrafficLights;
    this.heavyManeuvers = props.heavyManeuvers;
    this.distanceSavedKm = props.distanceSavedKm;
    this.truckProfile = props.truckProfile;
  }
}
