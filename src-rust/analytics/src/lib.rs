use napi::{Env, Error, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use rusqlite::{Connection, params};
use std::{
    collections::{HashMap, HashSet},
    io::ErrorKind::NotFound,
    path::PathBuf,
    sync::{LazyLock, mpsc},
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

enum Command {
    SetTimeOffset(i64),
    SetEntry {
        url: String,
        instant: Instant,
        timestamp: i64,
    },
    Finish(Instant, mpsc::Sender<napi::Result<()>>),
    Report(mpsc::Sender<napi::Result<AnalyticsReport>>),
}

static WORKER: LazyLock<mpsc::Sender<Command>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::channel();

    spawn(move || {
        let mut worker = Worker::default();
        for command in rx {
            let _ = worker.handle(command);
        }
    });

    tx
});

#[derive(Default)]
struct Worker {
    conn: Option<Connection>,
    last_entry: Option<LastEntry>,
    unregistered_duration: i64,
    time_offset_millis: i64,
}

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

impl Worker {
    fn connection(&mut self) -> napi::Result<&Connection> {
        match &mut self.conn {
            Some(conn) => Ok(conn),
            slot => Ok(slot.insert(establish_connection()?)),
        }
    }

    fn handle(&mut self, command: Command) -> napi::Result<()> {
        match command {
            Command::SetTimeOffset(offset) => self.time_offset_millis = offset,
            Command::SetEntry {
                url,
                instant,
                timestamp,
            } => self.set_entry(&url, instant, timestamp)?,
            Command::Finish(now, reply) => {
                let _ = reply.send(self.finish(now));
            }
            Command::Report(reply) => {
                let offset = self.time_offset_millis;
                let pending = self.last_entry.as_ref().map(|last| {
                    let duration = Instant::now()
                        .saturating_duration_since(last.instant)
                        .as_millis() as i64;
                    (last.id, duration + self.unregistered_duration)
                });
                let report = self
                    .connection()
                    .and_then(|conn| prepare_data(conn, offset, pending));
                let _ = reply.send(report);
            }
        }

        Ok(())
    }

    fn finish(&mut self, now: Instant) -> napi::Result<()> {
        if let Some(last) = &self.last_entry {
            let duration = now.duration_since(last.instant).as_millis() as i64;
            let id = last.id;
            self.connection()?
                .execute(
                    "UPDATE entries SET duration = COALESCE(duration, 0) + ?1 WHERE id = ?2",
                    params![duration, id],
                )
                .map_err(napi_err)?;
            self.last_entry = None;
        }

        Ok(())
    }

    fn set_entry(&mut self, url: &str, instant: Instant, timestamp: i64) -> napi::Result<()> {
        let (host, _, path, _, _) = parse_url(url).map_err(napi_err)?;
        let allowed = ALLOWED_DOMAINS.contains(&host.as_str());

        if let Some(last) = &mut self.last_entry {
            let duration = instant.duration_since(last.instant).as_millis() as i64;
            if !allowed {
                self.unregistered_duration += duration;
                last.instant = instant;
                return Ok(());
            }
            if last.host == host && last.path == path {
                return Ok(());
            }

            let id = last.id;
            let total_duration = duration + self.unregistered_duration;
            self.connection()?
                .execute(
                    "UPDATE entries SET duration = ?1 WHERE id = ?2",
                    params![total_duration, id],
                )
                .map_err(napi_err)?;
            self.unregistered_duration = 0;
        } else if !allowed {
            self.unregistered_duration = 0;
            return Ok(());
        }

        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO entries (host, path, duration, timestamp) VALUES (?1, ?2, 0, ?3)",
            params![host, path, timestamp],
        )
        .map_err(napi_err)?;
        self.last_entry = Some(LastEntry {
            id: conn.last_insert_rowid(),
            host,
            path,
            instant,
        });

        Ok(())
    }
}

#[napi]
pub fn set_time_offset(offset_minutes: i64) -> napi::Result<()> {
    WORKER
        .send(Command::SetTimeOffset(offset_minutes * 60_000))
        .map_err(napi_err)
}

#[napi]
pub fn set_entry(url: String) -> napi::Result<()> {
    WORKER
        .send(Command::SetEntry {
            url,
            instant: Instant::now(),
            timestamp: get_timestamp(),
        })
        .map_err(napi_err)
}

#[napi]
pub fn set_last_entry() -> napi::Result<()> {
    let (tx, rx) = mpsc::channel();
    WORKER
        .send(Command::Finish(Instant::now(), tx))
        .map_err(napi_err)?;

    rx.recv().map_err(napi_err)?
}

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

pub struct ReportTask(mpsc::Receiver<napi::Result<AnalyticsReport>>);

impl Task for ReportTask {
    type Output = AnalyticsReport;
    type JsValue = AnalyticsReport;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        self.0.recv().map_err(napi_err)?
    }

    fn resolve(&mut self, _env: Env, report: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(report)
    }
}

#[napi(ts_return_type = "Promise<AnalyticsReport>")]
pub fn get_all_data() -> napi::Result<AsyncTask<ReportTask>> {
    let (tx, rx) = mpsc::channel();

    WORKER.send(Command::Report(tx)).map_err(napi_err)?;

    Ok(AsyncTask::new(ReportTask(rx)))
}

fn prepare_data(
    conn: &Connection,
    offset: i64,
    pending: Option<(i64, i64)>,
) -> napi::Result<AnalyticsReport> {
    let mut stmt = conn
        .prepare("SELECT id, host, path, duration, timestamp FROM entries")
        .map_err(napi_err)?;

    let entry_iter = stmt
        .query_map([], |row| {
            let id: i64 = row.get(0)?;
            let mut duration: i64 = row.get(3)?;
            if let Some((pending_id, pending_duration)) = pending
                && id == pending_id
            {
                duration += pending_duration;
            }
            Ok(Entry {
                host: row.get(1)?,
                path: row.get(2)?,
                duration,
                timestamp: row.get(4)?,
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

        let day = (entry.timestamp + offset) / MILLIS_PER_DAY;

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
