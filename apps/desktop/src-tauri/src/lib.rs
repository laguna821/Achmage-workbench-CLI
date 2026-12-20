use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
mod office_output;
mod office_html_output;
mod office_cli;
#[cfg(any(test, target_os = "macos"))]
mod mac_reopen;
pub mod office_executor;
mod office_browser;
mod shared_browser;
mod webview_capture;
mod notifications;
mod window_keys;
mod host_credentials;
pub mod host_runtime;
pub mod office_secrets;
mod gateway_caller;
pub mod office_fonts;
pub mod terminal_worker;
pub mod search_worker;

/// Closing the window only hides it (work goes on, PRD "트레이로 이동, 작업 유지"); said once.
static HIDDEN_ONCE: AtomicBool = AtomicBool::new(false);

/// The local gateway (Node) owns engine processes and state; the window only shows its UI.
struct Gateway(Mutex<Option<Child>>);
struct OpenFiles(Mutex<Vec<String>>);

fn file_arguments(args: &[String], cwd: &std::path::Path) -> Vec<String> {
    if args.iter().any(|arg| arg.starts_with('-')) { return Vec::new(); }
    args.iter().take(32).filter_map(|arg| {
        let path = cwd.join(arg);
        path.is_file().then(|| path.to_string_lossy().into_owned())
    }).collect()
}

fn enqueue_files(app: &tauri::AppHandle, paths: Vec<String>) {
    if paths.is_empty() { return; }
    let state = app.state::<OpenFiles>();
    let mut pending = state.0.lock().unwrap();
    for path in paths { if pending.len() < 64 && !pending.contains(&path) { pending.push(path); } }
    drop(pending);
    let _ = app.emit_to("main", "office-open-files", ());
}

#[tauri::command]
fn take_open_files(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    if window.label() != "main" { return Err("기본 창에서만 파일을 열 수 있습니다.".into()); }
    Ok(std::mem::take(&mut *app.state::<OpenFiles>().0.lock().unwrap()))
}

struct Ready {
    url: String,
    token: String,
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// Launchers start apps with a minimal PATH; engines need the user's usual tool locations.
fn engine_path() -> std::ffi::OsString {
    let mut parts: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    let mut extras = vec![home().join(".local/bin"), home().join(".cargo/bin")];
    if cfg!(target_os = "macos") {
        // Apps opened from Finder get only the system PATH; Homebrew and npm keep tools here.
        extras.extend([PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")]);
    }
    if cfg!(windows) {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            extras.push(PathBuf::from(appdata).join("npm"));
        }
    }
    for extra in extras {
        if !parts.contains(&extra) {
            parts.push(extra);
        }
    }
    std::env::join_paths(parts).unwrap_or_default()
}

/// Where the app's own files sit: the resource dir of a bundle, or next to the binary.
fn app_dirs(app: &tauri::AppHandle) -> Vec<PathBuf> {
    resource_dirs(app.path().resource_dir().ok())
}

fn resource_dirs(resource_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(PathBuf::from));
    // The AppImage keeps the shipped document apps in usr/share/achmage-workbench (beside
    // usr/bin): linuxdeploy does not walk that folder, so their own old libraries are left alone.
    let share = exe_dir
        .as_ref()
        .map(|dir| dir.join("..").join("share").join("achmage-workbench"))
        .filter(|dir| dir.is_dir());
    [resource_dir, exe_dir, share].into_iter().flatten().collect()
}

/// The Node.js that runs the gateway: WORKBENCH_NODE, else the one an installer brought along
/// (node/ beside the app's files), else the system's.
fn node_binary(app: &tauri::AppHandle) -> PathBuf {
    node_in(&app_dirs(app))
}

fn node_in(dirs: &[PathBuf]) -> PathBuf {
    // A release build never takes the program that will hold the vault's ticket from the environment.
    #[cfg(debug_assertions)]
    if let Some(node) = std::env::var_os("WORKBENCH_NODE") {
        return PathBuf::from(node);
    }
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    dirs.iter()
        .map(|dir| dir.join("node").join(name))
        .find(|path| path.exists())
        .or_else(|| system_program(name))
        .unwrap_or_else(|| PathBuf::from(name))
}

/// A program found on PATH, preferring folders the person cannot write (the system's) over the
/// person's own (`~/.local/bin`, a data folder): a same-user program can plant a file only in the latter.
pub(crate) fn system_program(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let found: Vec<PathBuf> = std::env::split_paths(&path).filter(|dir| dir.is_absolute()).map(|dir| dir.join(name)).filter(|file| file.is_file()).collect();
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let writable = |file: &PathBuf| file.parent().map(|dir| {
            let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).unwrap_or_default();
            unsafe { libc::access(c.as_ptr(), libc::W_OK) == 0 }
        }).unwrap_or(true);
        if let Some(system) = found.iter().find(|file| !writable(file)) { return Some(system.clone()); }
    }
    found.into_iter().next()
}

