use napi::{Error, Result};
use napi_derive::napi;
use std::{
    collections::HashMap,
    io::{Read, Write},
    process,
    sync::{LazyLock, Mutex},
    thread::{sleep, spawn},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[cfg(windows)]
use std::fs::{File, OpenOptions};

#[cfg(unix)]
use std::{env, os::unix::net::UnixStream};

use url_parser::parse_url;

#[cfg(windows)]
type Pipe = File;
#[cfg(unix)]
type Pipe = UnixStream;

#[derive(Clone)]
struct Drpc {
    start_ts: u64,
    join_btn: bool,
    pending: bool,
    state: String,
    details: String,
    join_url: String,

    pid: u32,
    version_text: String,
}

static INSTANCE: Mutex<Option<Drpc>> = Mutex::new(None);

const CLIENT_ID: &str = "1385893715519864933";
static STATIC_LINKS: LazyLock<HashMap<&'static str, &'static str>> = LazyLock::new(|| {
    HashMap::from([
        ("/", "Viewing main lobby"),
        ("/auth", "Viewing authentication page"),
        ("/levels", "Viewing level tracker"),
        ("/hub/leaderboard", "Viewing player leaderboard"),
        ("/hub/clans/champions-league", "Viewing clan leaderboard"),
        (
            "/hub/ranked/leaderboard-point3v3",
            "Viewing ranked leaderboard: Point 3v3",
        ),
        (
            "/hub/ranked/leaderboard-sad",
            "Viewing ranked leaderboard: Search And Destroy",
        ),
        (
            "/hub/ranked/leaderboard-1v1",
            "Viewing ranked leaderboard: 1v1",
        ),
        ("/hub/clans/my-clan", "Viewing their clan"),
        ("/hub/market", "Viewing market"),
        ("/hub/live", "Viewing videos"),
        ("/hub/news", "Viewing news"),
        ("/hub/terms", "Viewing terms of service"),
        ("/store", "Viewing store"),
        ("/servers/main", "Viewing servers"),
        ("/servers/parkour", "Viewing parkour servers"),
        ("/servers/custom", "Viewing custom servers"),
        ("/quests/hourly", "Viewing hourly quests"),
        ("/friends", "Viewing their friends"),
        ("/inventory", "Viewing their inventory"),
        ("/daily-streak", "Viewing their daily streak"),
    ])
});

fn get_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn napi_err<E: std::fmt::Display>(e: E) -> Error {
    Error::from_reason(e.to_string())
}

fn send_packet(pipe: &mut Pipe, opcode: u32, json: &str) -> std::io::Result<()> {
    let mut p = Vec::new();
    p.extend_from_slice(&opcode.to_le_bytes());
    p.extend_from_slice(&(json.len() as u32).to_le_bytes());
    p.extend_from_slice(json.as_bytes());

    pipe.write_all(&p)
}

fn open_pipe() -> std::io::Result<Pipe> {
    #[cfg(windows)]
    {
        for i in 0..=10 {
            let pipe_path = format!(r"\\?\pipe\discord-ipc-{}", i);
            if let Ok(pipe) = OpenOptions::new().read(true).write(true).open(&pipe_path) {
                return Ok(pipe);
            }
        }
    }

    #[cfg(unix)]
    {
        let mut paths = vec![];

        if let Ok(xdg) = env::var("XDG_RUNTIME_DIR") {
            for i in 0..=10 {
                paths.push(format!("{}/discord-ipc-{}", xdg, i));
            }
        }

        for i in 0..=10 {
            paths.push(format!("/tmp/discord-ipc-{}", i));
        }

        let temp_dir = env::temp_dir();
        for i in 0..=10 {
            paths.push(
                temp_dir
                    .join(format!("discord-ipc-{}", i))
                    .to_string_lossy()
                    .to_string(),
            );
        }

        for pipe_path in paths {
            if let Ok(pipe) = UnixStream::connect(&pipe_path) {
                return Ok(pipe);
            }
        }
    }

    Err(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "Discord IPC not found",
    ))
}

