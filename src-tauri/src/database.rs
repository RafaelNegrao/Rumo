use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSnapshot {
    pub db_path: String,
    pub stores: Vec<Value>,
    pub drivers: Vec<Value>,
    pub matrix: Vec<Value>,
    pub itineraries: Vec<Value>,
    pub settings: Vec<Value>,
    pub state: Map<String, Value>,
}

pub struct Database {
    conn: Mutex<Connection>,
    db_path: PathBuf,
}

impl Database {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(app_data_dir)
            .map_err(|e| format!("Failed to create AppData directory: {e}"))?;

        let db_path = app_data_dir.join("rumo.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS stores (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL,
                name TEXT NOT NULL,
                address TEXT NOT NULL,
                receiving_start_time TEXT,
                lat REAL,
                lng REAL
            );

            CREATE TABLE IF NOT EXISTS drivers (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL,
                name TEXT NOT NULL,
                license_category TEXT NOT NULL,
                plate TEXT NOT NULL,
                phone TEXT NOT NULL,
                weight_tons REAL NOT NULL,
                custom_origin_json TEXT
            );

            CREATE TABLE IF NOT EXISTS matrix_rows (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL,
                driver_id TEXT,
                store_ids_json TEXT NOT NULL,
                store_weights_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS itineraries (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL,
                date TEXT NOT NULL,
                saved_at TEXT NOT NULL,
                routes_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                headquarters_json TEXT,
                diesel_price_per_liter REAL NOT NULL,
                truck_km_per_liter REAL NOT NULL,
                unloading_minutes_per_store INTEGER NOT NULL,
                default_vehicle_capacity_kg INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_state (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
            db_path,
        })
    }

    pub fn path_string(&self) -> String {
        self.db_path.to_string_lossy().to_string()
    }

    pub fn load_snapshot(&self) -> Result<DatabaseSnapshot, String> {
        let conn = self.conn.lock().map_err(|_| "Database lock poisoned")?;

        let stores = Self::load_stores(&conn)?;
        let drivers = Self::load_drivers(&conn)?;
        let matrix = Self::load_matrix(&conn)?;
        let itineraries = Self::load_itineraries(&conn)?;
        let settings = Self::load_settings(&conn)?;
        let state = Self::load_state(&conn)?;

        Ok(DatabaseSnapshot {
            db_path: self.path_string(),
            stores,
            drivers,
            matrix,
            itineraries,
            settings,
            state,
        })
    }

    pub fn save_collection(&self, collection: &str, items: &[Value]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "Database lock poisoned")?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        match collection {
            "stores" => Self::replace_stores(&tx, items)?,
            "drivers" => Self::replace_drivers(&tx, items)?,
            "matrix" => Self::replace_matrix(&tx, items)?,
            "itineraries" => Self::replace_itineraries(&tx, items)?,
            "settings" => Self::replace_settings(&tx, items)?,
            other => return Err(format!("Unknown collection: {other}")),
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit transaction: {e}"))
    }