// macOS embeds an Info.plist symbol at each generate_context! expansion. Keep a
// single expansion per crate, shared by the shell and headless helper entrypoints.
pub(crate) fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn service_enabled(app: &tauri::AppHandle) -> bool {
    office_cli::data_dir(app).is_none()
        && std::env::var("WORKBENCH_HOST_MODE").as_deref() != Ok("shell")
}

fn gateway_command(app: &tauri::AppHandle, action: &str) -> Result<Command, String> {
    let service = service_enabled(app);
    let mut command = Command::new(node_binary(app));
    command.env_remove("WORKBENCH_CLI_INPUT");
    host_runtime::without_code_loaders(&mut command);
    // In the window's own mode this process is the gateway's launcher: the per-run vault ticket
    // comes as the first line of the gateway's stdin (host_runtime::hand_ticket). As a service the
    // gateway is started by `--host-runtime` instead.
    if !service { command.env("WORKBENCH_GATEWAY_TICKET", "stdin"); }
    if let Some(root) = office_cli::data_dir(app) {
        // An export started by a document tool of the SERVICE gateway inherits that gateway's environment.
        // Its own private gateway is the window's kind: it must print its address on stdout (a service
        // gateway does not), or this process waits for it for ever (2026-11-15: every export from the
        // installed app hung at "gateway-spawn").
        command.env("WORKBENCH_DATA_DIR", root.join("gateway"))
            .env("WORKBENCH_HOST_MODE", "shell")
            .env("WORKBENCH_CLI_INPUT", &app.state::<std::sync::Arc<office_cli::ExportJob>>().request.input)
            .env("WORKBENCH_PORT", "0").env("WORKBENCH_EDITORS_PORT", "0")
            .env_remove("WORKBENCH_TOKEN");
    }
    #[cfg(windows)]
    {
        // No console window for the gateway.
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    // Bundles (AppImage) use the resource dir; a plain install keeps host/ and web/ next to the binary.
    let bundled = app_dirs(app)
        .into_iter()
        .map(|dir| (dir.join(if service { "host/workbench-service.mjs" } else { "host/host.mjs" }), dir.join("web")))
        .find(|(host, _)| host.exists());
    match bundled {
        Some((host, web)) => {
            command.arg(host).env("WORKBENCH_WEB_DIR", web);
        }
        None if cfg!(debug_assertions) => {
            // Development only: run the gateway straight from the repository sources.
            let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
            command
                .arg(repo.join(if service { "apps/host/src/daemon/cli.ts" } else { "apps/host/src/main.ts" }))
                .env("WORKBENCH_WEB_DIR", repo.join("apps/web/dist"));
        }
        None => {
            // Release builds never fall back to a source checkout; this fails visibly at spawn.
            command.arg(if service { "host/workbench-service.mjs" } else { "host/host.mjs" });
        }
    }
    if service { command.arg(action); if action == "start" { command.arg("--desktop"); } }
    if service && action == "start" {
        if let Some(image) = host_runtime::persistent_image()? { command.env("WORKBENCH_HOST_RUNNER", image); }
    }
    // The tools shipped with the app (kordoc, IeumOffice, npm) sit in the resource folder.
    if let Ok(dirs) = std::env::join_paths(app_dirs(app)) {
        command.env("WORKBENCH_RESOURCES_DIR", dirs);
    }
    command
        .env("PATH", engine_path())
        .env("WORKBENCH_IEUM_BOOTSTRAP", if office_cli::data_dir(app).is_some() { "0".to_string() }
            else { std::env::var("WORKBENCH_IEUM_BOOTSTRAP").unwrap_or_else(|_| "1".to_string()) })
        .env("WORKBENCH_PTY_BIN", std::env::current_exe().unwrap_or_default())
        .env("WORKBENCH_SECRET_BIN", std::env::current_exe().unwrap_or_default())
        .env("WORKBENCH_APP_BIN", std::env::current_exe().unwrap_or_default())
        .env("WORKBENCH_EXIT_ON_STDIN_CLOSE", if service { "0" } else { "1" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    Ok(command)
}

fn start_gateway(app: &tauri::AppHandle) -> Result<(Child, Ready), String> {
    if office_cli::data_dir(app).is_some() { office_cli::trace("gateway-spawn"); }
    let mut child = gateway_command(app, "start")?
        .spawn()
        .map_err(|error| format!("Node.js를 실행하지 못했습니다 ({error}). Node 24 이상이 필요합니다."))?;
    let launched = if service_enabled(app) { None } else {
        let folder = office_cli::data_dir(app).map(|root| root.join("gateway")).unwrap_or_else(host_runtime::profile_dir);
        let folder = host_runtime::real_folder(&folder).and_then(|folder| host_runtime::hand_ticket(&mut child, &folder).map(|ticket| (folder, ticket)));
        match folder { Ok(launched) => Some(launched), Err(error) => { let _ = child.kill(); return Err(error); } }
    };
    let pid = child.id();
    let stdout = child.stdout.take().ok_or("게이트웨이 출력을 읽지 못했습니다.")?;
    let mut lines = BufReader::new(stdout).lines();
    let ready = loop {
        match lines.next() {
            Some(Ok(line)) => {
                if let Some(json) = line.strip_prefix("WORKBENCH_READY ") {
                    if office_cli::data_dir(app).is_some() { office_cli::trace("gateway-ready"); }
                    let value: serde_json::Value =
                        serde_json::from_str(json).map_err(|error| error.to_string())?;
                    break Ready {
                        url: value["url"].as_str().unwrap_or_default().to_string(),
                        token: value["token"].as_str().unwrap_or_default().to_string(),
                    };
                }
            }
            _ => {
                let _ = child.kill();
                return Err("게이트웨이가 시작 중에 종료되었습니다.".into());
            }
        }
    };
    // Keep draining stdout so the gateway never blocks on a full pipe (and act on its asking to be
    // registered again with the vault).
    std::thread::spawn(move || for line in lines.map_while(Result::ok) {
        if let Some((folder, ticket)) = &launched { host_runtime::launcher_line(line.as_bytes(), folder, pid, ticket); }
    });
    Ok((child, ready))
}

/// A session id is used as part of a window label and a URL: only the characters ids are made of.
fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// "새 창으로 떼어 내기": the same UI in another window, showing one session (`?session=`). The
/// window manager places it (niri tiles it next to the others). Asking again brings it forward.
#[tauri::command]
async fn open_session_window(app: tauri::AppHandle, session_id: String, title: String) -> Result<(), String> {
    if !valid_session_id(&session_id) {
        return Err("세션을 알아볼 수 없습니다.".into());
    }
    let label = format!("session-{session_id}");
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return Ok(());
    }
    let ready = app.try_state::<Ready>().ok_or("게이트웨이가 아직 준비되지 않았습니다.")?;
    let mut url = url::Url::parse(&ready.url).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("token", &ready.token)
        .append_pair("session", &session_id);
    let name: String = title.trim().chars().take(60).collect();
    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title(if name.is_empty() { "Achmage Workbench".to_string() } else { format!("{name} — Achmage") })
        .inner_size(760.0, 860.0)
        .min_inner_size(420.0, 480.0)
        // Like the main window: files dropped from the desktop reach the page.
        .disable_drag_drop_handler()
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn open_main_window(app: &tauri::AppHandle, ready: &Ready) -> tauri::Result<()> {
    let mut url = url::Url::parse(&ready.url).expect("gateway url");
    url.query_pairs_mut().append_pair("token", &ready.token);
    let cli_dir = office_cli::data_dir(app);
    if cli_dir.is_some() { url.query_pairs_mut().append_pair("office-cli", "1"); }
    let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Achmage Workbench")
        .inner_size(1280.0, 860.0)
        .min_inner_size(720.0, 560.0)
        // Keep the shared-page transport alive when another tab or window is in front.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        // Files dropped from the desktop reach the page as ordinary drops (attachments, images).
        .disable_drag_drop_handler();
    if let Some(root) = cli_dir {
        window = window.visible(false).skip_taskbar(true).incognito(true).data_directory(root.join("webview"))
            // macOS WKWebView must keep the hidden original editor running during export.
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .on_page_load(|_, payload| office_cli::trace(if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) { "parent-loaded" } else { "parent-loading" }));
    }
    window.build()?;
    if office_cli::data_dir(app).is_some() { office_cli::trace("parent-created"); }
    Ok(())
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// show_main for a notification's click: on Wayland a compositor (niri among them) raises a window only for an
/// xdg-activation token, which the notification daemon hands over with the click; GTK presents with it.
fn show_main_activated(app: &tauri::AppHandle, token: Option<String>) {
    #[cfg(target_os = "linux")]
    if let Some(token) = token {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                if let Ok(gtk_window) = window.gtk_window() {
                    use gtk::prelude::GtkWindowExt;
                    gtk_window.set_startup_id(&token);
                    gtk_window.present();
                }
                let _ = window.set_focus();
            }
        });
        return;
    }
    let _ = &token;
    show_main(app);
}

