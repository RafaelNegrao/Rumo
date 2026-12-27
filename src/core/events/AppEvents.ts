import { AiProviderType, AppSettings } from '../../domain/models/AppSettings';
import { Coordinate } from '../../domain/models/Coordinate';
import { GeocodingSuggestion } from '../../domain/interfaces/IGeocoder';
import { DailyItinerary } from '../../domain/models/DailyItinerary';
import { Driver } from '../../domain/models/Driver';
import { DriverRouteAssignment } from '../../domain/models/DriverRouteAssignment';
import { RoutePlan } from '../../domain/models/RoutePlan';
import { Store } from '../../domain/models/Store';
import { TruckProfile } from '../../domain/models/TruckProfile';
import { Waypoint } from '../../domain/models/Waypoint';

export type NavigationTab =
  | 'home'
  | 'routes'
  | 'itineraries'
  | 'stores'
  | 'drivers'
  | 'settings';

export type MapStyleMode = 'streets' | 'satellite' | 'gps-3d' | 'dark';

export interface MapLayerOptions {
  showFlow: boolean;
  showTraffic: boolean;
  showTrafficLights: boolean;
  showAlerts: boolean;
  showSchedule: boolean;
}

export interface RouteScheduleOverlay {
  departureTime: string;
  estimatedFinishTime: string;
  returnTravelMinutes?: number;
  unloadingMinutesPerStore?: number;
  stops: ReadonlyArray<StopScheduleItem>;
}

export interface StoreDriverHistoryEntry {
  driverName: string;
  count: number;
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
  waitMinutes?: number;
  lat: number;
  lng: number;
  driverHistory?: ReadonlyArray<StoreDriverHistoryEntry>;
}

export type OptimizationPriority =
  | 'balanced'
  | 'shortest'
  | 'cheapest'
  | 'fewest-lights'
  | 'fastest';

export type ThinkingEffortLevel = 1 | 2 | 3 | 4 | 5;

export interface DailyOrderItem {
  storeId: string;
  weightKg: number;
}

export interface StopScheduleItem {
  order: number;
  name: string;
  eta: string;
  opensAt: string | null;
  waitMinutes: number;
  travelMinutes?: number;
}

export interface RouteTrialEntry {
  id: string;
  label: string;
  storeIds: string[];
  storeNames: string[];
  totalDistanceKm: number;
  estimatedDurationMinutes: number;
  totalWaitMinutes?: number;
  openingInversionMinutes?: number;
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
  totalWaitMinutes?: number;
  openingInversionMinutes?: number;
  estimatedDieselCost: number;
  estimatedTrafficLights: number;
  previousDistanceKm?: number;
  previousDurationMinutes?: number;
  previousDieselCost?: number;
  stopCount: number;
  departureTime: string;
  estimatedFinishTime: string;
  returnTravelMinutes?: number;
  stopSchedule: StopScheduleItem[];
}

export interface AiChatActionLog {
  type: string;
  summary: string;
  ok: boolean;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  providerLabel?: string;
  actions?: ReadonlyArray<AiChatActionLog>;
  isError?: boolean;
}

export interface AppEvents {
  [key: string]: unknown;
  'nav:tab-changed': { tab: NavigationTab };
  'chat:toggle-requested': void;
  'chat:close-requested': void;
  'chat:visibility-changed': { isOpen: boolean };
  'chat:send-requested': { text: string };
  'chat:clear-requested': void;
  'chat:state-changed': {
    messages: ReadonlyArray<AiChatMessage>;
    isSending: boolean;
    providerLabel: string;
  };
  'map:clicked': { coordinate: Coordinate };
  'map:close-requested': void;
  'map:layers-changed': { layers: MapLayerOptions };
  'map:style-changed': { style: MapStyleMode };
  'map:store-details-changed': { details: StoreMapDetails | null };
  'map:route-schedule-changed': { schedule: RouteScheduleOverlay | null };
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
  'optimize:modal-open-requested': void;
  'matrix:optimize-mode-changed': { redistributeAcrossDrivers: boolean };
  'matrix:optimization-priority-changed': { priority: OptimizationPriority };
  'matrix:thinking-effort-changed': { thinkingEffort: ThinkingEffortLevel };
  'matrix:respect-receiving-hours-changed': { respectReceivingHours: boolean };
  'matrix:keep-same-region-changed': { keepSameRegion: boolean };
  'matrix:balance-stores-changed': { balanceStoresAcrossDrivers: boolean };
  'matrix:prefer-habitual-driver-changed': { preferHabitualDriver: boolean };
  'matrix:learn-from-history-changed': { learnFromHistory: boolean };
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
  'matrix:store-insert-requested': {
    rowId: string;
    storeId: string;
    index: number;
    weightKg: number | null;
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
  'matrix:daily-order-inspected': {
    storeId: string;
    weightKg: number | null;
  };
  'matrix:randomize-weights-requested': void;
  'matrix:simulate-daily-orders-requested': void;
  'matrix:view-day-stores-map-requested': void;
  'matrix:daily-orders-organize-requested': {
    date: string;
    vehicleCount: number;
  };
  'matrix:daily-orders-changed': { orders: ReadonlyArray<DailyOrderItem> };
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
    optimizationPriority: OptimizationPriority;
    thinkingEffort: ThinkingEffortLevel;
    respectReceivingHours: boolean;
    keepSameRegion: boolean;
    balanceStoresAcrossDrivers: boolean;
    preferHabitualDriver: boolean;
    learnFromHistory: boolean;
    isDirty: boolean;
  };
  'matrix:date-change-requested': { targetDate: string; currentDate: string };
  'matrix:date-switch-confirmed': {
    targetDate: string;
    currentDate: string;
    action: 'save' | 'discard';
  };
  'matrix:date-changed': { date: string; loadedFromItinerary: boolean };
  'itinerary:unsaved-changes-confirmation-needed': {
    currentDate: string;
    targetDate: string;
  };
  'itinerary:save-requested': { date: string; overwrite?: boolean };
  'itinerary:saved': { date: string; overwritten: boolean };
  'itinerary:overwrite-confirmation-needed': {
    date: string;
    existingKm: number;
    existingDiesel: number;
  };
  'itinerary:load-requested': { itineraryId: string };
  'itinerary:loaded': {
    itineraryId: string;
    date: string;
    historicalDriverNames?: Record<string, string>;
    historicalStoreNames?: Record<string, string>;
  };
  'itinerary:delete-confirmation-needed': {
    itineraryId: string;
    date: string;
    totalKm: number;
    totalDiesel: number;
  };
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
  'store:address-suggest-requested': {
    query: string;
  };
  'store:address-suggestions-updated': {
    suggestions: ReadonlyArray<GeocodingSuggestion>;
  };
  'store:address-suggestion-selected': {
    name: string;
    suggestion: GeocodingSuggestion;
  };
  'store:address-resolved': { fullAddress: string };
  'store:address-picked-from-map': { fullAddress: string };
  'store:editing-changed': { isEditing: boolean; storeId?: string | null };
  'store:view-on-map-requested': { storeId: string };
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
  'store:delete-confirmation-needed': {
    storeId: string;
    name: string;
    address: string;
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
    departureTime: string;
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
    departureTime: string;
  };
  'driver:delete-confirmation-needed': {
    driverId: string;
    name: string;
    plate: string;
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
    defaultVehicleCapacityKg: number;
    defaultDepartureTime: string;
    defaultMapCity: string;
  };
  'settings:ai-save-requested': {
    aiProvider: AiProviderType;
    aiModel: string;
    aiApiKey: string;
  };
  'settings:changed': { settings: AppSettings };
  'app:error': { message: string };
}
