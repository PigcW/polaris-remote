use alacritty_terminal::event::VoidListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::{Config as TermConfig, Term};
use alacritty_terminal::vte::ansi::{Processor, StdSyncHandler};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};

const VERSION: &str = "0.1.0";
const MAX_RAW_SCROLLBACK: usize = 131_072;
const PTY_WRITE_POLL_TIMEOUT_MS: i32 = 2000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn clamp_cols(cols: u16) -> u16 {
    cols.clamp(10, 500)
}

fn clamp_rows(rows: u16) -> u16 {
    rows.clamp(4, 200)
}

#[derive(Clone, Copy)]
struct PtyDimensions {
    cols: usize,
    lines: usize,
}

impl PtyDimensions {
    fn new(cols: u16, rows: u16) -> Self {
        Self {
            cols: clamp_cols(cols) as usize,
            lines: clamp_rows(rows) as usize,
        }
    }
}

impl Dimensions for PtyDimensions {
    fn total_lines(&self) -> usize {
        self.lines
    }
    fn screen_lines(&self) -> usize {
        self.lines
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

fn append_ring_bytes(buf: &mut Vec<u8>, chunk: &[u8], limit: usize) {
    if chunk.len() >= limit {
        buf.clear();
        buf.extend_from_slice(&chunk[chunk.len() - limit..]);
        return;
    }
    if buf.len() + chunk.len() > limit {
        let drop_len = buf.len() + chunk.len() - limit;
        buf.drain(..drop_len);
    }
    buf.extend_from_slice(chunk);
}

fn render_vt_snapshot(term: &Term<VoidListener>) -> String {
    let grid = term.grid();
    let cols = grid.columns();
    let lines = grid.screen_lines();
    let mut rows_out: Vec<String> = Vec::with_capacity(lines);
    for line_idx in 0..lines {
        let line = Line(line_idx as i32);
        let mut row = String::with_capacity(cols);
        for col_idx in 0..cols {
            let cell = &grid[line][Column(col_idx)];
            if cell.c != '\0' {
                row.push(cell.c);
            }
        }
        rows_out.push(row.trim_end().to_string());
    }
    while rows_out.last().map(|s| s.is_empty()).unwrap_or(false) {
        rows_out.pop();
    }
    rows_out.join("\r\n")
}

struct SessionState {
    id: String,
    name: String,
    program: String,
    cwd: String,
    cols: u16,
    rows: u16,
    attached: bool,
    exited: bool,
    exit_code: Option<i32>,
    created_at: u64,
    last_activity_at: u64,
    master: Box<dyn MasterPty + Send>,
    writer: Mutex<Box<dyn Write + Send>>,
    #[cfg(unix)]
    master_fd: Option<i32>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    term: Mutex<Term<VoidListener>>,
    processor: Mutex<Processor<StdSyncHandler>>,
    raw_scrollback: Mutex<Vec<u8>>,
}

#[derive(Serialize)]
struct SessionSummary {
    id: String,
    name: String,
    #[serde(rename = "isTmux")]
    is_tmux: bool,
    #[serde(rename = "isPty")]
    is_pty: bool,
    windows: u32,
    attached: bool,
    cols: u16,
    rows: u16,
    cwd: String,
    shell: String,
    #[serde(rename = "createdAt")]
    created_at: u64,
    #[serde(rename = "lastActivityAt")]
    last_activity_at: u64,
}

#[derive(Deserialize)]
struct RpcRequest {
    #[serde(rename = "reqId")]
    req_id: Option<String>,
    cmd: String,
    id: Option<String>,
    name: Option<String>,
    cwd: Option<String>,
    program: Option<String>,
    args: Option<Vec<String>>,
    cols: Option<u16>,
    rows: Option<u16>,
    d: Option<String>,
    replay: Option<bool>,
}

type SubscriberList = Arc<Mutex<Vec<Arc<Mutex<UnixStream>>>>>;

#[cfg(unix)]
fn wait_fd_writable_and_write(fd: Option<i32>, writer: &Mutex<Box<dyn Write + Send>>, data: &[u8]) -> Result<(), String> {
    if let Some(raw_fd) = fd {
        let mut offset = 0usize;
        while offset < data.len() {
            let mut pfd = libc::pollfd {
                fd: raw_fd,
                events: libc::POLLOUT,
                revents: 0,
            };
            let rc = unsafe { libc::poll(&mut pfd, 1, PTY_WRITE_POLL_TIMEOUT_MS) };
            if rc < 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::EINTR) {
                    continue;
                }
                return Err(format!("pty_poll_error: {err}"));
            }
            if rc == 0 {
                return Err("pty_write_timeout_xoff".to_string());
            }
            let chunk_end = (offset + 4096).min(data.len());
            let mut w = writer.lock().map_err(|_| "writer_lock_poisoned".to_string())?;
            w.write_all(&data[offset..chunk_end])
                .map_err(|e| format!("pty_write_error: {e}"))?;
            w.flush().ok();
            offset = chunk_end;
        }
        return Ok(());
    }
    let mut w = writer.lock().map_err(|_| "writer_lock_poisoned".to_string())?;
    w.write_all(data).map_err(|e| format!("pty_write_error: {e}"))?;
    w.flush().ok();
    Ok(())
}