/// The tray's first line: how many sessions wait for the user ("확인 필요 N"); it opens the first.
struct Attention(Mutex<Option<MenuItem<tauri::Wry>>>);

/// The tray entry: what waits, open the window again, or quit (which stops the gateway and its
/// engines). Linux trays (AppIndicator) only open the menu, so "열기" is a menu item, not a click.
fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let attention = MenuItem::with_id(app, "attention", "확인할 것 없음", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Achmage Workbench 열기", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", if service_enabled(app) { "앱 종료 (백그라운드 작업 유지)" } else { "끝내기 (진행 중인 응답도 멈춤)" }, true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop-service", "작업까지 모두 종료", service_enabled(app), None::<&str>)?;
    let menu = Menu::with_items(app, &[&attention, &open, &quit, &stop])?;
    app.manage(Attention(Mutex::new(Some(attention))));
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Achmage Workbench")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "attention" => {
                show_main(app);
                let _ = app.emit_to("main", "workbench://open-attention", ());
            }
            "open" => show_main(app),
            "quit" => app.exit(0),
            "stop-service" => {
                let app = app.clone();
                std::thread::spawn(move || {
                    match gateway_command(&app, "stop").and_then(|mut command| command.stdin(Stdio::null()).stdout(Stdio::null()).status().map_err(|error| error.to_string())) {
                        Ok(status) if status.success() => app.exit(0),
                        _ => { app.dialog().message("백그라운드 호스트를 종료하지 못했습니다. 작업 상태를 확인하고 다시 시도해 주세요.").title("종료 실패").kind(MessageDialogKind::Error).blocking_show(); }
                    }
                });
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// 설정 › 정보 › 업데이트 (app-update): the gateway has handed the install to its detached helper and stopped;
/// the helper waits for this window to exit before it replaces the app, then starts it again. Only the
/// main window may ask; the shell quits as from the tray (the service gateway is not signalled).
#[tauri::command]
fn quit_for_update(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("업데이트는 기본 창에서만 시작합니다.".into()); }
    app.exit(0);
    Ok(())
}

