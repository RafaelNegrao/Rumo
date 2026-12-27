import {
  OptimizationPriority,
  ThinkingEffortLevel,
} from '../../core/events/AppEvents';

export interface FleetDriverInput {
  rowId: string;
  driverId?: string | null;
  driverName?: string | null;
  truckWeightTons: number;
  origin: { label: string; lat: number; lng: number } | null;
  currentItemIds: string[];
}

export interface FleetDeliveryItemInput {
  itemId: string;
  storeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  receivingStartTime: string | null;
  weightKg: number;
  habitualDriverId?: string | null;
  habitualDriverName?: string | null;
  historicalPartners?: string[];
}

export interface FleetOptimizationOptions {
  priority?: OptimizationPriority;
  thinkingEffort?: ThinkingEffortLevel;
  respectReceivingHours?: boolean;
  keepSameRegion?: boolean;
  balanceStoresAcrossDrivers?: boolean;
  preferHabitualDriver?: boolean;
  learnFromHistory?: boolean;
}

export interface FleetRowAssignment {
  rowId: string;
  itemIds: string[];
}

export interface FleetOptimizationResult {
  assignments: FleetRowAssignment[];
}

export interface IFleetOptimizer {
  optimizeFleet(
    drivers: ReadonlyArray<FleetDriverInput>,
    items: ReadonlyArray<FleetDeliveryItemInput>,
    options?: FleetOptimizationOptions
  ): Promise<FleetOptimizationResult>;
}