fn broadcast_event(subscribers: &SubscriberList, payload: &Value) {
    let line = format!("{}\n", payload);
    let bytes = line.as_bytes();
    let mut guard = match subscribers.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    guard.retain(|stream_arc| {
        if let Ok(mut s) = stream_arc.lock() {
            if s.write_all(bytes).is_ok() {
                let _ = s.flush();
                return true;
            }
        }
        false
    });
}

fn default_shell() -> String {
    if let Ok(sh) = std::env::var("SHELL") {
        if !sh.trim().is_empty() && Path::new(&sh).exists() {
            return sh;
        }
    }
    for cand in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
        if Path::new(cand).exists() {
            return cand.to_string();
        }
    }
    "/bin/sh".to_string()
}

fn resolve_cwd(raw: Option<&str>) -> String {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let candidate = match raw {
        None | Some("") | Some("~") => home.clone(),
        Some(s) if s.starts_with("~/") => PathBuf::from(&home).join(&s[2..]).to_string_lossy().to_string(),
        Some(s) => s.to_string(),
    };
    if Path::new(&candidate).is_dir() {
        candidate
    } else {
        home
    }
}

fn handle_request(
    req: RpcRequest,
    sessions: &Arc<Mutex<HashMap<String, Arc<Mutex<SessionState>>>>>,
    subscribers: &SubscriberList,
) -> Value {
    match req.cmd.as_str() {
        "ping" => {
            let count = sessions
                .lock()
                .map(|m| m.values().filter(|s| s.lock().map(|x| !x.exited).unwrap_or(false)).count())
                .unwrap_or(0);
            json!({
                "ok": true,
                "version": VERSION,
                "backend": "rust-daemon",
                "sessions": count
            })
        }
        "list" => {
            let mut items: Vec<SessionSummary> = Vec::new();
            if let Ok(map) = sessions.lock() {
                for s_arc in map.values() {
                    if let Ok(s) = s_arc.lock() {
                        if s.exited {
                            continue;
                        }
                        items.push(SessionSummary {
                            id: s.id.clone(),
                            name: s.name.clone(),
                            is_tmux: false,
                            is_pty: true,
                            windows: 1,
                            attached: s.attached,
                            cols: s.cols,
                            rows: s.rows,
                            cwd: s.cwd.clone(),
                            shell: s.program.clone(),
                            created_at: s.created_at,
                            last_activity_at: s.last_activity_at,
                        });
                    }
                }
            }
            json!({ "ok": true, "sessions": items })
        }
        "open" => {
            let id = req
                .id
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("term_{}", now_ms()));
            let cols = clamp_cols(req.cols.unwrap_or(100));
            let rows = clamp_rows(req.rows.unwrap_or(30));

            if let Ok(map) = sessions.lock() {
                if let Some(existing) = map.get(&id).cloned() {
                    if let Ok(mut s) = existing.lock() {
                        if !s.exited {
                            s.attached = true;
                            if s.cols != cols || s.rows != rows {
                                s.cols = cols;
                                s.rows = rows;
                                let _ = s.master.resize(PtySize {
                                    rows,
                                    cols,
                                    pixel_width: 0,
                                    pixel_height: 0,
                                });
                                if let Ok(mut t) = s.term.lock() {
                                    t.resize(PtyDimensions::new(cols, rows));
                                }
                            }
                            let raw = s
                                .raw_scrollback
                                .lock()
                                .map(|b| String::from_utf8_lossy(&b).to_string())
                                .unwrap_or_default();
                            let vt = s
                                .term
                                .lock()
                                .map(|t| render_vt_snapshot(&t))
                                .unwrap_or_default();
                            return json!({
                                "ok": true,
                                "termId": s.id,
                                "name": s.name,
                                "shell": s.program,
                                "cwd": s.cwd,
                                "cols": s.cols,
                                "rows": s.rows,
                                "isTmux": false,
                                "isPty": true,
                                "attached": true,
                                "scrollback": raw,
                                "vtSnapshot": vt
                            });
                        }
                    }
                }
            }

            let cwd = resolve_cwd(req.cwd.as_deref());
            let program = req
                .program
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(default_shell);
            let args = req.args.clone().unwrap_or_else(|| {
                if program.ends_with("zsh") || program.ends_with("bash") {
                    vec!["-il".to_string()]
                } else {
                    vec!["-i".to_string()]
                }
            });
            let name = req
                .name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| id.clone());

            let pty_system = native_pty_system();
            let pair = match pty_system.openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            }) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "error": format!("openpty_failed: {e}") }),
            };

            let mut cmd_builder = CommandBuilder::new(&program);
            for a in &args {
                cmd_builder.arg(a);
            }
            cmd_builder.cwd(&cwd);
            cmd_builder.env("TERM", "xterm-256color");
            cmd_builder.env("COLORTERM", "truecolor");
            cmd_builder.env("LANG", std::env::var("LANG").unwrap_or_else(|_| "en_US.UTF-8".to_string()));
            cmd_builder.env("EASYREMOTE_SESSION", &name);

            let child = match pair.slave.spawn_command(cmd_builder) {
                Ok(c) => c,
                Err(e) => return json!({ "ok": false, "error": format!("spawn_failed: {e}") }),
            };
            drop(pair.slave);

            let reader = match pair.master.try_clone_reader() {
                Ok(r) => r,
                Err(e) => return json!({ "ok": false, "error": format!("reader_failed: {e}") }),
            };
            let writer = match pair.master.take_writer() {
                Ok(w) => w,
                Err(e) => return json!({ "ok": false, "error": format!("writer_failed: {e}") }),
            };
            #[cfg(unix)]
            let master_fd = pair.master.as_raw_fd();

            let mut term_cfg = TermConfig::default();
            term_cfg.scrolling_history = 5000;
            let term = Term::new(term_cfg, &PtyDimensions::new(cols, rows), VoidListener);

            let ts = now_ms();
            let sess_arc = Arc::new(Mutex::new(SessionState {
                id: id.clone(),
                name: name.clone(),
                program: program.clone(),
                cwd: cwd.clone(),
                cols,
                rows,
                attached: true,
                exited: false,
                exit_code: None,
                created_at: ts,
                last_activity_at: ts,
                master: pair.master,
                writer: Mutex::new(writer),
                #[cfg(unix)]
                master_fd,
                child: Mutex::new(child),
                term: Mutex::new(term),
                processor: Mutex::new(Processor::new()),
                raw_scrollback: Mutex::new(Vec::with_capacity(8192)),
            }));

            if let Ok(mut map) = sessions.lock() {
                map.insert(id.clone(), sess_arc.clone());
            }

            let sessions_ref = sessions.clone();
            let subs_ref = subscribers.clone();
            let sess_id = id.clone();
            thread::spawn(move || {
                let mut reader = reader;
                let mut buf = [0u8; 8192];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let chunk = &buf[..n];
                            if let Ok(mut s) = sess_arc.lock() {
                                s.last_activity_at = now_ms();
                                if let (Ok(mut term), Ok(mut proc)) = (s.term.lock(), s.processor.lock()) {
                                    proc.advance(&mut *term, chunk);
                                }
                                if let Ok(mut sb) = s.raw_scrollback.lock() {
                                    append_ring_bytes(&mut sb, chunk, MAX_RAW_SCROLLBACK);
                                }
                            }
                            broadcast_event(
                                &subs_ref,
                                &json!({
                                    "t": "o",
                                    "id": sess_id,
                                    "d": B64.encode(chunk)
                                }),
                            );
                        }
                        Err(_) => break,
                    }
                }

                let code = if let Ok(mut s) = sess_arc.lock() {
                    let exit_c = s
                        .child
                        .lock()
                        .ok()
                        .and_then(|mut c| c.wait().ok())
                        .map(|st| st.exit_code() as i32)
                        .unwrap_or(0);
                    s.exited = true;
                    s.exit_code = Some(exit_c);
                    exit_c
                } else {
                    0
                };
                if let Ok(mut map) = sessions_ref.lock() {
                    map.remove(&sess_id);
                }
                broadcast_event(
                    &subs_ref,
                    &json!({
                        "t": "e",
                        "id": sess_id,
                        "code": code
                    }),
                );
            });

            json!({
                "ok": true,
                "termId": id,
                "name": name,
                "shell": program,
                "cwd": cwd,
                "cols": cols,
                "rows": rows,
                "isTmux": false,
                "isPty": true,
                "attached": true,
                "scrollback": ""
            })
        }
        "attach" => {
            let id = req.id.unwrap_or_default();
            let sess_arc = sessions.lock().ok().and_then(|m| m.get(&id).cloned());
            let Some(sess_arc) = sess_arc else {
                return json!({ "ok": false, "error": "terminal_not_found" });
            };
            let Ok(mut s) = sess_arc.lock() else {
                return json!({ "ok": false, "error": "session_lock_error" });
            };
            if s.exited {
                return json!({ "ok": false, "error": "terminal_exited" });
            }
            s.attached = true;
            if let (Some(c), Some(r)) = (req.cols, req.rows) {
                let nc = clamp_cols(c);
                let nr = clamp_rows(r);
                s.cols = nc;
                s.rows = nr;
                let _ = s.master.resize(PtySize {
                    rows: nr,
                    cols: nc,
                    pixel_width: 0,
                    pixel_height: 0,
                });
                if let Ok(mut t) = s.term.lock() {
                    t.resize(PtyDimensions::new(nc, nr));
                }
            }
            let replay = req.replay.unwrap_or(true);
            let raw = if replay {
                s.raw_scrollback
                    .lock()
                    .map(|b| String::from_utf8_lossy(&b).to_string())
                    .unwrap_or_default()
            } else {
                String::new()
            };
            let vt = if replay {
                s.term.lock().map(|t| render_vt_snapshot(&t)).unwrap_or_default()
            } else {
                String::new()
            };
            json!({
                "ok": true,
                "termId": s.id,
                "name": s.name,
                "shell": s.program,
                "cwd": s.cwd,
                "cols": s.cols,
                "rows": s.rows,
                "isTmux": false,
                "isPty": true,
                "attached": true,
                "scrollback": if !raw.is_empty() { raw } else { vt.clone() },
                "vtSnapshot": vt
            })
        }
        "write" => {
            let id = req.id.unwrap_or_default();
            let sess_arc = sessions.lock().ok().and_then(|m| m.get(&id).cloned());
            let Some(sess_arc) = sess_arc else {
                return json!({ "ok": false, "error": "terminal_not_found" });
            };
            let raw_b64 = req.d.unwrap_or_default();
            let bytes = match B64.decode(raw_b64.as_bytes()) {
                Ok(b) => b,
                Err(_) => return json!({ "ok": false, "error": "invalid_base64" }),
            };
            let Ok(mut s) = sess_arc.lock() else {
                return json!({ "ok": false, "error": "session_lock_error" });
            };
            if s.exited {
                return json!({ "ok": false, "error": "terminal_not_found" });
            }
            s.last_activity_at = now_ms();
            #[cfg(unix)]
            let res = wait_fd_writable_and_write(s.master_fd, &s.writer, &bytes);
            #[cfg(not(unix))]
            let res = s
                .writer
                .lock()
                .map_err(|_| "writer_lock".to_string())
                .and_then(|mut w| w.write_all(&bytes).map_err(|e| format!("pty_write_error: {e}")));
            match res {
                Ok(_) => json!({ "ok": true }),
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "resize" => {
            let id = req.id.unwrap_or_default();
            let sess_arc = sessions.lock().ok().and_then(|m| m.get(&id).cloned());
            let Some(sess_arc) = sess_arc else {
                return json!({ "ok": false, "error": "terminal_not_found" });
            };
            let Ok(mut s) = sess_arc.lock() else {
                return json!({ "ok": false, "error": "session_lock_error" });
            };
            if s.exited {
                return json!({ "ok": false, "error": "terminal_not_found" });
            }
            let nc = clamp_cols(req.cols.unwrap_or(s.cols));
            let nr = clamp_rows(req.rows.unwrap_or(s.rows));
            s.cols = nc;
            s.rows = nr;
            let _ = s.master.resize(PtySize {
                rows: nr,
                cols: nc,
                pixel_width: 0,
                pixel_height: 0,
            });
            if let Ok(mut t) = s.term.lock() {
                t.resize(PtyDimensions::new(nc, nr));
            }
            json!({ "ok": true, "termId": s.id, "cols": nc, "rows": nr })
        }
        "rename" => {
            let id = req.id.unwrap_or_default();
            let clean = req.name.unwrap_or_default().trim().chars().take(48).collect::<String>();
            if clean.is_empty() {
                return json!({ "ok": false, "error": "invalid_name" });
            }
            let sess_arc = sessions.lock().ok().and_then(|m| m.get(&id).cloned());
            let Some(sess_arc) = sess_arc else {
                return json!({ "ok": false, "error": "terminal_not_found" });
            };
            if let Ok(mut s) = sess_arc.lock() {
                s.name = clean.clone();
                return json!({ "ok": true, "termId": s.id, "name": clean });
            }
            json!({ "ok": false, "error": "session_lock_error" })
        }
        "detach" => {
            let id = req.id.unwrap_or_default();
            let sess_arc = sessions.lock().ok().and_then(|m| m.get(&id).cloned());
            let Some(sess_arc) = sess_arc else {
                return json!({ "ok": false, "error": "terminal_not_found" });
            };
            if let Ok(mut s) = sess_arc.lock() {
                s.attached = false;
                return json!({ "ok": true, "termId": s.id, "attached": false });
            }
            json!({ "ok": false, "error": "session_lock_error" })
        }
        "kill" => {
            let id = req.id.unwrap_or_default();
            let sess_arc = sessions.lock().ok().and_then(|mut m| m.remove(&id));
            if let Some(sess_arc) = sess_arc {
                if let Ok(mut s) = sess_arc.lock() {
                    s.exited = true;
                    if let Ok(mut ch) = s.child.lock() {
                        let _ = ch.kill();
                    }
                }
            }
            json!({ "ok": true, "termId": id })
        }
        other => json!({ "ok": false, "error": format!("unknown_cmd:{other}") }),
    }
}

