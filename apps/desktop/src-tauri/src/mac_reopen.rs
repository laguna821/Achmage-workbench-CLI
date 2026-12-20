//! Reopen the existing workspace only when no window owns the user's attention.

fn should_restore<'a>(
    headless: bool,
    windows: impl IntoIterator<Item = (&'a str, bool, bool)>,
) -> bool {
    if headless {
        return false;
    }
    let mut hidden_main = false;
    for (label, visible, minimized) in windows {
        if visible || minimized {
            return false;
        }
        hidden_main |= label == "main";
    }
    hidden_main
}

#[cfg(target_os = "macos")]
pub fn restore(app: &tauri::AppHandle) {
    use tauri::Manager;
    let windows = app.webview_windows();
    let states = windows.iter().map(|(label, window)| {
        (
            label.as_str(),
            window.is_visible().unwrap_or(true),
            window.is_minimized().unwrap_or(true),
        )
    });
    if should_restore(super::office_cli::data_dir(app).is_some(), states) {
        super::show_main(app);
    }
}

// Dock/Finder send Reopen. Switching back with Command-Tab only activates the app.
#[cfg(target_os = "macos")]
pub fn observe_activation(app: &tauri::AppHandle) -> impl Drop {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSNotification, NSNotificationCenter};
    use std::ptr::NonNull;

    struct Observer(Retained<ProtocolObject<dyn NSObjectProtocol>>);
    impl Drop for Observer {
        fn drop(&mut self) {
            // SAFETY: this is the exact token returned by the same notification center.
            unsafe { NSNotificationCenter::defaultCenter().removeObserver((*self.0).as_ref()) };
        }
    }

    let handle = app.clone();
    let callback = RcBlock::new(move |_: NonNull<NSNotification>| restore(&handle));
    // SAFETY: AppKit posts this on the main thread. The center copies the block,
    // which only captures a Send + Sync AppHandle. No notification escapes it.
    unsafe {
        Observer(
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(objc2_app_kit::NSApplicationDidBecomeActiveNotification),
                None,
                None,
                &callback,
            ),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::should_restore;

    const HIDDEN: (&str, bool, bool) = ("main", false, false);

    #[test]
    fn returning_to_a_closed_workspace_reveals_the_existing_main_window() {
        assert!(should_restore(false, [HIDDEN]));
        assert!(should_restore(false, [("print-1", false, false), HIDDEN]));
    }

    #[test]
    fn active_or_minimized_windows_keep_their_place() {
        assert!(!should_restore(false, [("main", true, false)]));
        assert!(!should_restore(false, [("main", false, true)]));
        assert!(!should_restore(false, [HIDDEN, ("session-1", true, false)]));
        assert!(!should_restore(false, [("session-1", false, true), HIDDEN]));
        assert!(!should_restore(false, [HIDDEN, ("popup-1", true, false)]));
    }

    #[test]
    fn hidden_export_and_startup_or_shutdown_never_show_a_workspace() {
        assert!(!should_restore(true, [HIDDEN]));
        assert!(!should_restore(false, []));
        assert!(!should_restore(false, [("print-1", false, false)]));
    }
}
