//! Tray icon with start/stop. Linux: StatusNotifierItem over D-Bus (KDE, GNOME with the AppIndicator
//! extension, most others). Windows / macOS: the notification area / menu bar via `tray-icon`, created
//! on the main thread; its menu clicks are forwarded by `Handle::poll`.
use std::sync::mpsc::Sender;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TrayAction {
    Show,
    Record,
    Stop,
    Quit,
}

pub struct TrayState {
    pub recording: bool,
}

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use ksni::blocking::TrayMethods;
    use ksni::menu::StandardItem;

    struct Tray {
        tx: Sender<TrayAction>,
        recording: bool,
        icon: Vec<ksni::Icon>,
    }

    impl ksni::Tray for Tray {
        fn id(&self) -> String {
            "mera".into()
        }
        fn title(&self) -> String {
            if self.recording { format!("Mera · {}", crate::i18n::t("live")) } else { "Mera".into() }
        }
        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            self.icon.clone()
        }
        fn activate(&mut self, _x: i32, _y: i32) {
            let _ = self.tx.send(TrayAction::Show);
        }
        fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
            let item = |label: String, a: TrayAction| -> ksni::MenuItem<Self> {
                StandardItem { label, activate: Box::new(move |t: &mut Self| {
                    let _ = t.tx.send(a);
                }), ..Default::default() }.into()
            };
            vec![
                item(crate::i18n::t("trayShow"), TrayAction::Show),
                if self.recording { item(crate::i18n::t("stop"), TrayAction::Stop) } else { item(crate::i18n::t("record"), TrayAction::Record) },
                ksni::MenuItem::Separator,
                item(crate::i18n::t("trayQuit"), TrayAction::Quit),
            ]
        }
    }

    pub struct Handle(Option<ksni::blocking::Handle<Tray>>);
    impl Handle {
        pub fn set(&self, s: TrayState) {
            if let Some(h) = &self.0 {
                h.update(|t| t.recording = s.recording);
            }
        }
    }

    pub fn spawn(tx: Sender<TrayAction>) -> Handle {
        let tray = Tray { tx, recording: false, icon: crate::icon::tray_icon().into_iter().collect() };
        Handle(tray.spawn().ok())
    }
}

#[cfg(target_os = "linux")]
impl imp::Handle {
    pub fn poll(&self) {}
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
mod imp {
    use super::*;
    use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
    use tray_icon::{TrayIcon, TrayIconBuilder};

    pub struct Handle {
        _tray: Option<TrayIcon>,
        record: MenuItem,
        stop: MenuItem,
        ids: Vec<(tray_icon::menu::MenuId, TrayAction)>,
        tx: Sender<TrayAction>,
    }

    impl Handle {
        pub fn set(&self, s: TrayState) {
            self.record.set_enabled(!s.recording);
            self.stop.set_enabled(s.recording);
        }
        /// Forward menu clicks (call from the UI loop).
        pub fn poll(&self) {
            while let Ok(e) = MenuEvent::receiver().try_recv() {
                if let Some((_, a)) = self.ids.iter().find(|(id, _)| *id == e.id) {
                    let _ = self.tx.send(*a);
                }
            }
        }
    }

    pub fn spawn(tx: Sender<TrayAction>) -> Handle {
        let t = crate::i18n::t;
        let (show, record, stop, quit) = (
            MenuItem::new(t("trayShow"), true, None),
            MenuItem::new(t("record"), true, None),
            MenuItem::new(t("stop"), false, None),
            MenuItem::new(t("trayQuit"), true, None),
        );
        let menu = Menu::new();
        let _ = menu.append_items(&[&show, &record, &stop, &PredefinedMenuItem::separator(), &quit]);
        let icon = crate::icon::rgba_32().and_then(|(w, h, px)| tray_icon::Icon::from_rgba(px, w, h).ok());
        let mut b = TrayIconBuilder::new().with_menu(Box::new(menu)).with_tooltip("Mera");
        if let Some(i) = icon {
            b = b.with_icon(i);
        }
        let ids = vec![
            (show.id().clone(), TrayAction::Show),
            (record.id().clone(), TrayAction::Record),
            (stop.id().clone(), TrayAction::Stop),
            (quit.id().clone(), TrayAction::Quit),
        ];
        Handle { _tray: b.build().ok(), record, stop, ids, tx }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
mod imp {
    use super::*;
    pub struct Handle;
    impl Handle {
        pub fn set(&self, _s: TrayState) {}
        pub fn poll(&self) {}
    }
    pub fn spawn(_tx: Sender<TrayAction>) -> Handle {
        Handle
    }
}

pub use imp::spawn;