fn default_socket_path() -> PathBuf {
    let base = std::env::var("EASYREMOTE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
            PathBuf::from(home).join(".easyremote")
        });
    base.join("terminal-host.sock")
}

#[cfg(unix)]
fn run_unix_daemon(socket_path: PathBuf) -> std::io::Result<()> {
    if let Some(parent) = socket_path.parent() {
        fs::create_dir_all(parent)?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    if socket_path.exists() {
        if UnixStream::connect(&socket_path).is_ok() {
            // Live daemon already serving on this socket.
            return Ok(());
        }
        let _ = fs::remove_file(&socket_path);
    }

    let listener = UnixListener::bind(&socket_path)?;
    fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600))?;

    let sessions: Arc<Mutex<HashMap<String, Arc<Mutex<SessionState>>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let subscribers: SubscriberList = Arc::new(Mutex::new(Vec::new()));

    eprintln!("[easyremote-terminal-host] listening on {}", socket_path.display());

    for incoming in listener.incoming() {
        let Ok(stream) = incoming else {
            continue;
        };
        let write_arc = Arc::new(Mutex::new(stream.try_clone()?));
        if let Ok(mut subs) = subscribers.lock() {
            subs.push(write_arc.clone());
        }
        let sessions_ref = sessions.clone();
        let subs_ref = subscribers.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stream);
            for line_res in reader.lines() {
                let Ok(line) = line_res else {
                    break;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let parsed: Result<RpcRequest, _> = serde_json::from_str(trimmed);
                let mut reply = match parsed {
                    Ok(req) => {
                        let req_id = req.req_id.clone();
                        let mut resp = handle_request(req, &sessions_ref, &subs_ref);
                        if let (Some(rid), Some(obj)) = (req_id, resp.as_object_mut()) {
                            obj.insert("reqId".to_string(), Value::String(rid));
                        }
                        resp
                    }
                    Err(e) => json!({ "ok": false, "error": format!("invalid_json: {e}") }),
                };
                if !reply.is_object() {
                    reply = json!({ "ok": false, "error": "invalid_reply" });
                }
                let out = format!("{reply}\n");
                if let Ok(mut w) = write_arc.lock() {
                    if w.write_all(out.as_bytes()).is_err() || w.flush().is_err() {
                        break;
                    }
                } else {
                    break;
                }
            }
        });
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("easyremote-terminal-host {VERSION}");
        return;
    }

    let mut socket_path = default_socket_path();
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--socket" && i + 1 < args.len() {
            socket_path = PathBuf::from(&args[i + 1]);
            i += 2;
            continue;
        }
        i += 1;
    }

    #[cfg(unix)]
    {
        if let Err(err) = run_unix_daemon(socket_path) {
            eprintln!("[easyremote-terminal-host] fatal error: {err}");
            std::process::exit(1);
        }
    }

    #[cfg(not(unix))]
    {
        eprintln!("[easyremote-terminal-host] daemon mode currently requires unix domain socket");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_clamps_to_max() {
        let mut buf = Vec::new();
        append_ring_bytes(&mut buf, b"abcdef", 8);
        assert_eq!(buf, b"abcdef");
        append_ring_bytes(&mut buf, b"ghijk", 8);
        assert_eq!(buf, b"defghijk");
        append_ring_bytes(&mut buf, b"0123456789", 8);
        assert_eq!(buf, b"23456789");
    }

    #[test]
    fn alacritty_term_tracks_screen_lines() {
        let cfg = TermConfig::default();
        let dims = PtyDimensions::new(40, 10);
        let mut term = Term::new(cfg, &dims, VoidListener);
        let mut proc = Processor::<StdSyncHandler>::new();
        proc.advance(&mut term, b"hello\r\nworld");
        let snap = render_vt_snapshot(&term);
        assert!(snap.contains("hello"), "snap missing hello: {snap}");
        assert!(snap.contains("world"), "snap missing world: {snap}");
    }
}
