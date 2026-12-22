import { Coordinate } from '../models/Coordinate';
import { TruckProfile } from '../models/TruckProfile';
import { Waypoint } from '../models/Waypoint';

export type TrafficLevel = 'free' | 'moderate' | 'heavy';

export interface TrafficSegment {
  coordinates: ReadonlyArray<Coordinate>;
  level: TrafficLevel;
}

export interface RouteAlert {
  severity: 'warning' | 'danger' | 'info';
  title: string;
  coordinate?: Coordinate;
}

export interface RoutingResult {
  geometry: ReadonlyArray<Coordinate>;
  trafficSegments: ReadonlyArray<TrafficSegment>;
  trafficLightLocations: ReadonlyArray<Coordinate>;
  alerts: ReadonlyArray<RouteAlert>;
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  estimatedTrafficLights: number;
  heavyManeuvers: number;
}

export interface IRoutingProvider {
  calculateRoute(
    waypoints: ReadonlyArray<Waypoint>,
    truckProfile: TruckProfile
  ): Promise<RoutingResult>;
}