fn connect_to_discord() -> std::io::Result<Pipe> {
    let mut pipe = open_pipe()?;
    #[cfg(unix)]
    {
        let timeout = Some(Duration::from_secs(5));
        pipe.set_read_timeout(timeout)?;
        pipe.set_write_timeout(timeout)?;
    }
    let handshake = format!(r#"{{"v": 1, "client_id": "{CLIENT_ID}"}}"#);
    send_packet(&mut pipe, 0, &handshake)?;
    read_response(&mut pipe)?;

    Ok(pipe)
}

// Consume the complete reply so Discord's outgoing buffer cannot fill up.
fn read_response(pipe: &mut Pipe) -> std::io::Result<()> {
    let mut opcode = [0; 4];
    let mut length = [0; 4];
    pipe.read_exact(&mut opcode)?;
    pipe.read_exact(&mut length)?;
    let len = u32::from_le_bytes(length);
    if u32::from_le_bytes(opcode) != 1 || len > 1024 * 1024 {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut body = vec![0; len as usize];

    pipe.read_exact(&mut body)
}

fn activity_updater() {
    loop {
        if let Ok(mut pipe) = connect_to_discord() {
            let mut last_update: Option<Instant> = None;
            loop {
                // Keep all pipe I/O outside the lock used by Electron.
                let snapshot = {
                    let Ok(mut instance) = INSTANCE.lock() else {
                        return;
                    };
                    let Some(drpc) = instance.as_mut() else {
                        return;
                    };
                    let interval = Duration::from_secs(if drpc.pending { 2 } else { 20 });
                    if last_update.is_none_or(|last| last.elapsed() >= interval) {
                        drpc.pending = false;
                        Some(drpc.clone())
                    } else {
                        None
                    }
                };
                if let Some(activity) = snapshot {
                    if update_activity(&mut pipe, &activity).is_err() {
                        break;
                    }
                    last_update = Some(Instant::now());
                }
                sleep(Duration::from_millis(500));
            }
        }
        sleep(Duration::from_secs(5));
    }
}

#[napi]
pub fn init(join_btn: bool, initial_url: String, version: String) -> Result<()> {
    let mut instance = INSTANCE.lock().map_err(napi_err)?;
    if instance.is_some() {
        return Ok(());
    }

    let mut drpc = Drpc {
        start_ts: get_timestamp(),
        join_btn,
        pending: false,
        state: "Playing Kirka.io".to_string(),
        details: String::new(),
        join_url: "redline://".to_string(),
        pid: process::id(),
        version_text: format!("Redline Client v{}", version),
    };
    set_status_internal(&mut drpc, &initial_url)?;

    *instance = Some(drpc);
    spawn(activity_updater);

    Ok(())
}

fn set_status_internal(drpc: &mut Drpc, url: &str) -> Result<()> {
    let (host, _, path, _, _) = parse_url(url).map_err(napi_err)?;

    drpc.state = if path.starts_with("/games") {
        let server = path
            .split("/")
            .nth(2)
            .unwrap_or_default()
            .split("~")
            .next()
            .unwrap_or_default();
        format!("Playing a match on the {} server", server)
    } else if path.starts_with("/profile") {
        let profile_id = path.split("/").nth(2).unwrap_or_default();
        format!("Viewing player profile with ID {}", profile_id)
    } else if path.starts_with("/___lobby___") {
        let lobby = path
            .split("/")
            .nth(2)
            .unwrap_or_default()
            .split("~")
            .next()
            .unwrap_or_default();
        format!("In the {} lobby", lobby)
    } else {
        STATIC_LINKS
            .get(path.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| "Playing Kirka.io".to_string())
    };

    drpc.details = host.to_string();
    drpc.join_url = if path == "/" {
        "redline://".to_string()
    } else {
        format!("redline://?url={}", path)
    };

    Ok(())
}

#[napi]
pub fn set_status(url: String) -> Result<()> {
    let mut instance = INSTANCE.lock().map_err(napi_err)?;

    let Some(drpc) = instance.as_mut() else {
        return Ok(());
    };

    set_status_internal(drpc, &url)?;

    drpc.pending = true;

    Ok(())
}

fn update_activity(pipe: &mut Pipe, drpc: &Drpc) -> std::io::Result<()> {
    let mut buttons = vec![(
        "Download Client".to_string(),
        "https://tricko.pro/redline".to_string(),
    )];

    if drpc.join_btn {
        buttons.insert(0, ("Join Game".to_string(), drpc.join_url.clone()));
    } else {
        buttons.push((
            "Community Server".to_string(),
            "https://discord.gg/cTE6CVuGen".to_string(),
        ));
    }

    let mut buttons_json = String::new();
    for (i, (label, url)) in buttons.iter().enumerate() {
        if i > 0 {
            buttons_json.push(',');
        }
        buttons_json.push_str(&format!(r#"{{"label":"{label}","url":"{url}"}}"#));
    }

    let json = format!(
        r#"{{
            "cmd": "SET_ACTIVITY",
            "args": {{
                "pid": {},
                "activity": {{
                    "state": "{}",
                    "details": "{}",
                    "timestamps": {{ "start": {} }},
                    "assets": {{
                        "large_image": "redline",
                        "large_text": "{}"
                    }},
                    "buttons": [{}]
                }}
            }},
            "nonce": "{}"
        }}"#,
        drpc.pid,
        drpc.state,
        drpc.details,
        drpc.start_ts,
        drpc.version_text,
        buttons_json,
        get_timestamp(),
    );

    send_packet(pipe, 1, &json)?;
    read_response(pipe)
}

#[napi]
pub fn set_join_button(enable: bool) -> Result<()> {
    let mut instance = INSTANCE.lock().map_err(napi_err)?;

    let Some(drpc) = instance.as_mut() else {
        return Ok(());
    };

    drpc.join_btn = enable;
    drpc.pending = true;

    Ok(())
}