/// The number of sessions waiting for the user, from the main window: the tray's first line and
/// its tooltip follow it.
#[tauri::command]
fn set_attention(app: tauri::AppHandle, count: u32) {
    if let Some(state) = app.try_state::<Attention>() {
        if let Some(item) = state.0.lock().unwrap().as_ref() {
            let _ = item.set_text(if count > 0 { format!("확인 필요 {count} · 열기") } else { "확인할 것 없음".to_string() });
            let _ = item.set_enabled(count > 0);
        }
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(if count > 0 { format!("Achmage Workbench · 확인 필요 {count}") } else { "Achmage Workbench".to_string() }));
    }
}

/// An OS notification that opens its session when clicked: freedesktop notification servers
/// report the click as the "default" action. Elsewhere the UI falls back to the notification
/// plugin (shown, but a click does not say which session).
#[tauri::command]
fn notify_session(app: tauri::AppHandle, title: String, body: String, session_id: String) -> Result<(), String> {
    if !valid_session_id(&session_id) {
        return Err("세션을 알아볼 수 없습니다.".into());
    }
    #[cfg(target_os = "linux")]
    {
        let handle = notify_rust::Notification::new()
            .appname("Achmage Workbench")
            .summary(&title)
            .body(&body)
            .icon("achmage-workbench")
            .action("default", "열기")
            .show()
            .map_err(|error| error.to_string())?;
        // Waits until the notification is clicked or goes away (one short-lived thread each).
        std::thread::spawn(move || {
            handle.wait_for_action(|action| {
                if action == "default" {
                    show_main(&app);
                    let _ = app.emit_to("main", "workbench://open-session", session_id.clone());
                }
            });
        });
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, title, body);
        Err("unsupported".into())
    }
}

