//! Mera desktop: sign in by pairing with a Mera server, record system audio + microphone into a
//! meeting, and show live captions in an always-on-top window that screen sharing can't see
//! (Windows, macOS).
// A release build on Windows opens no console window next to the app.
#![cfg_attr(all(target_os = "windows", not(debug_assertions)), windows_subsystem = "windows")]
mod controller;
#[cfg(test)]
mod e2e;
mod exclusion;
mod i18n;
mod icon;
mod report;
mod speakers;
mod files;
mod projects;
mod voice;
mod settings;
mod avatar;
mod prep;
mod friends;
mod assets;
mod tray;
mod views;

use controller::Controller;
use gpui::{App, Bounds, WindowBounds, WindowHandle, WindowKind, WindowOptions, point, prelude::*, px, size};
use gpui_platform::application;
use std::sync::mpsc::channel;
use std::time::Duration;
use tray::TrayAction;
use views::{main_window::MainWindow, overlay::Overlay};

fn main() {
    mera_client::api::install_crypto();
    let lang = std::env::var("LC_ALL").ok().or_else(|| std::env::var("LC_MESSAGES").ok()).or_else(|| std::env::var("LANG").ok());
    let cfg_path: std::path::PathBuf = std::env::var_os("MERA_DESKTOP_CONFIG").map(Into::into).unwrap_or_else(mera_client::config::default_path);
    // the language chosen in Settings, else the system's
    let chosen = mera_client::config::Config::load(&cfg_path).locale;
    i18n::init(i18n::pick_locale(chosen.as_deref().or(lang.as_deref())));

    application().with_assets(assets::Assets).run(move |cx: &mut App| {
        views::text_input::bind_keys(cx);
        let ctl = cx.new(|_| {
            let mut c = Controller::new(cfg_path);
            // MERA_OPEN=meeting:<id>[:<tab>] opens a report at start (for screenshots and trying a page)
            if let Ok(open) = std::env::var("MERA_OPEN") {
                c.open(&open);
            }
            c
        });
        let main = cx.open_window(main_options(cx), {
            let ctl = ctl.clone();
            move |window, cx| cx.new(|cx| MainWindow::new(ctl, window, cx))
        });
        let (tray_tx, tray_rx) = channel();
        let tray = tray::spawn(tray_tx);

        // one loop applies background results, session events and tray clicks, and opens/closes the
        // caption window with the recording
        cx.spawn(async move |cx| {
            let main: WindowHandle<MainWindow> = main.await?;
            cx.update(|cx| main.update(cx, |_, w, _| w.activate_window()))?;
            let mut overlay: Option<WindowHandle<Overlay>> = None;
            // a caption window sliding out, removed once the slide is over
            let mut leaving: Option<(WindowHandle<Overlay>, std::time::Instant)> = None;
            let mut was_recording = false;
            let mut was_wanted = false;
            loop {
                cx.background_executor().timer(Duration::from_millis(100)).await;
                let (quit, recording, wanted) = cx.update(|cx| {
                    let mut quit = false;
                    tray.poll();
                    for a in tray_rx.try_iter() {
                        match a {
                            TrayAction::Show => {
                                let _ = main.update(cx, |_, w, _| w.activate_window());
                            }
                            TrayAction::Record => ctl.update(cx, |c, cx| (c.record_new(""), cx.notify()).1),
                            TrayAction::Stop => ctl.update(cx, |c, cx| (c.stop_recording(), cx.notify()).1),
                            TrayAction::Quit => quit = true,
                        }
                    }
                    let (recording, wanted, focus) = ctl.update(cx, |c, cx| {
                        if c.tick() {
                            cx.notify();
                        }
                        if c.quit_requested {
                            quit = true;
                        }
                        if let Some(text) = c.clipboard.take() {
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
                        }
                        (c.recording.is_some(), c.overlay_wanted(), std::mem::take(&mut c.want_focus))
                    });
                    if focus {
                        let _ = main.update(cx, |_, w, _| w.activate_window());
                    }
                    (quit, recording, wanted)
                });
                if quit {
                    cx.update(|cx| {
                        ctl.update(cx, |c, _| c.stop_recording());
                        cx.quit()
                    });
                    return anyhow::Ok(());
                }
                if let Some((h, since)) = leaving.take_if(|(_, since)| since.elapsed() >= views::anim::SLIDE) {
                    let _ = since;
                    let _ = cx.update(|cx| h.update(cx, |_, w, _| w.remove_window()));
                }
                if recording != was_recording {
                    was_recording = recording;
                    tray.set(tray::TrayState { recording });
                }
                if wanted != was_wanted {
                    was_wanted = wanted;
                    if wanted {
                        // the first kind the window system accepts: a Wayland overlay layer where the
                        // compositor has one (KDE, sway, Hyprland), else a pop-up (X11: above all
                        // windows; GNOME Wayland: an ordinary window, and the overlay says how to pin it)
                        if let Some((h, _)) = leaving.take() {
                            let _ = cx.update(|cx| h.update(cx, |_, w, _| w.remove_window()));
                        }
                        overlay = None;
                        for (kind, on_top) in overlay_kinds() {
                            let opening = cx.update(|cx| {
                                let ctl = ctl.clone();
                                cx.open_window(overlay_options(kind, cx), move |window, cx| {
                                    let ex = exclusion::exclude_from_capture(window);
                                    cx.new(|cx| Overlay::new(ctl, ex, on_top, window, cx))
                                })
                            });
                            match opening.await {
                                Ok(h) => {
                                    overlay = Some(h);
                                    break;
                                }
                                Err(e) => log::info!("caption window kind not available: {e}"),
                            }
                        }
                    } else if let Some(h) = overlay.take() {
                        let _ = cx.update(|cx| h.update(cx, |o, _, cx| o.close(cx)));
                        leaving = Some((h, std::time::Instant::now()));
                    }
                }
            }
        })
        .detach_and_log_err(cx);
    });
}

