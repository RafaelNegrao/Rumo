import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/main.css';

import { DriverController } from './application/DriverController';
import { RouteMatrixController } from './application/RouteMatrixController';
import { SettingsController } from './application/SettingsController';
import { StoreController } from './application/StoreController';
import { AppEvents } from './core/events/AppEvents';
import { EventBus } from './core/events/EventBus';
import { AppSettings, AppSettingsProps } from './domain/models/AppSettings';
import {
  DailyItinerary,
  DailyItineraryProps,
} from './domain/models/DailyItinerary';
import { Driver, DriverProps } from './domain/models/Driver';
import {
  DriverRouteAssignment,
  DriverRouteAssignmentProps,
} from './domain/models/DriverRouteAssignment';
import { Store, StoreProps } from './domain/models/Store';
import { NominatimGeocoder } from './infrastructure/geocoding/NominatimGeocoder';
import { GeminiRouteOptimizer } from './infrastructure/optimization/GeminiRouteOptimizer';
import { TruckRouteOptimizer } from './infrastructure/optimization/TruckRouteOptimizer';
import { OsrmRoutingProvider } from './infrastructure/routing/OsrmRoutingProvider';
import { LocalStorageRepository } from './infrastructure/storage/LocalStorageRepository';
import { StoragePrefixMigrator } from './infrastructure/storage/StoragePrefixMigrator';
import { DriversView } from './presentation/DriversView';
import { ItinerariesView } from './presentation/ItinerariesView';
import { MapPanelView } from './presentation/MapPanelView';
import { NavigationRailView } from './presentation/NavigationRailView';
import { NotificationView } from './presentation/NotificationView';
import { RouteMatrixView } from './presentation/RouteMatrixView';
import { SettingsView } from './presentation/SettingsView';
import { StoresView } from './presentation/StoresView';
import { TitlebarView } from './presentation/TitlebarView';

function bootstrap(): void {
  new StoragePrefixMigrator('routefy:', 'rumo:').migrate();

  const eventBus = new EventBus<AppEvents>();

  const fallbackOptimizer = new TruckRouteOptimizer();
  const geminiApiKey = import.meta.env.VITE_GEMINI_API_KEY ?? '';
  const geminiModel = import.meta.env.VITE_GEMINI_MODEL ?? 'gemini-3-flash-preview';
  const optimizer = new GeminiRouteOptimizer(
    geminiApiKey,
    fallbackOptimizer,
    geminiModel
  );
  const routingProvider = new OsrmRoutingProvider();
  const geocoder = new NominatimGeocoder();

  const storeRepository = new LocalStorageRepository<Store>(
    'rumo:stores',
    (raw) => new Store(raw as StoreProps)
  );
  const driverRepository = new LocalStorageRepository<Driver>(
    'rumo:drivers',
    (raw) => new Driver(raw as DriverProps)
  );
  const matrixRepository = new LocalStorageRepository<DriverRouteAssignment>(
    'rumo:matrix',
    (raw) => new DriverRouteAssignment(raw as DriverRouteAssignmentProps)
  );
  const itineraryRepository = new LocalStorageRepository<DailyItinerary>(
    'rumo:itineraries',
    (raw) => new DailyItinerary(raw as DailyItineraryProps)
  );
  const settingsRepository = new LocalStorageRepository<AppSettings>(
    'rumo:settings',
    (raw) => new AppSettings(raw as AppSettingsProps)
  );

  const storeController = new StoreController(eventBus, storeRepository, geocoder);
  const driverController = new DriverController(eventBus, driverRepository, geocoder);
  const settingsController = new SettingsController(
    eventBus,
    settingsRepository,
    geocoder
  );
  const matrixController = new RouteMatrixController(
    eventBus,
    matrixRepository,
    itineraryRepository,
    optimizer,
    optimizer,
    routingProvider,
    geocoder
  );

  new TitlebarView('titlebar');
  new NotificationView(eventBus);
  new NavigationRailView('nav-rail', eventBus);
  new RouteMatrixView('routes-section', eventBus);
  new ItinerariesView('itineraries-section', eventBus);
  new StoresView('stores-section', eventBus);
  new DriversView('drivers-section', eventBus);
  new SettingsView('settings-section', eventBus);
  new MapPanelView('map-panel', 'map', eventBus);

  settingsController.initialize();
  storeController.initialize();
  driverController.initialize();
  matrixController.initialize();
}

bootstrap();
