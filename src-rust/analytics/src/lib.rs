use napi::Error;
use napi_derive::napi;
use rusqlite::{Connection, params};
use std::{
    collections::{HashMap, HashSet},
    io::ErrorKind::NotFound,
    path::PathBuf,
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicI64, Ordering},
        mpsc,
    },
    thread::spawn,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use url_parser::parse_url;

struct LastEntry {
    id: i64,
    host: String,
    path: String,
    instant: Instant,
}

static LAST_ENTRY: LazyLock<Mutex<Option<LastEntry>>> = LazyLock::new(|| Mutex::new(None));
static UNREGISTERED_DOMAIN_DURATION: AtomicI64 = AtomicI64::new(0);
static TIME_OFFSET_MILLIS: AtomicI64 = AtomicI64::new(0);

const MILLIS_PER_DAY: i64 = 86_400_000;
const ALLOWED_DOMAINS: [&str; 5] = [
    "kirka.io",
    "snipers.io",
    "ask101math.com",
    "fpsiogame.com",
    "cloudconverts.com",
];

fn napi_err<E: std::fmt::Display>(e: E) -> Error {
    Error::from_reason(e.to_string())
}

fn get_timestamp() -> i64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(elapsed) => elapsed.as_millis() as i64,
        Err(before_epoch) => -(before_epoch.duration().as_millis() as i64),
    }
}

fn get_db_path() -> std::io::Result<PathBuf> {
    let mut path = dirs::document_dir()
        .ok_or_else(|| std::io::Error::new(NotFound, "Documents folder not found"))?;
    path.push("RedlineClient");
    std::fs::create_dir_all(&path)?;
    path.push("analytics.sqlite");
    Ok(path)
}

fn establish_connection() -> napi::Result<Connection> {
    let path = get_db_path().map_err(napi_err)?;
    let conn = Connection::open(path).map_err(napi_err)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS entries (
            id INTEGER PRIMARY KEY,
            host TEXT NOT NULL,
            path TEXT NOT NULL,
            duration INTEGER DEFAULT 0,
            timestamp INTEGER NOT NULL
        );",
    )
    .map_err(napi_err)?;
    Ok(conn)
}

#[napi]
pub fn set_time_offset(offset: i64) {
    TIME_OFFSET_MILLIS.store(offset * 60 * 60 * 1000, Ordering::Relaxed);
}

fn spawn_write(write: impl FnOnce() -> napi::Result<()> + Send + 'static) {
    spawn(write);
}

#[napi]
pub fn set_entry(url: String) {
    let last_entry = &*LAST_ENTRY;

    spawn_write(move || {
        let conn = establish_connection()?;
        let instant_now = Instant::now();

        let (host, _, path, _, _) = parse_url(&url).map_err(napi_err)?;

        let mut last_entry_lock = last_entry.lock().map_err(napi_err)?;

        if let Some(ref last) = *last_entry_lock {
            let duration = instant_now.duration_since(last.instant).as_millis() as i64;

            if ALLOWED_DOMAINS.contains(&host.as_str()) {
                if last.host == host && last.path == path {
                    *last_entry_lock = Some(LastEntry {
                        id: last.id,
                        host: last.host.clone(),
                        path: last.path.clone(),
                        instant: instant_now,
                    });
                    return Ok(());
                }

                let total_duration =
                    duration + UNREGISTERED_DOMAIN_DURATION.load(Ordering::Relaxed);

                conn.execute(
                    "UPDATE entries SET duration = ?1 WHERE id = ?2",
                    params![total_duration, last.id],
                )
                .map_err(napi_err)?;

                UNREGISTERED_DOMAIN_DURATION.store(0, Ordering::Relaxed);

                conn.execute(
                    "INSERT INTO entries (host, path, duration, timestamp) VALUES (?1, ?2, 0, ?3)",
                    params![host, path, get_timestamp()],
                )
                .map_err(napi_err)?;

                let id = conn.last_insert_rowid();

                *last_entry_lock = Some(LastEntry {
                    id,
                    host,
                    path,
                    instant: instant_now,
                });
            } else {
                UNREGISTERED_DOMAIN_DURATION.fetch_add(duration, Ordering::Relaxed);
                *last_entry_lock = Some(LastEntry {
                    id: last.id,
                    host: last.host.clone(),
                    path: last.path.clone(),
                    instant: instant_now,
                });
            }
        } else if ALLOWED_DOMAINS.contains(&host.as_str()) {
            conn.execute(
                "INSERT INTO entries (host, path, duration, timestamp) VALUES (?1, ?2, 0, ?3)",
                params![host, path, get_timestamp()],
            )
            .map_err(napi_err)?;

            let id = conn.last_insert_rowid();

            *last_entry_lock = Some(LastEntry {
                id,
                host,
                path,
                instant: instant_now,
            });
        } else {
            UNREGISTERED_DOMAIN_DURATION.store(0, Ordering::Relaxed);
        }

        Ok(())
    });
}

