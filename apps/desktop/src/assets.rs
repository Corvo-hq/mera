//! What the app draws from files: Lucide icons (the web's, apps/desktop/assets/icons, ISC) and the
//! Mera mark (the web's icon-512.png), built into the binary.
use gpui::{AssetSource, Result, SharedString};
use std::borrow::Cow;

macro_rules! icons {
    ($($name:literal),* $(,)?) => {
        const ICONS: &[(&str, &[u8])] = &[$((concat!("icons/", $name, ".svg"), include_bytes!(concat!("../assets/icons/", $name, ".svg")))),*];
    };
}
icons!("sun", "moon", "monitor", "languages", "user-round", "settings", "log-out", "chevrons-up-down", "quote");

/// The Mera mark (PNG): the window icon and the side bar's.
pub const MARK: &[u8] = include_bytes!("../../web/public/icon-512.png");

pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        Ok(ICONS.iter().find(|(p, _)| *p == path).map(|(_, b)| Cow::Borrowed(*b)))
    }
    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        Ok(ICONS.iter().filter(|(p, _)| p.starts_with(path)).map(|(p, _)| (*p).into()).collect())
    }
}

/// The window icon (X11 shows it; Wayland finds mera.desktop by the app id).
pub fn window_icon() -> Option<std::sync::Arc<image::RgbaImage>> {
    let img = image::load_from_memory(MARK).ok()?;
    Some(std::sync::Arc::new(img.resize(128, 128, image::imageops::FilterType::Lanczos3).to_rgba8()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_icon_is_a_drawable_svg() {
        for (path, bytes) in ICONS {
            let text = std::str::from_utf8(bytes).unwrap();
            assert!(text.starts_with("<svg") && text.contains("viewBox=\"0 0 24 24\""), "{path}");
            assert!(Assets.load(path).unwrap().is_some());
        }
        assert!(Assets.load("icons/nope.svg").unwrap().is_none());
    }

    #[test]
    fn the_window_icon_is_the_mark_made_small() {
        let icon = window_icon().unwrap();
        assert_eq!((icon.width(), icon.height()), (128, 128));
        // the mark's coral dot survives (top right)
        assert!(icon.pixels().any(|p| p[0] > 200 && p[1] < 140 && p[2] < 100 && p[3] > 200));
    }
}
