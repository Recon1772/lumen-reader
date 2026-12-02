use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

/// Files passed on the command line at first launch (e.g. double-click from Explorer).
struct LaunchFiles(Mutex<Vec<String>>);

const SUPPORTED: &[&str] = &[
    "pdf", "epub", "mobi", "azw", "azw3", "kf8", "prc", "fb2", "fbz", "cbz",
];

fn collect_files(args: &[String], cwd: Option<&str>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| {
            let mut p = PathBuf::from(a);
            if p.is_relative() {
                if let Some(cwd) = cwd {
                    p = PathBuf::from(cwd).join(p);
                }
            }
            let ext = p.extension()?.to_string_lossy().to_lowercase();
            (p.is_file() && SUPPORTED.contains(&ext.as_str()))
                .then(|| p.to_string_lossy().into_owned())
        })
        .collect()
}

/// Read a whole file and hand the raw bytes to the webview (no JSON / base64 overhead).
#[tauri::command]
async fn read_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

/// Write raw bytes (the request body) to the path given, percent-encoded, in the `path` header.
#[tauri::command]
async fn write_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("missing path")?;
    let data = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        _ => return Err("expected raw bytes".into()),
    };
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&path, data))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    std::path::Path::new(&path).is_file()
}

#[tauri::command]
fn take_launch_files(state: tauri::State<LaunchFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let launch = collect_files(&args, None);

    tauri::Builder::default()
        // A second launch (e.g. opening another file from Explorer) opens a new tab
        // in the already-running window instead of starting a new process.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let files = collect_files(&argv, Some(&cwd));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LaunchFiles(Mutex::new(launch)))
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            file_exists,
            take_launch_files
        ])
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if let Some(w) = app.get_webview_window("main") {
                // Windows 11 Mica backdrop behind the translucent chrome.
                use tauri::window::{Effect, EffectsBuilder};
                let _ = w.set_effects(EffectsBuilder::new().effect(Effect::Mica).build());
            }
            let _ = app;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Lumen Reader");
}