fn stop_gateway(app: &tauri::AppHandle) {
    // The service launcher has already exited. UI exit never signals the owned service.
    if service_enabled(app) { return; }
    if let Some(state) = app.try_state::<Gateway>() {
        if let Some(mut child) = state.0.lock().unwrap().take() {
            // Closing stdin asks the gateway to shut down cleanly; kill only if it lingers.
            drop(child.stdin.take());
            for _ in 0..30 {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = notifications::helper(&args) { std::process::exit(code); }
    let cli = if args.first().map(String::as_str) == Some("--headless-export") {
        match office_cli::ExportJob::parse(&args[1..]) {
            Ok(job) => { office_cli::trace("native-start"); Some(job) },
            Err(error) => { office_cli::print_error(&error.message); std::process::exit(error.code); }
        }
    } else { None };
    let initial_files = if cli.is_none() { file_arguments(&args, &std::env::current_dir().unwrap_or_default()) } else { Vec::new() };
    let initial_attention = notifications::argument(&args);
    // Started by a notification's click: the first window comes forward with the daemon's token (GTK reads it).
    #[cfg(target_os = "linux")]
    if let Some(token) = notifications::token(&args) { std::env::set_var("XDG_ACTIVATION_TOKEN", token); }
    let mut builder = tauri::Builder::default().manage(OpenFiles(Mutex::new(initial_files)))
        .manage(notifications::OpenAttention(Mutex::new(initial_attention)));
    if let Some(job) = &cli { builder = builder.manage(job.clone()); }
    else { builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        let rest = args.get(1..).unwrap_or_default();
        if let Some(id) = notifications::argument(rest) { notifications::open(app, id, notifications::token(rest)); return; }
        enqueue_files(app, file_arguments(args.get(1..).unwrap_or_default(), std::path::Path::new(&cwd)));
        show_main(app);
    })); }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![host_credentials::host_credential, open_session_window, notify_session, notifications::notify_attention, notifications::take_open_attention, set_attention, take_open_files, office_output::render_svg_pdf, office_output::print_svg, office_html_output::render_html_pdf, office_html_output::print_html, office_cli::office_cli_job, office_cli::office_cli_write, office_cli::office_cli_done, office_cli::office_cli_trace, office_browser::office_browser, shared_browser::shared_browser, quit_for_update, window_keys::window_keys])
        .manage(shared_browser::SharedBrowser::default())
        .manage(office_browser::BrowserJobs::default())
        .register_uri_scheme_protocol("workbench-browser", |ctx, request| office_browser::serve(ctx.app_handle(), request.uri().path()))
        .manage(office_html_output::HtmlJobs::default())
        .register_uri_scheme_protocol("workbench-output", |ctx, request| office_html_output::serve(ctx.app_handle(), request.uri().path(), request.uri().query()))
        .manage(office_output::PrintJobs::default())
        .register_uri_scheme_protocol("workbench-print", |ctx, request| {
            let id = request.uri().path().trim_start_matches('/');
            let jobs = ctx.app_handle().state::<office_output::PrintJobs>();
            let body = jobs.0.lock().unwrap().get(id).cloned();
            #[cfg(debug_assertions)]
            eprintln!("[office-output] serve {id}: {}", body.is_some());
            tauri::http::Response::builder().status(if body.is_some() { 200 } else { 404 })
                .header("Content-Type", "text/html; charset=utf-8")
                .header("Cache-Control", "no-store")
                .header("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
                .body(body.unwrap_or_else(|| "인쇄 창이 닫혔습니다.".into()).into_bytes()).unwrap()
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                if window.label().starts_with("print-") { window.app_handle().state::<office_output::PrintJobs>().0.lock().unwrap().remove(window.label()); }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && office_cli::data_dir(window.app_handle()).is_none() {
                    api.prevent_close();
                    let _ = window.hide();
                    if !HIDDEN_ONCE.swap(true, Ordering::SeqCst) {
                        let _ = window
                            .app_handle()
                            .notification()
                            .builder()
                            .title("Achmage Workbench는 계속 일합니다")
                            .body("창만 닫았습니다. 진행 중인 응답은 이어지고, 끝나면 알려 드립니다. 트레이의 Achmage에서 다시 열거나 끝낼 수 있습니다.")
                            .show();
                    }
                }
            }
        })
        .manage(Gateway(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            if office_cli::data_dir(&handle).is_some() { office_cli::trace("native-setup"); }
            #[cfg(target_os = "macos")]
            if office_cli::data_dir(&handle).is_some() { handle.set_activation_policy(tauri::ActivationPolicy::Accessory)?; }
            match start_gateway(&handle) {
                Ok((child, ready)) => {
                    *handle.state::<Gateway>().0.lock().unwrap() = Some(child);
                    open_main_window(&handle, &ready)?;
                    // Session windows open on the same gateway, with the same token.
                    handle.manage(ready);
                    // Without a tray (no StatusNotifier host) the app still works; launching it
                    // again shows the hidden window (single instance).
                    if let Some(job) = handle.try_state::<std::sync::Arc<office_cli::ExportJob>>() {
                        if std::env::var_os("WORKBENCH_CLI_TRACE_DIR").is_some() {
                            let probe_app = handle.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_secs(5));
                                office_cli::trace("main-probe-request");
                                let _ = probe_app.run_on_main_thread(|| office_cli::trace("main-responsive"));
                            });
                        }
                        let job = job.inner().clone(); let timeout_app = handle.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_secs(170));
                            office_cli::trace("native-timeout");
                            job.complete(Err("문서 내보내기가 제한 시간 안에 완료되지 않았습니다.".into()));
                            timeout_app.exit(3);
                        });
                    } else if let Err(error) = build_tray(&handle) {
                        eprintln!("tray unavailable: {error}");
                    } else {
                        window_keys::TRAY.store(true, Ordering::SeqCst);
                    }
                }
                Err(message) => {
                    if let Some(job) = handle.try_state::<std::sync::Arc<office_cli::ExportJob>>() {
                        job.complete(Err(message));
                    } else { handle
                        .dialog()
                        .message(message)
                        .title("Achmage Workbench를 시작하지 못했습니다")
                        .kind(MessageDialogKind::Error)
                        .blocking_show(); }
                    handle.exit(1);
                }
            }
            Ok(())
        })
        .build(app_context())
        .expect("error while building Achmage Workbench");

    #[cfg(target_os = "macos")]
    let mut activation = cli.is_none().then(|| mac_reopen::observe_activation(app.handle()));
    let on_event = move |handle: &tauri::AppHandle, event| {
        match event {
            RunEvent::Exit => {
                #[cfg(target_os = "macos")]
                drop(activation.take());
                stop_gateway(handle);
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { has_visible_windows: false, .. } => mac_reopen::restore(handle),
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } => {
                enqueue_files(handle, urls.into_iter().filter_map(|url| url.to_file_path().ok().map(|path| path.to_string_lossy().into_owned())).collect());
                show_main(handle);
            }
            _ => {}
        }
    };
    if let Some(job) = cli {
        app.run_return(on_event);
        std::process::exit(job.finish());
    } else { app.run(on_event); }
}
