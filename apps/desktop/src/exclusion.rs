//! Keep the caption window out of screen sharing and screen recording.
//!
//! * Windows 10 2004+: `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`; the window is simply
//!   absent from captures (Teams, Zoom, Meet, OBS).
//! * macOS: `NSWindow.sharingType = NSWindowSharingNone`. Respected by the classic capture APIs;
//!   ScreenCaptureKit-based apps on macOS 15+ may still show it.
//! * Linux: no standard mechanism (X11 and Wayland compositors decide). The app says so.
#[allow(unused_imports)]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Exclusion {
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    Hidden,
    Unsupported,
    Failed,
}

pub fn exclude_from_capture(window: &impl HasWindowHandle) -> Exclusion {
    let Ok(handle) = window.window_handle() else { return Exclusion::Failed };
    match handle.as_raw() {
        #[cfg(target_os = "windows")]
        RawWindowHandle::Win32(h) => {
            use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE};
            let ok = unsafe { SetWindowDisplayAffinity(h.hwnd.get() as _, WDA_EXCLUDEFROMCAPTURE) };
            if ok != 0 { Exclusion::Hidden } else { Exclusion::Failed }
        }
        #[cfg(target_os = "macos")]
        RawWindowHandle::AppKit(h) => {
            use objc2::msg_send;
            use objc2::runtime::AnyObject;
            unsafe {
                let view = h.ns_view.as_ptr() as *mut AnyObject;
                let window: *mut AnyObject = msg_send![view, window];
                if window.is_null() {
                    return Exclusion::Failed;
                }
                // NSWindowSharingNone = 0
                let _: () = msg_send![window, setSharingType: 0usize];
            }
            Exclusion::Hidden
        }
        _ => Exclusion::Unsupported,
    }
}