fn main_options(cx: &App) -> WindowOptions {
    let bounds = Bounds::centered(None, size(px(1080.), px(740.)), cx);
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        app_id: Some("mera".into()),
        icon: assets::window_icon(),
        titlebar: Some(gpui::TitlebarOptions { title: Some("Mera".into()), ..Default::default() }),
        // the window system's frame where it offers one; on GNOME Wayland the app draws it (views/chrome.rs)
        window_decorations: Some(gpui::WindowDecorations::Server),
        window_min_size: Some(size(px(380.), px(480.))),
        // transparent around the frame the app draws (rounded corners, shadow)
        window_background: gpui::WindowBackgroundAppearance::Transparent,
        ..Default::default()
    }
}

fn on_wayland() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
}

/// Window kinds to try for the caption window, with whether each stays above other windows.
fn overlay_kinds() -> Vec<(WindowKind, bool)> {
    #[allow(unused_mut)]
    let mut kinds = vec![];
    #[cfg(target_os = "linux")]
    if on_wayland() {
        use gpui::layer_shell::{Anchor, KeyboardInteractivity, Layer, LayerShellOptions};
        kinds.push((
            WindowKind::LayerShell(LayerShellOptions {
                namespace: "mera-captions".into(),
                layer: Layer::Overlay,
                anchor: Anchor::TOP | Anchor::RIGHT,
                margin: Some((px(48.), px(24.), px(0.), px(0.))),
                keyboard_interactivity: KeyboardInteractivity::None,
                ..Default::default()
            }),
            true,
        ));
    }
    kinds.push((WindowKind::PopUp, !on_wayland()));
    kinds
}

/// Top-right corner of the primary display, not taking focus.
fn overlay_options(kind: WindowKind, cx: &App) -> WindowOptions {
    let (w, h) = (px(420.), px(280.));
    let origin = cx.primary_display().map(|d| {
        let b = d.bounds();
        point(b.origin.x + b.size.width - w - px(24.), b.origin.y + px(48.))
    });
    let bounds = Bounds { origin: origin.unwrap_or(point(px(40.), px(40.))), size: size(w, h) };
    WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), kind, focus: false, app_id: Some("mera".into()), icon: assets::window_icon(), ..Default::default() }
}
