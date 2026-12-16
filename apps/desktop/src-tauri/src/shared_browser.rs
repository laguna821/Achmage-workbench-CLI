//! Visible web pages use separate, unprivileged native child webviews. The Office converter stays isolated.
use std::{collections::{HashMap, HashSet}, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}}, time::{Duration, SystemTime, UNIX_EPOCH}};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Manager, Webview, WebviewUrl, WebviewWindowBuilder, LogicalPosition, LogicalSize};
use tauri::webview::{WebviewBuilder, NewWindowFeatures, NewWindowResponse, PageLoadEvent, PermissionResponse};
#[cfg(not(any(target_os = "linux", target_os = "windows")))]
use tauri::webview::DownloadEvent;

#[path = "browser_driver/mod.rs"]
mod platform;

const SCRIPT: &str = include_str!("shared_browser.js");
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Control { generation: u64, owner: String }
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    page_id: String, profile_id: String, navigation_revision: u64, capabilities: Vec<String>,
    url: String, title: String, loading: bool, control: Control, popups: Vec<Value>, error: Option<String>,
    interaction_at: u64,
    download_directory: Option<String>, downloads: Vec<Value>, permissions: Vec<Value>, permission_support: Vec<String>,
    site_permissions: Vec<Value>,
    #[serde(skip)] permission_store: Arc<platform::permissions::Store>,
    #[serde(skip)] visible: bool,
}
#[derive(Default)]
pub struct SharedBrowser {
    pages: Arc<Mutex<HashMap<String, Page>>>,
    receipts: Mutex<HashMap<String, Value>>,
    running: Mutex<HashSet<String>>,
    capturing: Mutex<HashSet<String>>,
    queues: Mutex<HashMap<String, Arc<tauri::async_runtime::Mutex<()>>>>,
    permission_store: Mutex<Option<Arc<platform::permissions::Store>>>,
    /// B1: links a page opened in a new tab, handed to the app with the next listing (`openTabs`) and not kept.
    tab_requests: Mutex<HashMap<String, Vec<String>>>,
}
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn identifier(value: &str) -> bool { !value.is_empty() && value.len() <= 160 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') }
fn label(id: &str) -> String { format!("wb-page-{id}") }
/// Pop-up windows a tab's pages opened: `wb-popup:<pageId>:<n>`. `:` never occurs in a page id (`identifier`), so the
/// prefix names exactly one tab's windows. No capability lists this label (capabilities/*.json name `main` and
/// `session-*`) and no remote URL pattern admits a web origin, so a pop-up is ordinary web content without app commands.
const POPUP_PREFIX: &str = "wb-popup:";
static POPUP_SERIAL: AtomicU64 = AtomicU64::new(1);
fn popup_label(page_id: &str) -> String { format!("{POPUP_PREFIX}{page_id}:{}", POPUP_SERIAL.fetch_add(1, Ordering::Relaxed)) }
fn popup_of(label: &str, page_id: &str) -> bool { label.strip_prefix(POPUP_PREFIX).and_then(|rest| rest.strip_prefix(page_id)).is_some_and(|rest| rest.starts_with(':')) }
/// A new window the app refuses (allowed_url): listed in the tab's 「차단된 새 창」 strip until the person dismisses it.
fn record_blocked_window(app: &tauri::AppHandle, page_id: &str, url: &str) {
    if let Some(page) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(page_id) {
        if page.popups.len() >= 20 { page.popups.remove(0); }
        let shown: String = url.chars().take(2048).collect();
        page.popups.push(json!({"id":format!("{}-{}", now(), page.popups.len()), "url":shown}));
    }
}
/// B1: a link with target=_blank (no opener needed) opens as a Workbench web tab in the same pane.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn request_tab(app: &tauri::AppHandle, page_id: &str, url: &str) {
    if allowed_url(app, url).is_err() || url == "about:blank" { record_blocked_window(app, page_id, url); return; }
    let state = app.state::<SharedBrowser>(); let mut requests = state.tab_requests.lock().unwrap();
    let queue = requests.entry(page_id.to_string()).or_default();
    if queue.len() < 20 { queue.push(url.to_string()); }
}
/// B1: a `window.open` pop-up (a sign-in window) opens as a related window: same web process and profile as its opener,
/// so `window.opener` and `postMessage` work and it can finish and close itself. It keeps the tab's navigation rule, has
/// no page-control script and no app commands, and is closed with its opener's tab (`close_popups`) or the app.
fn open_popup(app: &tauri::AppHandle, root: &str, url: &url::Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if allowed_url(app, url.as_str()).is_err() { record_blocked_window(app, root, url.as_str()); return NewWindowResponse::Deny; }
    let Some(main) = app.get_webview_window("main") else { record_blocked_window(app, root, url.as_str()); return NewWindowResponse::Deny; };
    let nav_app = app.clone(); let nested_app = app.clone(); let nested_root = root.to_string();
    let title = url.host_str().unwrap_or("새 창").to_string();
    // Tauri leaves an initial about:blank unloaded; WebKit/WebView2/WK load the requested address into the returned view.
    let builder = WebviewWindowBuilder::new(app, popup_label(root), WebviewUrl::External(url::Url::parse("about:blank").expect("about:blank")))
        .title(title)
        // Linux reports no size here (the page's size arrives with ready-to-show, see platform::popup_opened).
        .inner_size(520.0, 680.0)
        .disable_drag_drop_handler()
        .on_navigation(move |target| allowed_url(&nav_app, target.as_str()).is_ok())
        .on_document_title_changed(|window, title| { let _ = window.set_title(&title.chars().take(300).collect::<String>()); })
        .on_new_window(move |target, features| open_popup(&nested_app, &nested_root, &target, features))
        .window_features(features);
    // Transient for (Linux) / owned by (Windows) / child of (macOS) the main window: it stays above it.
    let built = builder.parent(&main).and_then(|builder| builder.build());
    match built {
        Ok(window) => {
            platform::popup_opened(&window);
            NewWindowResponse::Create { window }
        }
        Err(error) => {
            if let Some(page) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(root) { page.error = Some(format!("새 창을 열지 못했습니다: {error}")); }
            NewWindowResponse::Deny
        }
    }
}
/// B4: the only domains whose cookie NAMES leave the shell (the sites of packages/contracts/src/sign-in-sites.ts).
/// A cookie's value never leaves this module.
const SIGN_IN_DOMAINS: [&str; 9] = ["google.com", "naver.com", "github.com", "dropbox.com", "notion.so", "notion.com", "slack.com", "microsoftonline.com", "live.com"];
fn sign_in_domain(domain: &str) -> Option<String> {
    let host = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    SIGN_IN_DOMAINS.iter().any(|site| host == *site || host.ends_with(&format!(".{site}"))).then_some(host)
}
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn cookie_mark(seen: &mut HashSet<(String, String)>, marks: &mut Vec<Value>, domain: &str, name: &str) {
    let Some(domain) = sign_in_domain(domain) else { return };
    if name.is_empty() || name.len() > 128 || marks.len() >= 400 { return; }
    if seen.insert((domain.clone(), name.to_string())) { marks.push(json!({"domain":domain,"name":name})); }
}
/// WebKitGTK keeps a profile's cookies in a Mozilla cookies.txt ("cookies", wry's Text storage): domain, subdomains,
/// path, secure, expiry, name, value. Only the domain and name of the sign-in sites' unexpired cookies are taken.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn cookie_marks(text: &str, now_secs: i64) -> Vec<Value> {
    let (mut seen, mut marks) = (HashSet::new(), Vec::new());
    for line in text.lines() {
        let line = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        if line.is_empty() || line.starts_with('#') { continue; }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 7 { continue; }
        if fields[4].trim().parse::<i64>().is_ok_and(|at| at != 0 && at < now_secs) { continue; }
        cookie_mark(&mut seen, &mut marks, fields[0], fields[5]);
    }
    marks
}
/// B4: which sign-in cookies (domain and name only) a web-tab profile holds. Linux reads the profile's cookie file, so
/// this works with no tab open; Windows/macOS ask a live tab of that profile (`null` when none is open).
async fn sign_ins(app: &tauri::AppHandle, profile: &str) -> Result<Value, String> {
    if !identifier(profile) || profile.len() > 80 { return Err("웹 탭 프로필이 올바르지 않습니다.".into()); }
    #[cfg(target_os = "linux")]
    {
        let file = app.path().app_local_data_dir().map_err(|error| error.to_string())?.join("browser-profiles").join(profile).join("cookies");
        let text = match std::fs::read_to_string(&file) { Ok(text) => text, Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(), Err(error) => return Err(error.to_string()) };
        Ok(json!({"profileId":profile,"cookies":cookie_marks(&text, (now() / 1000) as i64),"checkedAt":now()}))
    }
    #[cfg(not(target_os = "linux"))]
    {
        const SITES: [&str; 10] = ["https://accounts.google.com/", "https://mail.google.com/", "https://nid.naver.com/", "https://github.com/", "https://www.dropbox.com/", "https://www.notion.so/", "https://www.notion.com/", "https://app.slack.com/", "https://login.microsoftonline.com/", "https://login.live.com/"];
        let open = app.state::<SharedBrowser>().pages.lock().unwrap().values().find(|page| page.profile_id == profile).map(|page| label(&page.page_id));
        let Some(view) = open.and_then(|label| app.get_webview(&label)) else { return Ok(json!({"profileId":profile,"cookies":null,"checkedAt":now()})); };
        // WebView2 deadlocks if cookies are read on the UI thread; this runs on a blocking worker.
        let marks = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<Value>, String> {
            let (mut seen, mut marks) = (HashSet::new(), Vec::new());
            for site in SITES {
                let url = url::Url::parse(site).map_err(|error| error.to_string())?;
                for cookie in view.cookies_for_url(url.clone()).map_err(|error| error.to_string())? {
                    let domain = cookie.domain().map(str::to_string).unwrap_or_else(|| url.host_str().unwrap_or_default().to_string());
                    cookie_mark(&mut seen, &mut marks, &domain, cookie.name());
                }
            }
            Ok(marks)
        }).await.map_err(|error| error.to_string())??;
        Ok(json!({"profileId":profile,"cookies":marks,"checkedAt":now()}))
    }
}
/// The pop-up windows a tab opened close with the tab.
fn close_popups(app: &tauri::AppHandle, page_id: &str) {
    for (label, window) in app.webview_windows() { if popup_of(&label, page_id) { let _ = window.destroy(); } }
}
fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> { value[key].as_str().ok_or_else(|| format!("잘못된 브라우저 입력: {key}")) }
fn allowed_url(app: &tauri::AppHandle, raw: &str) -> Result<url::Url, String> {
    if raw == "about:blank" { return url::Url::parse(raw).map_err(|error| error.to_string()); }
    let url = url::Url::parse(raw).map_err(|_| "웹 주소를 확인해 주세요.")?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() || raw.len() > 8192 { return Err("http 또는 https 웹 주소만 열 수 있습니다.".into()); }
    if let Some(ready) = app.try_state::<crate::Ready>() {
        if let Ok(origin) = url::Url::parse(&ready.url) { if origin.origin() == url.origin() { return Err("앱 내부 주소는 일반 웹 탭에서 열 수 없습니다.".into()); } }
    }
    Ok(url)
}
async fn evaluate(view: Webview, expression: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        view.eval_with_callback(expression, move |value| { let _ = tx.send(value); }).map_err(|e| e.to_string())?;
        let raw = rx.recv_timeout(Duration::from_secs(12)).map_err(|_| "웹 페이지 응답을 확인하지 못했습니다. 자동 재실행하지 않습니다.".to_string())?;
        let value: Value = serde_json::from_str(&raw).map_err(|_| "웹 페이지 응답을 읽지 못했습니다.".to_string())?;
        if value.is_null() { return Err("페이지가 이동 중이거나 읽을 수 없는 페이지입니다.".into()); }
        Ok(value)
    }).await.map_err(|e| e.to_string())?
}
fn api_expression(expression: &str) -> String {
    format!("(()=>{{try{{const api=window.__ACHMAGE_PAGE__;if(!api)return {{error:'PAGE_NOT_READY'}};return {expression};}}catch(error){{return {{error:String(error.message||error)}};}}}})()")
}
/// The bookmark keys a page's script took while the page had the keyboard (shared_browser.js `keys`):
/// only the two known names, at most four.
fn forwarded_keys(value: &Value) -> Vec<String> {
    value["keys"].as_array().map(|keys| keys.iter().filter_map(Value::as_str).filter(|key| matches!(*key, "bookmark" | "bookmark-bar")).take(4).map(str::to_string).collect()).unwrap_or_default()
}
fn current(app: &tauri::AppHandle, id: &str) -> Result<Page, String> {
    app.state::<SharedBrowser>().pages.lock().unwrap().get(id).cloned().ok_or_else(|| "웹 페이지가 닫혔습니다.".into())
}
fn update_control(app: &tauri::AppHandle, id: &str, value: &Value) {
    let observed_url = value["url"].as_str().and_then(|raw| allowed_url(app, raw).ok());
    if let Ok(control) = serde_json::from_value::<Control>(value["control"].clone()) {
        if let Some(page) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(id) {
            if control.generation >= page.control.generation { page.control = control; }
            if let Some(at) = value["interactionAt"].as_u64() { page.interaction_at = page.interaction_at.max(at); }
            if let Some(url) = observed_url {
                if page.url != url.as_str() { page.url = url.to_string(); page.navigation_revision += 1; }
                if let Some(title) = value["title"].as_str() { page.title = if page.url == "about:blank" { "새 탭".into() } else { title.chars().take(300).collect() }; }
            }
        }
    }
}
async fn create(app: &tauri::AppHandle, caller: &Webview, command: &Value) -> Result<Value, String> {
    let id = field(command, "pageId")?.to_string(); let profile = field(command, "profileId")?.to_string();
    if !identifier(&id) || !identifier(&profile) || id.len() > 80 || profile.len() > 80 { return Err("웹 탭 식별자가 올바르지 않습니다.".into()); }
    let url = allowed_url(app, field(command, "url")?)?;
    // Tauri intentionally omits an initial about:blank URL. On WebKitGTK this
    // leaves Wry's script queue pending forever, including the page-control API.
    let explicit_blank = (url.as_str() == "about:blank").then(|| url.clone());
    if let Ok(page) = current(app, &id) {
        if page.profile_id != profile { return Err("다른 프로필의 웹 탭입니다.".into()); }
        if app.get_webview(&label(&id)).is_some() { return Ok(json!(page)); }
        return Err("기존 페이지가 닫혔습니다. 새 탭으로 열어 주세요.".into());
    }
    let control: Control = serde_json::from_value(command["control"].clone()).map_err(|_| "제어권 정보가 올바르지 않습니다.")?;
    let pages = app.state::<SharedBrowser>().pages.clone();
    if pages.lock().unwrap().len() >= 64 { return Err("열린 웹 탭을 닫은 뒤 다시 열어 주세요.".into()); }
    let mut capabilities: Vec<String> = ["observe", "navigate", "dom_actions", "downloads", "permission_prompt", "project_capture"].iter().map(|s| s.to_string()).collect();
    #[cfg(not(target_os = "macos"))]
    capabilities.push("persistent_profile".into());
    #[cfg(target_os = "linux")]
    { capabilities.push("permission_decision".into()); capabilities.push("download_cancel".into()); }
    #[cfg(target_os = "macos")]
    let mac_store = platform::persistent_mac_profile(app, &profile)?;
    #[cfg(target_os = "macos")]
    if mac_store.is_some() { capabilities.push("persistent_profile".into()); }
    let permission_store = {
        let state = app.state::<SharedBrowser>(); let mut store = state.permission_store.lock().unwrap();
        if store.is_none() { *store = Some(Arc::new(platform::permissions::Store::load(app.path().app_local_data_dir().map_err(|error| error.to_string())?.join("browser-profiles").join("site-permissions.json"))?)); }
        store.as_ref().unwrap().clone()
    };
    let page = Page { page_id: id.clone(), profile_id: profile.clone(), navigation_revision: 0, capabilities, url: url.to_string(), title: if url.as_str() == "about:blank" { "새 탭".into() } else { url.to_string() }, loading: true, control, popups: Vec::new(), error: None, interaction_at: 0, visible: false,
        download_directory: None, downloads: Vec::new(), permissions: Vec::new(), permission_support: platform::permission_support(), site_permissions: permission_store.list(&profile), permission_store };
    pages.lock().unwrap().insert(id.clone(), page);
    let nav_app = app.clone();
    let load_pages = pages.clone(); let load_id = id.clone();
    let title_pages = pages.clone(); let title_id = id.clone();
    let popup_id = id.clone(); let popup_app = app.clone();
    let permission_pages = pages.clone(); let permission_id = id.clone();
    let mut builder = WebviewBuilder::new(label(&id), WebviewUrl::External(url))
        .initialization_script(SCRIPT)
        .disable_drag_drop_handler()
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .on_navigation(move |url| {
            // GTK invokes this policy callback for subframes too. They must never replace
            // the tab URL or invalidate observations of the top-level document.
            allowed_url(&nav_app, url.as_str()).is_ok()
        })
        .on_page_load(move |_, event| {
            let started = matches!(event.event(), PageLoadEvent::Started);
            if started { platform::invalidate(&load_id); }
            if let Some(page) = load_pages.lock().unwrap().get_mut(&load_id) {
                if started { page.navigation_revision += 1; page.error = None; }
                page.loading = started; page.url = event.url().to_string();
                if page.url == "about:blank" { page.title = "새 탭".into(); }
            }
        })
        .on_document_title_changed(move |_, title| { if let Some(page) = title_pages.lock().unwrap().get_mut(&title_id) { page.title = if page.url == "about:blank" { "새 탭".into() } else { title.chars().take(300).collect() }; } })
        // B1: on Linux a target=_blank link is taken earlier (platform::route_link_tabs) and opens as a web tab; what
        // reaches this is window.open (or, on Windows and macOS, which cannot tell the two apart, every new window).
        .on_new_window(move |url, features| open_popup(&popup_app, &popup_id, &url, features))
        .on_permission_request(move |_, kind| {
            #[cfg(target_os = "linux")]
            { let _ = (&permission_pages, &permission_id, kind); PermissionResponse::Default }
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            { let _ = (&permission_pages, &permission_id, kind); PermissionResponse::Deny }
            #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
            {
                let kind = kind.to_string(); let supported = platform::permission_support().contains(&kind);
                if let Some(page) = permission_pages.lock().unwrap().get_mut(&permission_id) {
                    if page.permissions.len() >= 80 { page.permissions.remove(0); }
                    page.permissions.push(json!({"id":platform::new_id(),"kind":kind,"pageUrl":page.url,"navigationRevision":page.navigation_revision,"requestingOrigin":null,"requestedAt":now(),"expiresAt":now()+60000,"status":if supported {"native-prompt"} else {"unsupported"}}));
                }
                if supported { PermissionResponse::Default } else { PermissionResponse::Deny }
            }
        });
    // Wry's GTK download callbacks are context-wide. The GTK adapter instead matches Download.web_view.
    // WK's original navigation policy must still know a download delegate exists; the native
    // proxy takes ownership of the real WKDownload before this fallback callback can run.
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    { let download_pages = pages.clone(); let download_id = id.clone();
      builder = builder.on_download(move |_, event| {
            match event {
                DownloadEvent::Requested { url, destination } => platform::requested(&download_pages, &download_id, url.as_str(), destination),
                DownloadEvent::Finished { url, path, success } => { platform::finished(&download_pages, &download_id, url.as_str(), path.as_deref(), success); true },
                _ => false,
            }
        });
    }
    #[cfg(target_os = "macos")]
    { builder = if let Some(store) = mac_store { builder.data_store_identifier(store) } else { builder.incognito(true) }; }
    #[cfg(not(target_os = "macos"))]
    {
        let path = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("browser-profiles").join(&profile);
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        builder = builder.data_directory(path);
    }
    let result = caller.window().add_child(builder, LogicalPosition::new(0.0, 0.0), LogicalSize::new(1.0, 1.0));
    match result {
        Ok(view) => {
            if let Err(error) = platform::attach(&view, pages.clone(), id.clone()) { let _ = view.close(); pages.lock().unwrap().remove(&id); return Err(error); }
            #[cfg(target_os = "linux")]
            { let tab_app = app.clone(); let tab_id = id.clone();
              if let Err(error) = platform::route_link_tabs(&view, move |url| request_tab(&tab_app, &tab_id, url)) { let _ = view.close(); pages.lock().unwrap().remove(&id); return Err(error); } }
            if let Some(url) = explicit_blank {
                if let Err(error) = view.navigate(url) { let _ = view.close(); pages.lock().unwrap().remove(&id); return Err(error.to_string()); }
            }
            view.hide().map_err(|e| e.to_string())?; Ok(json!(current(app, &id)?))
        }
        Err(error) => { pages.lock().unwrap().remove(&id); Err(error.to_string()) }
    }
}
async fn execute(app: &tauri::AppHandle, job: &Value) -> Result<Value, String> {
    let id = field(job, "id")?; let page_id = field(job, "pageId")?;
    if !identifier(id) || !identifier(page_id) { return Err("웹 요청 식별자가 올바르지 않습니다.".into()); }
    let state = app.state::<SharedBrowser>();
    let queue = state.queues.lock().unwrap().entry(page_id.to_string()).or_insert_with(|| Arc::new(tauri::async_runtime::Mutex::new(()))).clone();
    let _owned_page = queue.lock().await;
    if let Some(result) = state.receipts.lock().unwrap().get(id) { return Ok(result.clone()); }
    if state.running.lock().unwrap().contains(id) { return Err("이 요청이 이미 실행 중입니다. 결과를 기다려 주세요.".into()); }
    if state.receipts.lock().unwrap().len() >= 10000 { return Err("웹 동작 기록이 가득 찼습니다. 앱을 다시 시작한 뒤 새 탭을 열어 주세요.".into()); }
    state.running.lock().unwrap().insert(id.to_string());
    let outcome = execute_inner(app, job).await;
    let result = match outcome { Ok(value) => value, Err(error) => {
        let mut result = json!({ "id":id, "pageId":page_id, "error":error });
        if error.contains("응답을 확인하지 못") || error.contains("응답을 읽지 못") { result["outcome"] = json!("unknown"); }
        result
    } };
    state.running.lock().unwrap().remove(id);
    let receipt = if result.get("screenshot").is_some() {
        json!({"id":id,"pageId":page_id,"error":"이미 전달한 화면입니다. 현재 화면을 새로 찍어 주세요."})
    } else { result.clone() };
    state.receipts.lock().unwrap().insert(id.to_string(), receipt);
    Ok(result)
}
async fn execute_inner(app: &tauri::AppHandle, job: &Value) -> Result<Value, String> {
    let id = field(job, "id")?; let page_id = field(job, "pageId")?;
    if job["deadline"].as_u64().unwrap_or(0) < now() { return Err("REQUEST_EXPIRED: 이전 요청을 실행하지 않았습니다.".into()); }
    let action = &job["action"]; let kind = field(action, "kind")?;
    let observing = kind == "snapshot" || kind == "read";
    let page = current(app, page_id)?;
    let control: Control = serde_json::from_value(job["control"].clone()).map_err(|_| "제어권 정보가 올바르지 않습니다.")?;
    let view = app.get_webview(&label(page_id)).ok_or("웹 페이지가 닫혔습니다.")?;
    if !observing && kind != "control" && control != page.control { return Err("CONTROL_REVOKED".into()); }
    if kind == "control" {
        if control.generation < page.control.generation || (control.generation == page.control.generation && control.owner != page.control.owner) { return Err("CONTROL_REVOKED".into()); }
        if let Some(record) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(page_id) { record.control = control.clone(); }
    }
    let expected = &job["expected"];
    if !expected.is_null() && (expected["target"]["pageId"] != page_id || expected["target"]["profileId"] != page.profile_id || expected["target"]["navigationRevision"].as_u64() != Some(page.navigation_revision)) { return Err("STALE_DOCUMENT".into()); }
    let run = format!("api.run({}, {}, {})", action, json!(control), expected.get("documentNonce").unwrap_or(&Value::Null));
    if kind == "capture-preview" {
        use base64::Engine;
        let url = field(action, "url")?;
        let width = action["width"].as_u64().filter(|n| (160..=2560).contains(n)).ok_or("미리보기 너비를 확인해 주세요.")?;
        let height = action["height"].as_u64().filter(|n| (160..=2560).contains(n)).ok_or("미리보기 높이를 확인해 주세요.")?;
        let target = allowed_url(app, url)?;
        if width * height > 2_100_000 || target.host_str() != Some("127.0.0.1") || !target.path().starts_with("/preview/") {
            return Err("프로젝트 미리보기 주소와 화면 크기를 확인해 주세요.".into());
        }
        let check = || -> Result<(), String> {
            let current = current(app, page_id)?;
            if current.control != control || current.navigation_revision != page.navigation_revision || current.loading
                || current.url != url || view.url().map_err(|e| e.to_string())?.as_str() != url {
                return Err("프로젝트 미리보기의 페이지 또는 제어권이 바뀌었습니다. 현재 페이지를 확인하세요.".into());
            }
            Ok(())
        };
        check()?;
        let state = app.state::<SharedBrowser>();
        let scale = view.window().scale_factor().map_err(|e| e.to_string())?;
        let pos = view.position().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
        let size = view.size().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
        state.capturing.lock().unwrap().insert(page_id.to_owned());
        let detached = cfg!(target_os = "linux") && !page.visible;
        let capture: Result<Vec<u8>, String> = async {
            #[cfg(target_os = "linux")]
            if detached { platform::capture_surface(&view, page_id, Some((width as i32, height as i32))).await?; }
            // WKWebView subtracts title-bar overlap from its layout even when the
            // view is horizontally offscreen. Park a hidden tab below the window
            // chrome without opening a separate page or bringing the tab to the front.
            let (x, y) = if page.visible { (pos.x, pos.y) } else if cfg!(target_os = "macos") {
                let window_height = view.window().inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(scale).height;
                (-4096.0, window_height)
            } else { (-4096.0, 0.0) };
            if !detached {
                platform::set_bounds(&view, x, y, width as f64, height as f64)?;
                view.show().map_err(|e| e.to_string())?;
                platform::set_bounds(&view, x, y, width as f64, height as f64)?;
            }
            let expression = api_expression(&run);
            let mut measured = Value::Null;
            for _ in 0..100 {
                tokio::time::sleep(Duration::from_millis(25)).await;
                let metrics = evaluate(view.clone(), expression.clone()).await?;
                if let Some(error) = metrics["error"].as_str() { return Err(error.into()); }
                if metrics["width"] != width || metrics["height"] != height || metrics["ready"] != true {
                    measured = json!([metrics["width"], metrics["height"], metrics["ready"]]);
                    if !detached && (metrics["width"] != width || metrics["height"] != height) {
                        // A queued GTK allocation from the previously shown pane can arrive
                        // after the first resize. Re-assert until the document observes it.
                        platform::set_bounds(&view, x, y, width as f64, height as f64)?;
                    }
                    continue;
                }
                check()?;
                let png = crate::webview_capture::capture_viewport(&view, width, height,
                    metrics["scrollX"].as_f64().unwrap_or(0.0), metrics["scrollY"].as_f64().unwrap_or(0.0)).await?;
                if png.len() > 6 * 1024 * 1024 { return Err("화면이 너무 큽니다. 작은 너비와 높이로 다시 찍어 주세요.".into()); }
                let after = evaluate(view.clone(), expression.clone()).await?;
                if let Some(error) = after["error"].as_str() { return Err(error.into()); }
                if after["documentNonce"] != metrics["documentNonce"] { return Err("캡처 중 문서가 바뀌었습니다.".into()); }
                if after["width"] != width || after["height"] != height { continue; }
                check()?;
                return Ok(png);
            }
            Err(format!("프로젝트 화면이 {width}×{height}로 그려지지 않았습니다. 현재 화면 [너비, 높이, 준비] {measured}"))
        }.await;
        #[cfg(target_os = "linux")]
        let reattached = if detached { platform::capture_surface(&view, page_id, None).await } else { Ok(()) };
        #[cfg(not(target_os = "linux"))]
        let reattached: Result<(), String> = Ok(());
        if !page.visible { let _ = view.hide(); }
        let restored = reattached.and_then(|()| platform::set_bounds(&view, pos.x, pos.y, size.width.max(1.0), size.height.max(1.0)));
        state.capturing.lock().unwrap().remove(page_id);
        restored?;
        let png = capture?;
        return Ok(json!({"id":id,"pageId":page_id,"screenshot":{"png":base64::engine::general_purpose::STANDARD.encode(png)}}));
    }
    let expression = if kind == "navigate" {
        let target = allowed_url(app, field(action, "url")?)?;
        api_expression(&format!("(()=>{{const result={run};if(!result.error)location.assign({});return result;}})()", json!(target.as_str())))
    } else { api_expression(&run) };
    let value = evaluate(view.clone(), expression).await?;
    // Check a real document navigation before applying the same-document URL observed in
    // this result. A freshly observed SPA route is valid; an in-flight page reload is not.
    let same_document = (observing || kind == "press-page") && current(app, page_id)?.navigation_revision == page.navigation_revision;
    if observing && !same_document { return Err("STALE_DOCUMENT".into()); }
    update_control(app, page_id, &value);
    if let Some(error) = value["error"].as_str() { return Err(error.to_string()); }
    // The actual page can navigate while a callback is in flight. Never relabel old observations.
    if kind == "control" && current(app, page_id)?.control != control { return Err("CONTROL_REVOKED".into()); }
    match kind {
        "navigate" => (),
        "back" | "forward" | "reload" | "stop" => {
            // Recheck the document fence in the same JS action that navigates. No delayed raw navigation.
            let operation = match kind { "back" => "history.back()", "forward" => "history.forward()", "reload" => "location.reload()", _ => "window.stop()" };
            let script = api_expression(&format!("(()=>{{const checked=api.run({}, {}, null);if(checked.error)return checked;{operation};return checked;}})()", action, json!(control)));
            let checked = evaluate(view.clone(), script).await?;
            if let Some(error) = checked["error"].as_str() { return Err(error.into()); }
        }
        "close" => { close_popups(app, page_id); platform::detach(&view, page_id)?; view.close().map_err(|e| e.to_string())?; app.state::<SharedBrowser>().pages.lock().unwrap().remove(page_id); app.state::<SharedBrowser>().tab_requests.lock().unwrap().remove(page_id); return Ok(json!({"id":id,"pageId":page_id})); }
        "snapshot" | "read" | "control" | "click" | "fill" | "select" | "press" | "press-page" | "scroll" => (),
        _ => return Err("지원하지 않는 웹 동작입니다.".into()),
    }
    let fresh = current(app, page_id)?;
    let mut result = json!({"id":id,"pageId":page_id,"page":fresh});
    // A slide deck can change its hash synchronously in keydown. Its reply pins the next
    // page-wide key without granting any element reference from the previous slide.
    let key_target = kind == "press-page" && same_document && fresh.control == control
        && !fresh.loading && value["url"].as_str() == Some(fresh.url.as_str()) && value["documentNonce"].is_string();
    if observing || key_target {
        let text = if observing { value["text"].as_str().unwrap_or("") } else { "" };
        result[if observing { "observation" } else { "afterKey" }] = json!({"target":{"pageId":page_id,"profileId":page.profile_id,"navigationRevision":fresh.navigation_revision,"capabilities":page.capabilities},"documentNonce":value["documentNonce"],"observedAt":now(),"text":text});
    }
    Ok(result)
}

