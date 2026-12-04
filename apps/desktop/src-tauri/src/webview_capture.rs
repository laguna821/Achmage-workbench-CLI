//! Platform PNG capture for both the Office converter and the project web tab.
use std::{sync::mpsc, time::Duration};
#[cfg(target_os = "windows")]
use base64::Engine;
use serde::Deserialize;
#[cfg(target_os = "windows")]
use serde_json::{json, Value};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip { pub x: f64, pub y: f64, pub width: f64, pub height: f64, pub page_x: f64, pub page_y: f64 }

pub async fn capture_viewport(view: &tauri::Webview, width: u64, height: u64, scroll_x: f64, scroll_y: f64) -> Result<Vec<u8>, String> {
    let clip = Clip { x: 0.0, y: 0.0, width: width as f64, height: height as f64, page_x: scroll_x, page_y: scroll_y };
    #[cfg(target_os = "linux")]
    { gtk_snapshot(view, clip, 1.0, false, Some((width, height))).await }
    #[cfg(not(target_os = "linux"))]
    snapshot(view, clip, 1.0, false).await
}

pub(crate) async fn wait<T: Send + 'static>(rx: mpsc::Receiver<Result<T, String>>) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(35))
        .map_err(|_| "문서 변환 화면이 응답하지 않습니다.".to_string())?)
        .await.map_err(|e| e.to_string())?
}

#[cfg(target_os = "linux")]
pub(crate) async fn snapshot(view: &tauri::Webview, clip: Clip, scale: f64, transparent: bool) -> Result<Vec<u8>, String> {
    gtk_snapshot(view, clip, scale, transparent, None).await
}

#[cfg(target_os = "linux")]
async fn gtk_snapshot(view: &tauri::Webview, clip: Clip, scale: f64, transparent: bool, viewport: Option<(u64, u64)>) -> Result<Vec<u8>, String> {
    use webkit2gtk::WebViewExt;
    let (tx, rx) = mpsc::channel();
    view.with_webview(move |platform| {
        platform.inner().snapshot(webkit2gtk::SnapshotRegion::Visible, if transparent { webkit2gtk::SnapshotOptions::TRANSPARENT_BACKGROUND } else { webkit2gtk::SnapshotOptions::empty() }, None::<&webkit2gtk::gio::Cancellable>, move |result| {
            let result = (|| {
                let source = result.map_err(|e| e.to_string())?;
                if let Some((width, height)) = viewport {
                    // WebKit can return physical pixels with a Cairo device scale of 1 on a HiDPI display.
                    let pixels = gtk::cairo::ImageSurface::try_from(source.clone()).map_err(|_| "프로젝트 화면의 픽셀 크기를 확인할 수 없습니다.")?;
                    if pixels.width() <= 0 || pixels.height() <= 0 { return Err("프로젝트 화면이 비어 있습니다.".into()); }
                    source.set_device_scale(f64::from(pixels.width()) / width as f64, f64::from(pixels.height()) / height as f64);
                }
                let image = gtk::cairo::ImageSurface::create(gtk::cairo::Format::ARgb32, (clip.width * scale).round() as i32, (clip.height * scale).round() as i32).map_err(|e| e.to_string())?;
                let canvas = gtk::cairo::Context::new(&image).map_err(|e| e.to_string())?;
                canvas.set_source_surface(&source, -clip.x * scale, -clip.y * scale).map_err(|e| e.to_string())?;
                canvas.paint().map_err(|e| e.to_string())?;
                let mut png = Vec::new(); image.write_to_png(&mut png).map_err(|e| e.to_string())?; Ok(png)
            })(); let _ = tx.send(result);
        });
    }).map_err(|e| e.to_string())?;
    wait(rx).await
}

#[cfg(target_os = "windows")]
pub(crate) async fn cdp(view: &tauri::Webview, method: &str, params: Value) -> Result<Value, String> {
    use windows::core::HSTRING;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    let (tx, rx) = mpsc::channel(); let method = method.to_owned();
    view.with_webview(move |platform| { unsafe {
        let failed = tx.clone();
        let result = platform.controller().CoreWebView2().and_then(|webview| webview.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, result| {
                let value = status.map_err(|e| e.to_string()).and_then(|_| serde_json::from_str(&result).map_err(|e| e.to_string()));
                let _ = tx.send(value); Ok(())
            }))));
        if let Err(error) = result { let _ = failed.send(Err(error.to_string())); }
    }}).map_err(|e| e.to_string())?;
    wait(rx).await
}

#[cfg(target_os = "windows")]
pub(crate) async fn snapshot(view: &tauri::Webview, clip: Clip, _scale: f64, transparent: bool) -> Result<Vec<u8>, String> {
    if transparent { cdp(view, "Emulation.setDefaultBackgroundColorOverride", json!({"color":{"r":0,"g":0,"b":0,"a":0}})).await?; }
    let result = cdp(view, "Page.captureScreenshot", json!({"format":"png","captureBeyondViewport":true,"clip":{"x":clip.page_x,"y":clip.page_y,"width":clip.width,"height":clip.height,"scale":1}})).await;
    if transparent { let _ = cdp(view, "Emulation.setDefaultBackgroundColorOverride", json!({})).await; }
    let reply = result?;
    base64::engine::general_purpose::STANDARD.decode(reply.get("data").and_then(Value::as_str).ok_or("그림 캡처를 받지 못했습니다.")?).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub(crate) async fn snapshot(view: &tauri::Webview, clip: Clip, scale: f64, _transparent: bool) -> Result<Vec<u8>, String> {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSPoint, NSRect, NSSize};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    let (tx, rx) = mpsc::channel();
    view.with_webview(move |platform| { unsafe {
        let webview = &*(platform.inner() as *const WKWebView);
        let config = WKSnapshotConfiguration::new(MainThreadMarker::new().unwrap());
        config.setRect(NSRect::new(NSPoint::new(clip.x * scale, clip.y * scale), NSSize::new(clip.width * scale, clip.height * scale)));
        config.setAfterScreenUpdates(true);
        let done = block2::RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            let result = (|| {
                if !error.is_null() { return Err((&*error).localizedDescription().to_string()); }
                if image.is_null() { return Err("문서 그림을 받지 못했습니다.".into()); }
                let tiff = (&*image).TIFFRepresentation().ok_or("문서 그림을 읽지 못했습니다.")?;
                let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff).ok_or("문서 그림을 해독하지 못했습니다.")?;
                let png = bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()).ok_or("문서 그림을 변환하지 못했습니다.")?;
                Ok(png.to_vec())
            })(); let _ = tx.send(result);
        });
        webview.takeSnapshotWithConfiguration_completionHandler(Some(&config), &done);
    }}).map_err(|e| e.to_string())?;
    wait(rx).await
}
