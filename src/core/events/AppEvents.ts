import { AppSettings } from '../../domain/models/AppSettings';
import { Coordinate } from '../../domain/models/Coordinate';
import { DailyItinerary } from '../../domain/models/DailyItinerary';
import { Driver } from '../../domain/models/Driver';
import { DriverRouteAssignment } from '../../domain/models/DriverRouteAssignment';
import { RoutePlan } from '../../domain/models/RoutePlan';
import { Store } from '../../domain/models/Store';
import { TruckProfile } from '../../domain/models/TruckProfile';
import { Waypoint } from '../../domain/models/Waypoint';

export type NavigationTab = 'routes' | 'itineraries' | 'stores' | 'drivers' | 'settings';

export interface MapLayerOptions {
  showFlow: boolean;
  showTraffic: boolean;
  showTrafficLights: boolean;
  showAlerts: boolean;
}

export interface StoreMapDetails {
  rowId: string;
  storeIndex: number;
  storeId: string;
  name: string;
  address: string;
  receivingStartTime: string;
  weightKg: number | null;
  order: number;
  driverName: string;
  eta: string | null;
  lat: number;
  lng: number;
}

export interface StopScheduleItem {
  order: number;
  name: string;
  eta: string;
  opensAt: string | null;
  waitMinutes: number;
}

export interface RouteTrialEntry {
  id: string;
  label: string;
  storeIds: string[];
  storeNames: string[];
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  estimatedDieselCost: number;
  estimatedTrafficLights: number;
  estimatedFinishTime: string;
  isBest: boolean;
  isChosen: boolean;
  bestReason?: string;
}

export interface RowRouteMetrics {
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  estimatedDieselCost: number;
  estimatedTrafficLights: number;
  previousDistanceKm?: number;
  previousDurationMinutes?: number;
  previousDieselCost?: number;
  stopCount: number;
  departureTime: string;
  estimatedFinishTime: string;
  stopSchedule: StopScheduleItem[];
}

export interface AppEvents {
  [key: string]: unknown;
  'nav:tab-changed': { tab: NavigationTab };
  'map:clicked': { coordinate: Coordinate };
  'map:close-requested': void;
  'map:layers-changed': { layers: MapLayerOptions };
  'map:store-details-changed': { details: StoreMapDetails | null };
  'map:visibility-changed': {
    isOpen: boolean;
    title: string;
    subtitle: string;
    showOptimizeAction: boolean;
  };
  'matrix:row-add-requested': void;
  'matrix:row-reorder-requested': { fromIndex: number; toIndex: number };
  'matrix:column-add-requested': void;
  'matrix:row-remove-requested': { rowId: string };
  'matrix:row-optimize-requested': { rowId: string };
  'matrix:apply-trial-requested': { rowId: string; storeIds: string[] };
  'matrix:optimize-all-requested': void;
  'matrix:optimize-mode-changed': { redistributeAcrossDrivers: boolean };
  'matrix:endpoints-changed': { startId: string; endId: string };
  'matrix:row-selected': { rowId: string };
  'matrix:row-driver-changed': { rowId: string; driverId: string | null };
  'matrix:cell-store-changed': {
    rowId: string;
    columnIndex: number;
    storeId: string | null;
  };
  'matrix:store-append-requested': {
    rowId: string;
    storeId: string;
  };
  'matrix:store-remove-requested': {
    rowId: string;
    storeIndex: number;
  };
  'matrix:store-move-requested': {
    fromRowId: string;
    fromIndex: number;
    toRowId: string;
    toIndex: number;
  };
  'matrix:store-weight-changed': {
    rowId: string;
    storeIndex: number;
    weightKg: number | null;
  };
  'matrix:store-inspected': {
    rowId: string;
    storeIndex: number;
  };
  'matrix:randomize-weights-requested': void;
  'matrix:changed': {
    rows: ReadonlyArray<DriverRouteAssignment>;
    activeRowId: string | null;
    columnCount: number;
    optimizingRowIds: ReadonlyArray<string>;
    updatingMetricRowIds: ReadonlyArray<string>;
    rowMetrics: Record<string, RowRouteMetrics>;
    rowTrials: Record<string, RouteTrialEntry[]>;
    globalStartId: string;
    globalEndId: string;
    redistributeAcrossDrivers: boolean;
  };
  'itinerary:save-requested': { date: string; overwrite?: boolean };
  'itinerary:saved': { date: string; overwritten: boolean };
  'itinerary:overwrite-confirmation-needed': {
    date: string;
    existingKm: number;
    existingDiesel: number;
  };
  'itinerary:load-requested': { itineraryId: string };
  'itinerary:loaded': { itineraryId: string; date: string };
  'itinerary:delete-requested': { itineraryId: string };
  'itineraries:changed': { itineraries: ReadonlyArray<DailyItinerary> };
  'waypoints:changed': { waypoints: ReadonlyArray<Waypoint> };
  'route:optimize-requested': void;
  'route:calculating': { message: string };
  'route:calculated': { routePlan: RoutePlan };
  'route:cleared': void;
  'store:address-preview-requested': {
    name: string;
    address: string;
    streetNumber: string;
  };
  'store:address-resolved': { fullAddress: string };
  'store:create-requested': {
    name: string;
    address: string;
    streetNumber: string;
    receivingStartTime: string;
  };
  'store:update-requested': {
    storeId: string;
    name: string;
    address: string;
    streetNumber: string;
    receivingStartTime: string;
  };
  'store:delete-requested': { storeId: string };
  'stores:changed': { stores: ReadonlyArray<Store> };
  'driver:origin-preview-requested': {
    address: string;
    streetNumber: string;
  };
  'driver:origin-resolved': { fullAddress: string };
  'driver:create-requested': {
    name: string;
    licenseCategory: string;
    plate: string;
    phone: string;
    truckProfile: TruckProfile;
    originAddress: string;
    originNumber: string;
  };
  'driver:update-requested': {
    driverId: string;
    name: string;
    licenseCategory: string;
    plate: string;
    phone: string;
    truckProfile: TruckProfile;
    originAddress: string;
    originNumber: string;
  };
  'driver:delete-requested': { driverId: string };
  'drivers:changed': {
    drivers: ReadonlyArray<Driver>;
    selectedDriverId: string | null;
  };
  'settings:hq-preview-requested': {
    name: string;
    address: string;
    streetNumber: string;
  };
  'settings:hq-resolved': { fullAddress: string };
  'settings:hq-save-requested': {
    name: string;
    address: string;
    streetNumber: string;
  };
  'settings:hq-clear-requested': void;
  'settings:fuel-save-requested': {
    dieselPricePerLiter: number;
    truckKmPerLiter: number;
    unloadingMinutesPerStore: number;
  };
  'settings:changed': { settings: AppSettings };
  'app:error': { message: string };
}