#[napi]
pub fn set_last_entry() {
    let last_entry = &*LAST_ENTRY;

    spawn_write(move || {
        let conn = establish_connection()?;
        let now = Instant::now();

        let mut last_entry_lock = last_entry.lock().map_err(napi_err)?;
        if let Some(ref last) = *last_entry_lock {
            let duration = now.duration_since(last.instant).as_millis() as i64;

            conn.execute(
                "UPDATE entries SET duration = COALESCE(duration, 0) + ?1 WHERE id = ?2",
                params![duration, last.id],
            )
            .map_err(napi_err)?;
        }

        *last_entry_lock = None;

        Ok(())
    });
}

#[napi(object)]
pub struct Entry {
    pub host: String,
    pub path: String,
    pub duration: i64,
    pub timestamp: i64,
}

#[napi(object)]
pub struct DailyAnalytics {
    pub date: i64,
    pub total_time_spent: i64,
    pub game_time_spent: i64,
}

#[napi(object)]
pub struct AnalyticsReport {
    pub total_time_spent: i64,
    pub total_game_time_spent: i64,
    pub time_spent_per_host: HashMap<String, i64>,
    pub week_data: Vec<DailyAnalytics>,
    pub entries_per_region: HashMap<String, i64>,
    pub time_spent_per_region: HashMap<String, i64>,
    pub total_games_played: i64,
}

#[napi]
pub fn get_all_data() -> napi::Result<AnalyticsReport> {
    let (tx, rx) = mpsc::channel();

    spawn(move || {
        let report = prepare_data();
        let _ = tx.send(report);
    });

    rx.recv().map_err(napi_err)?
}

fn prepare_data() -> napi::Result<AnalyticsReport> {
    let conn = establish_connection()?;

    let mut stmt = conn
        .prepare("SELECT host, path, duration, timestamp FROM entries")
        .map_err(napi_err)?;

    let entry_iter = stmt
        .query_map([], |row| {
            Ok(Entry {
                host: row.get(0)?,
                path: row.get(1)?,
                duration: row.get(2)?,
                timestamp: row.get(3)?,
            })
        })
        .map_err(napi_err)?;

    let mut total_time_spent = 0;
    let mut total_game_time_spent = 0;
    let mut time_spent_per_host: HashMap<String, i64> = HashMap::new();
    let mut daily_map: HashMap<i64, (i64, i64)> = HashMap::new();
    let mut entries_per_region: HashMap<String, i64> = HashMap::new();
    let mut time_spent_per_region: HashMap<String, i64> = HashMap::new();
    let mut region_id_tracker: HashMap<String, HashSet<String>> = HashMap::new();
    let mut unique_ids: HashSet<String> = HashSet::new();

    for entry_result in entry_iter {
        let entry = entry_result.map_err(napi_err)?;
        total_time_spent += entry.duration;
        *time_spent_per_host.entry(entry.host.clone()).or_insert(0) += entry.duration;

        let day = (entry.timestamp + TIME_OFFSET_MILLIS.load(Ordering::Relaxed)) / MILLIS_PER_DAY;

        let (total, game) = daily_map.entry(day).or_insert((0, 0));

        *total += entry.duration;
        if entry.path.starts_with("/games/") {
            *game += entry.duration;

            total_game_time_spent += entry.duration;

            if let Some((region, id)) = extract_region_and_id(&entry.path) {
                unique_ids.insert(id.clone());

                let ids = region_id_tracker.entry(region.clone()).or_default();
                if ids.insert(id.clone()) {
                    *entries_per_region.entry(region.clone()).or_insert(0) += 1;
                }
                *time_spent_per_region.entry(region.clone()).or_insert(0) += entry.duration;
            }
        }
    }

    let mut week_data: Vec<DailyAnalytics> = daily_map
        .into_iter()
        .map(|(date, (total, game))| DailyAnalytics {
            date,
            total_time_spent: total,
            game_time_spent: game,
        })
        .collect();

    week_data.sort_by_key(|a| std::cmp::Reverse(a.date));
    week_data.truncate(7);

    Ok(AnalyticsReport {
        total_time_spent,
        total_game_time_spent,
        time_spent_per_host,
        week_data,
        entries_per_region,
        time_spent_per_region,
        total_games_played: unique_ids.len() as i64,
    })
}

fn extract_region_and_id(path: &str) -> Option<(String, String)> {
    // /games/<region>~<id>
    let prefix = "/games/";
    if let Some(pos) = path.find(prefix) {
        let after = &path[pos + prefix.len()..];
        if let Some((region, id)) = after.split_once("~") {
            return Some((region.to_string(), id.to_string()));
        }
    }
    None
}