#[tauri::command]
pub async fn shared_browser(app: tauri::AppHandle, webview: Webview, command: Value) -> Result<Value, String> {
    // Check the calling WEBVIEW, not its containing window: remote children also live in main.
    if webview.label() != "main" { return Err("기본 앱 화면에서만 웹 탭을 관리할 수 있습니다.".into()); }
    match field(&command, "kind")? {
        "create" => create(&app, &webview, &command).await,
        // Explicit trusted-shell close works even if the document script has crashed.
        // This is never exposed as a remote-page or AI command.
        "close" => {
            let id = field(&command, "pageId")?;
            let profile = field(&command, "profileId")?;
            if !identifier(id) || !identifier(profile) { return Err("웹 탭 식별자가 올바르지 않습니다.".into()); }
            if let Ok(page) = current(&app, id) {
                if page.profile_id != profile { return Err("다른 프로필의 웹 탭입니다.".into()); }
                close_popups(&app, id);
                app.state::<SharedBrowser>().tab_requests.lock().unwrap().remove(id);
                if let Some(view) = app.get_webview(&label(id)) {
                    platform::detach(&view, id)?;
                    view.close().map_err(|error| error.to_string())?;
                }
                app.state::<SharedBrowser>().pages.lock().unwrap().remove(id);
            }
            Ok(Value::Null)
        }
        "execute" => execute(&app, &command["job"]).await,
        "download-directory" => {
            let id = field(&command, "pageId")?; let page = current(&app, id)?;
            if page.control.owner != "human" { return Err("직접 조작으로 전환한 뒤 저장 폴더를 선택해 주세요.".into()); }
            let directory = if command["directory"].is_null() { None } else {
                let path = std::path::PathBuf::from(field(&command, "directory")?);
                let canonical = path.canonicalize().map_err(|error| error.to_string())?;
                if !path.is_absolute() || !canonical.is_dir() { return Err("다운로드를 저장할 폴더를 선택해 주세요.".into()); }
                Some(canonical.to_string_lossy().to_string())
            };
            if let Some(page) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(id) { page.download_directory = directory; }
            Ok(json!(current(&app, id)?))
        }
        "permission-decision" => {
            let id = field(&command, "pageId")?.to_string(); let request_id = field(&command, "requestId")?.to_string();
            let page = current(&app, &id)?;
            if page.control.owner != "human" { return Err("직접 조작으로 전환한 뒤 권한을 결정해 주세요.".into()); }
            let allow = command["allow"].as_bool().ok_or("허용 또는 거절을 선택해 주세요.")?;
            let view = app.get_webview(&label(&id)).ok_or("웹 페이지가 닫혔습니다.")?;
            let remember = command["remember"].as_bool().unwrap_or(false);
            if remember && !page.capabilities.iter().any(|capability| capability == "permission_persistence") { return Err("이 환경에서는 요청별 권한만 결정할 수 있습니다.".into()); }
            platform::decide(view, app.state::<SharedBrowser>().pages.clone(), id.clone(), request_id, allow, remember).await?;
            Ok(json!(current(&app, &id)?))
        }
        "site-permission-forget" => {
            let id = field(&command, "pageId")?; let rule_id = field(&command, "ruleId")?; let page = current(&app, id)?;
            if page.control.owner != "human" { return Err("직접 조작으로 전환한 뒤 저장된 권한을 삭제해 주세요.".into()); }
            let origin = page.permission_store.remove(&page.profile_id, rule_id)?;
            let pages = app.state::<SharedBrowser>().pages.clone(); platform::permissions::refresh(&pages, &page.profile_id);
            let affected: Vec<_> = pages.lock().unwrap().values_mut().filter(|candidate| candidate.profile_id == page.profile_id && platform::permissions::origin(&candidate.url).as_deref() == Some(origin.as_str())).map(|page| {
                page.control = Control { generation: page.control.generation + 1, owner: "human".into() }; (page.page_id.clone(), page.control.clone())
            }).collect();
            // The button explicitly includes reloading this profile's affected tabs: active documents
            // do not retain a camera/microphone grant that the person just removed.
            for (page_id, control) in affected { if let Some(view) = app.get_webview(&label(&page_id)) {
                let action = json!({"kind":"control","control":control});
                let _ = evaluate(view.clone(), api_expression(&format!("api.run({action}, {}, null)", json!(control)))).await;
                platform::reset_permission(&view, &page_id)?; view.reload().map_err(|error| error.to_string())?;
            } }
            Ok(json!(current(&app, id)?))
        }
        "sign-ins" => sign_ins(&app, field(&command, "profileId")?).await,
        // B1: the person dismissed the 「차단된 새 창」 strip; it no longer keeps the tab awake.
        "popups-clear" => {
            let id = field(&command, "pageId")?;
            if !identifier(id) { return Err("웹 탭 식별자가 올바르지 않습니다.".into()); }
            if let Some(page) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(id) { page.popups.clear(); }
            Ok(Value::Null)
        }
        "download-cancel" => {
            let id = field(&command, "pageId")?.to_string(); let download_id = field(&command, "downloadId")?.to_string();
            if current(&app, &id)?.control.owner != "human" { return Err("직접 조작으로 전환한 뒤 다운로드를 취소해 주세요.".into()); }
            let view = app.get_webview(&label(&id)).ok_or("웹 페이지가 닫혔습니다.")?;
            platform::cancel_download(view, app.state::<SharedBrowser>().pages.clone(), id.clone(), download_id).await?;
            Ok(json!(current(&app, &id)?))
        }
        "list" => {
            let pages: Vec<Page> = app.state::<SharedBrowser>().pages.lock().unwrap().values().cloned().collect();
            let mut keys: HashMap<String, Vec<String>> = HashMap::new();
            let mut pressed: HashSet<String> = HashSet::new();
            for page in pages {
                if let Some(view) = app.get_webview(&label(&page.page_id)) {
                    // User input happens only on a visible page. Hidden pages keep the actual DOM/run.
                    if page.visible && !page.loading {
                        if let Ok(value) = evaluate(view, api_expression(&format!("api.state({})", json!(page.control)))).await {
                            update_control(&app, &page.page_id, &value);
                            let forwarded = forwarded_keys(&value);
                            if !forwarded.is_empty() { keys.insert(page.page_id.clone(), forwarded); }
                            // A press inside the page: only the flag, no position or target, goes to the app.
                            if value["pressed"] == true { pressed.insert(page.page_id.clone()); }
                        }
                    }
                } else { app.state::<SharedBrowser>().pages.lock().unwrap().remove(&page.page_id); }
            }
            // Keys go out with this one listing only (they are not kept on the page record).
            let mut listed: Vec<Value> = app.state::<SharedBrowser>().pages.lock().unwrap().values().map(|page| json!(page)).collect();
            let mut tabs = std::mem::take(&mut *app.state::<SharedBrowser>().tab_requests.lock().unwrap());
            for entry in listed.iter_mut() {
                let Some(id) = entry["pageId"].as_str().map(str::to_string) else { continue };
                if let Some(forwarded) = keys.remove(&id) { entry["keys"] = json!(forwarded); }
                if pressed.contains(&id) { entry["pressed"] = json!(true); }
                if let Some(urls) = tabs.remove(&id) { entry["openTabs"] = json!(urls); }
            }
            Ok(Value::Array(listed))
        }
        "present" => {
            let placements = command["pages"].as_array().ok_or("웹 페이지 위치가 올바르지 않습니다.")?;
            let pages: Vec<Page> = app.state::<SharedBrowser>().pages.lock().unwrap().values().cloned().collect();
            for page in pages {
                if app.state::<SharedBrowser>().capturing.lock().unwrap().contains(&page.page_id) { continue; }
                let Some(view) = app.get_webview(&label(&page.page_id)) else { continue };
                let position = placements.iter().find(|p| p["pageId"] == page.page_id && p["visible"] == true);
                if let Some(position) = position {
                    let number = |key: &str| position[key].as_f64().filter(|n| n.is_finite()).unwrap_or(0.0);
                    let width = number("width"); let height = number("height");
                    if width <= 1.0 || height <= 1.0 { let _ = view.hide(); continue; }
                    view.show().map_err(|e| e.to_string())?;
                    // GTK ignores allocation while hidden. Restore visibility before
                    // applying this pane's current size, not its previous allocation.
                    platform::set_bounds(&view, number("x"), number("y"), width, height)?;
                    if position["focus"] == true { view.set_focus().map_err(|e| e.to_string())?; }
                } else { view.hide().map_err(|e| e.to_string())?; }
                if let Some(record) = app.state::<SharedBrowser>().pages.lock().unwrap().get_mut(&page.page_id) { record.visible = position.is_some(); }
            }
            Ok(Value::Null)
        }
        _ => Err("지원하지 않는 브라우저 요청입니다.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_bookmark_keys_are_forwarded() {
        assert_eq!(forwarded_keys(&json!({"keys":["bookmark","bookmark-bar"]})), vec!["bookmark", "bookmark-bar"]);
        assert_eq!(forwarded_keys(&json!({"keys":["reload","bookmark",3,null,{"x":1}]})), vec!["bookmark"]);
        assert_eq!(forwarded_keys(&json!({"keys":["bookmark","bookmark","bookmark","bookmark","bookmark","bookmark"]})).len(), 4);
        assert!(forwarded_keys(&json!({"keys":"bookmark"})).is_empty());
        assert!(forwarded_keys(&json!({"url":"https://a.example/"})).is_empty());
    }

    #[test]
    fn only_sign_in_cookie_names_and_domains_are_taken_never_values() {
        let file = "# Netscape HTTP Cookie File\n\
#HttpOnly_.google.com\tTRUE\t/\tTRUE\t4102444800\tSID\tsecret-google-value\n\
github.com\tFALSE\t/\tTRUE\t4102444800\tuser_session\tsecret-github-value\n\
.evilgoogle.com\tTRUE\t/\tTRUE\t4102444800\tSID\tx\n\
.example.com\tTRUE\t/\tFALSE\t4102444800\ttrack\ty\n\
.dropbox.com\tTRUE\t/\tTRUE\t1000\tjar\texpired\n\
.slack.com\tTRUE\t/\tTRUE\t0\td\tsession\n\
broken line\n";
        let marks = cookie_marks(file, 2_000_000_000);
        assert_eq!(marks, vec![json!({"domain":"google.com","name":"SID"}), json!({"domain":"github.com","name":"user_session"}), json!({"domain":"slack.com","name":"d"})]);
        assert!(!serde_json::to_string(&marks).unwrap().contains("secret"));
        assert_eq!(sign_in_domain(".Accounts.Google.com").as_deref(), Some("accounts.google.com"));
        assert_eq!(sign_in_domain("google.com.evil.example"), None);
    }

    #[test]
    fn a_pop_up_label_belongs_to_exactly_one_tab_and_matches_no_capability() {
        let label = popup_label("page-a");
        assert!(label.starts_with("wb-popup:page-a:"));
        assert!(popup_of(&label, "page-a"));
        assert!(!popup_of(&label, "page"));
        assert!(!popup_of(&popup_label("page-a-b"), "page-a"));
        assert!(!popup_of("wb-page-page-a", "page-a"));
        assert_ne!(popup_label("page-a"), popup_label("page-a"));
        // The capabilities grant app commands to `main` and `session-*` only.
        for file in [include_str!("../capabilities/default.json"), include_str!("../capabilities/office-executor.json")] {
            let capability: Value = serde_json::from_str(file).unwrap();
            for pattern in capability["webviews"].as_array().unwrap().iter().filter_map(Value::as_str) {
                let matches = match pattern.strip_suffix('*') { Some(prefix) => label.starts_with(prefix), None => label == pattern };
                assert!(!matches, "{pattern} would grant a pop-up the app's commands");
            }
        }
    }
}