    pub fn set_state(&self, key: &str, value: &Value) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "Database lock poisoned")?;
        let serialized = serde_json::to_string(value)
            .map_err(|e| format!("Failed to serialize state value: {e}"))?;

        conn.execute(
            "INSERT INTO app_state (key, value_json) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, serialized],
        )
        .map_err(|e| format!("Failed to save state key '{key}': {e}"))?;

        Ok(())
    }

    pub fn delete_state(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "Database lock poisoned")?;
        conn.execute("DELETE FROM app_state WHERE key = ?1", params![key])
            .map_err(|e| format!("Failed to delete state key '{key}': {e}"))?;
        Ok(())
    }

    fn load_stores(conn: &Connection) -> Result<Vec<Value>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, name, address, receiving_start_time, lat, lng
                 FROM stores ORDER BY position ASC",
            )
            .map_err(|e| format!("Failed to query stores: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let name: String = row.get(1)?;
                let address: String = row.get(2)?;
                let receiving_start_time: Option<String> = row.get(3)?;
                let lat: Option<f64> = row.get(4)?;
                let lng: Option<f64> = row.get(5)?;

                let coordinate = match (lat, lng) {
                    (Some(lat), Some(lng)) => json!({ "lat": lat, "lng": lng }),
                    _ => Value::Null,
                };

                Ok(json!({
                    "id": id,
                    "name": name,
                    "address": address,
                    "receivingStartTime": receiving_start_time,
                    "coordinate": coordinate,
                }))
            })
            .map_err(|e| format!("Failed to map stores: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read stores: {e}"))
    }

    fn load_drivers(conn: &Connection) -> Result<Vec<Value>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, name, license_category, plate, phone, weight_tons, custom_origin_json
                 FROM drivers ORDER BY position ASC",
            )
            .map_err(|e| format!("Failed to query drivers: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let name: String = row.get(1)?;
                let license_category: String = row.get(2)?;
                let plate: String = row.get(3)?;
                let phone: String = row.get(4)?;
                let weight_tons: f64 = row.get(5)?;
                let custom_origin_json: Option<String> = row.get(6)?;

                let custom_origin = custom_origin_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                    .unwrap_or(Value::Null);

                Ok(json!({
                    "id": id,
                    "name": name,
                    "licenseCategory": license_category,
                    "plate": plate,
                    "phone": phone,
                    "truckProfile": { "weightTons": weight_tons },
                    "customOrigin": custom_origin,
                }))
            })
            .map_err(|e| format!("Failed to map drivers: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read drivers: {e}"))
    }

    fn load_matrix(conn: &Connection) -> Result<Vec<Value>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, driver_id, store_ids_json, store_weights_json
                 FROM matrix_rows ORDER BY position ASC",
            )
            .map_err(|e| format!("Failed to query matrix_rows: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let driver_id: Option<String> = row.get(1)?;
                let store_ids_json: String = row.get(2)?;
                let store_weights_json: String = row.get(3)?;

                let store_ids =
                    serde_json::from_str::<Value>(&store_ids_json).unwrap_or_else(|_| json!([]));
                let store_weights = serde_json::from_str::<Value>(&store_weights_json)
                    .unwrap_or_else(|_| json!([]));

                Ok(json!({
                    "id": id,
                    "driverId": driver_id,
                    "storeIds": store_ids,
                    "storeWeights": store_weights,
                }))
            })
            .map_err(|e| format!("Failed to map matrix_rows: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read matrix_rows: {e}"))
    }

    fn load_itineraries(conn: &Connection) -> Result<Vec<Value>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, date, saved_at, routes_json
                 FROM itineraries ORDER BY position ASC",
            )
            .map_err(|e| format!("Failed to query itineraries: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let date: String = row.get(1)?;
                let saved_at: String = row.get(2)?;
                let routes_json: String = row.get(3)?;

                let routes =
                    serde_json::from_str::<Value>(&routes_json).unwrap_or_else(|_| json!([]));

                Ok(json!({
                    "id": id,
                    "date": date,
                    "savedAt": saved_at,
                    "routes": routes,
                }))
            })
            .map_err(|e| format!("Failed to map itineraries: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read itineraries: {e}"))
    }

    fn load_settings(conn: &Connection) -> Result<Vec<Value>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT headquarters_json, diesel_price_per_liter, truck_km_per_liter,
                        unloading_minutes_per_store, default_vehicle_capacity_kg
                 FROM app_settings WHERE id = 1",
            )
            .map_err(|e| format!("Failed to query app_settings: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let hq_json: Option<String> = row.get(0)?;
                let diesel_price: f64 = row.get(1)?;
                let km_per_liter: f64 = row.get(2)?;
                let unloading_minutes: i64 = row.get(3)?;
                let default_capacity_kg: i64 = row.get(4)?;

                let headquarters = hq_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                    .unwrap_or(Value::Null);

                Ok(json!({
                    "headquarters": headquarters,
                    "dieselPricePerLiter": diesel_price,
                    "truckKmPerLiter": km_per_liter,
                    "unloadingMinutesPerStore": unloading_minutes,
                    "defaultVehicleCapacityKg": default_capacity_kg,
                }))
            })
            .map_err(|e| format!("Failed to map app_settings: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read app_settings: {e}"))
    }

    fn load_state(conn: &Connection) -> Result<Map<String, Value>, String> {
        let mut stmt = conn
            .prepare("SELECT key, value_json FROM app_state")
            .map_err(|e| format!("Failed to query app_state: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let key: String = row.get(0)?;
                let raw: String = row.get(1)?;
                let parsed = serde_json::from_str::<Value>(&raw).unwrap_or(Value::String(raw));
                Ok((key, parsed))
            })
            .map_err(|e| format!("Failed to map app_state: {e}"))?;

        let mut map = Map::new();
        for entry in rows {
            let (key, value) = entry.map_err(|e| format!("Failed to read app_state: {e}"))?;
            map.insert(key, value);
        }
        Ok(map)
    }

    fn replace_stores(tx: &rusqlite::Transaction<'_>, items: &[Value]) -> Result<(), String> {
        tx.execute("DELETE FROM stores", [])
            .map_err(|e| format!("Failed to clear stores: {e}"))?;

        let mut stmt = tx
            .prepare(
                "INSERT INTO stores (id, position, name, address, receiving_start_time, lat, lng)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|e| format!("Failed to prepare stores insert: {e}"))?;

        for (index, item) in items.iter().enumerate() {
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let name = item.get("name").and_then(Value::as_str).unwrap_or_default();
            let address = item
                .get("address")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let receiving_start_time = item
                .get("receivingStartTime")
                .and_then(Value::as_str)
                .map(str::to_string);
            let coord = item.get("coordinate");
            let lat = coord.and_then(|c| c.get("lat")).and_then(Value::as_f64);
            let lng = coord.and_then(|c| c.get("lng")).and_then(Value::as_f64);

            stmt.execute(params![
                id,
                index as i64,
                name,
                address,
                receiving_start_time,
                lat,
                lng
            ])
            .map_err(|e| format!("Failed to insert store '{id}': {e}"))?;
        }

        Ok(())
    }

    fn replace_drivers(tx: &rusqlite::Transaction<'_>, items: &[Value]) -> Result<(), String> {
        tx.execute("DELETE FROM drivers", [])
            .map_err(|e| format!("Failed to clear drivers: {e}"))?;

        let mut stmt = tx
            .prepare(
                "INSERT INTO drivers (id, position, name, license_category, plate, phone, weight_tons, custom_origin_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(|e| format!("Failed to prepare drivers insert: {e}"))?;

        for (index, item) in items.iter().enumerate() {
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let name = item.get("name").and_then(Value::as_str).unwrap_or_default();
            let license_category = item
                .get("licenseCategory")
                .and_then(Value::as_str)
                .unwrap_or("E");
            let plate = item
                .get("plate")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let phone = item
                .get("phone")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let weight_tons = item
                .get("truckProfile")
                .and_then(|p| p.get("weightTons"))
                .and_then(Value::as_f64)
                .unwrap_or(2.0);
            let custom_origin_json = match item.get("customOrigin") {
                Some(origin) if !origin.is_null() => serde_json::to_string(origin).ok(),
                _ => None,
            };

            stmt.execute(params![
                id,
                index as i64,
                name,
                license_category,
                plate,
                phone,
                weight_tons,
                custom_origin_json
            ])
            .map_err(|e| format!("Failed to insert driver '{id}': {e}"))?;
        }

        Ok(())
    }

    fn replace_matrix(tx: &rusqlite::Transaction<'_>, items: &[Value]) -> Result<(), String> {
        tx.execute("DELETE FROM matrix_rows", [])
            .map_err(|e| format!("Failed to clear matrix_rows: {e}"))?;

        let mut stmt = tx
            .prepare(
                "INSERT INTO matrix_rows (id, position, driver_id, store_ids_json, store_weights_json)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .map_err(|e| format!("Failed to prepare matrix_rows insert: {e}"))?;

        for (index, item) in items.iter().enumerate() {
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let driver_id = item
                .get("driverId")
                .and_then(Value::as_str)
                .map(str::to_string);
            let store_ids_json = serde_json::to_string(
                item.get("storeIds").unwrap_or(&json!([])),
            )
            .unwrap_or_else(|_| "[]".to_string());
            let store_weights_json = serde_json::to_string(
                item.get("storeWeights").unwrap_or(&json!([])),
            )
            .unwrap_or_else(|_| "[]".to_string());

            stmt.execute(params![
                id,
                index as i64,
                driver_id,
                store_ids_json,
                store_weights_json
            ])
            .map_err(|e| format!("Failed to insert matrix row '{id}': {e}"))?;
        }

        Ok(())
    }

    fn replace_itineraries(
        tx: &rusqlite::Transaction<'_>,
        items: &[Value],
    ) -> Result<(), String> {
        tx.execute("DELETE FROM itineraries", [])
            .map_err(|e| format!("Failed to clear itineraries: {e}"))?;

        let mut stmt = tx
            .prepare(
                "INSERT INTO itineraries (id, position, date, saved_at, routes_json)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .map_err(|e| format!("Failed to prepare itineraries insert: {e}"))?;

        for (index, item) in items.iter().enumerate() {
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let date = item.get("date").and_then(Value::as_str).unwrap_or_default();
            let saved_at = item
                .get("savedAt")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let routes_json =
                serde_json::to_string(item.get("routes").unwrap_or(&json!([])))
                    .unwrap_or_else(|_| "[]".to_string());

            stmt.execute(params![id, index as i64, date, saved_at, routes_json])
                .map_err(|e| format!("Failed to insert itinerary '{id}': {e}"))?;
        }

        Ok(())
    }

    fn replace_settings(tx: &rusqlite::Transaction<'_>, items: &[Value]) -> Result<(), String> {
        tx.execute("DELETE FROM app_settings", [])
            .map_err(|e| format!("Failed to clear app_settings: {e}"))?;

        let Some(item) = items.first() else {
            return Ok(());
        };

        let headquarters_json = match item.get("headquarters") {
            Some(hq) if !hq.is_null() => serde_json::to_string(hq).ok(),
            _ => None,
        };
        let diesel_price = item
            .get("dieselPricePerLiter")
            .and_then(Value::as_f64)
            .unwrap_or(6.2);
        let km_per_liter = item
            .get("truckKmPerLiter")
            .and_then(Value::as_f64)
            .unwrap_or(3.5);
        let unloading_minutes = item
            .get("unloadingMinutesPerStore")
            .and_then(Value::as_i64)
            .unwrap_or(20);
        let default_capacity_kg = item
            .get("defaultVehicleCapacityKg")
            .and_then(Value::as_i64)
            .unwrap_or(2000);

        tx.execute(
            "INSERT INTO app_settings (
                id, headquarters_json, diesel_price_per_liter, truck_km_per_liter,
                unloading_minutes_per_store, default_vehicle_capacity_kg
            ) VALUES (1, ?1, ?2, ?3, ?4, ?5)",
            params![
                headquarters_json,
                diesel_price,
                km_per_liter,
                unloading_minutes,
                default_capacity_kg
            ],
        )
        .map_err(|e| format!("Failed to insert app_settings: {e}"))?;

        Ok(())
    }
}
