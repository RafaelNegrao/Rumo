import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/main.css';

import { AiChatController } from './application/AiChatController';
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
import { AiChatClient } from './infrastructure/ai/AiChatClient';
import { AiFallbackChain } from './infrastructure/ai/AiFallbackChain';
import { NominatimGeocoder } from './infrastructure/geocoding/NominatimGeocoder';
import { GeminiRouteOptimizer } from './infrastructure/optimization/GeminiRouteOptimizer';
import { TruckRouteOptimizer } from './infrastructure/optimization/TruckRouteOptimizer';
import { OsrmRoutingProvider } from './infrastructure/routing/OsrmRoutingProvider';
import { SqliteKeyValueStore } from './infrastructure/storage/SqliteKeyValueStore';
import { SqliteRepository } from './infrastructure/storage/SqliteRepository';
import { SqliteStorageClient } from './infrastructure/storage/SqliteStorageClient';
import { StoragePrefixMigrator } from './infrastructure/storage/StoragePrefixMigrator';
import { AiChatView } from './presentation/AiChatView';
import { DriversView } from './presentation/DriversView';
import { HomeView } from './presentation/HomeView';
import { ItinerariesView } from './presentation/ItinerariesView';
import { MapPanelView } from './presentation/MapPanelView';
import { NavigationRailView } from './presentation/NavigationRailView';
import { NotificationView } from './presentation/NotificationView';
import { OptimizeModalView } from './presentation/OptimizeModalView';
import { RouteMatrixView } from './presentation/RouteMatrixView';
import { SettingsView } from './presentation/SettingsView';
import { StoresView } from './presentation/StoresView';
import { TitlebarView } from './presentation/TitlebarView';

async function bootstrap(): Promise<void> {
  new StoragePrefixMigrator('routefy:', 'rumo:').migrate();

  const sqliteClient = new SqliteStorageClient();
  await sqliteClient.initialize();

  const eventBus = new EventBus<AppEvents>();

  const fallbackOptimizer = new TruckRouteOptimizer();
  const geminiApiKey = import.meta.env.VITE_GEMINI_API_KEY ?? '';
  const geminiModel = import.meta.env.VITE_GEMINI_MODEL ?? 'gemini-3-flash-preview';
  const groqApiKey = import.meta.env.VITE_GROQ_API_KEY ?? '';
  const groqModel = import.meta.env.VITE_GROQ_MODEL ?? 'openai/gpt-oss-120b';
  const aiFallbackChain = new AiFallbackChain(
    geminiApiKey,
    groqApiKey,
    geminiModel,
    groqModel
  );
  const optimizer = new GeminiRouteOptimizer(
    aiFallbackChain,
    fallbackOptimizer
  );
  const routingProvider = new OsrmRoutingProvider();
  const geocoder = new NominatimGeocoder();

  const stateStore = new SqliteKeyValueStore(sqliteClient);

  const storeRepository = new SqliteRepository<Store>(
    sqliteClient,
    'stores',
    (raw) => new Store(raw as StoreProps)
  );
  const driverRepository = new SqliteRepository<Driver>(
    sqliteClient,
    'drivers',
    (raw) => new Driver(raw as DriverProps)
  );
  const matrixRepository = new SqliteRepository<DriverRouteAssignment>(
    sqliteClient,
    'matrix',
    (raw) => new DriverRouteAssignment(raw as DriverRouteAssignmentProps)
  );
  const itineraryRepository = new SqliteRepository<DailyItinerary>(
    sqliteClient,
    'itineraries',
    (raw) => new DailyItinerary(raw as DailyItineraryProps)
  );
  const settingsRepository = new SqliteRepository<AppSettings>(
    sqliteClient,
    'settings',
    (raw) => new AppSettings(raw as AppSettingsProps)
  );

  const storeController = new StoreController(
    eventBus,
    storeRepository,
    geocoder,
    stateStore
  );
  const driverController = new DriverController(
    eventBus,
    driverRepository,
    geocoder,
    stateStore
  );
  const settingsController = new SettingsController(
    eventBus,
    settingsRepository,
    geocoder,
    stateStore
  );
  const matrixController = new RouteMatrixController(
    eventBus,
    matrixRepository,
    itineraryRepository,
    optimizer,
    optimizer,
    routingProvider,
    geocoder,
    stateStore
  );

  const chatClient = new AiChatClient(aiFallbackChain);
  const chatController = new AiChatController(eventBus, chatClient);

  new TitlebarView('titlebar');
  new NotificationView(eventBus);
  new OptimizeModalView(eventBus);
  new NavigationRailView('nav-rail', eventBus);
  new AiChatView('ai-chat-panel', eventBus);
  new HomeView('home-section', eventBus);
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
  chatController.initialize();
}

void bootstrap();
