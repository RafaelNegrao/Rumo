export interface FleetDriverInput {
  rowId: string;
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
    items: ReadonlyArray<FleetDeliveryItemInput>
  ): Promise<FleetOptimizationResult>;
}
