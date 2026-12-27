import { OptimizationPriority } from '../../core/events/AppEvents';
import { Waypoint } from '../models/Waypoint';

export interface OptimizationContext {
  truckWeightTons?: number;
  hasFixedOrigin?: boolean;
  priority?: OptimizationPriority;
  respectReceivingHours?: boolean;
}

export interface OptimizationResult {
  orderedWaypoints: ReadonlyArray<Waypoint>;
  distanceSavedKm: number;
}

export interface IRouteOptimizer {
  optimize(
    waypoints: ReadonlyArray<Waypoint>,
    context?: OptimizationContext
  ): Promise<OptimizationResult>;
}
