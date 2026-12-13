//! UI strings come from the same source as the web app (apps/web/scripts/locales.py →
//! apps/web/src/i18n/*.json, the "desktop" section), so both apps say the same thing.
use std::collections::HashMap;
use std::sync::OnceLock;

const ZH_TW: &str = include_str!("../../web/src/i18n/zh-TW.json");
const EN: &str = include_str!("../../web/src/i18n/en.json");

pub struct Strings {
    map: HashMap<String, String>,
}

fn section(json: &str) -> HashMap<String, String> {
    let v: serde_json::Value = serde_json::from_str(json).expect("bundled locale is valid JSON");
    v["desktop"].as_object().map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))).collect()).unwrap_or_default()
}

/// zh-TW unless the system language is something else; then English.
pub fn pick_locale(lang: Option<&str>) -> &'static str {
    match lang {
        Some(l) if l.starts_with("zh") => "zh-TW",
        Some(l) if !l.is_empty() && l != "C" && l != "POSIX" && !l.starts_with("C.") => "en",
        _ => "zh-TW",
    }
}

impl Strings {
    pub fn load(locale: &str) -> Self {
        Self { map: section(if locale == "en" { EN } else { ZH_TW }) }
    }
    /// `{{name}}` placeholders are filled from `args`.
    pub fn t(&self, key: &str, args: &[(&str, &str)]) -> String {
        let mut s = self.map.get(key).cloned().unwrap_or_else(|| key.to_owned());
        for (k, v) in args {
            s = s.replace(&format!("{{{{{k}}}}}"), v);
        }
        s
    }
}

static STRINGS: OnceLock<Strings> = OnceLock::new();
pub fn init(locale: &str) {
    let _ = STRINGS.set(Strings::load(locale));
}
pub fn t(key: &str) -> String {
    STRINGS.get_or_init(|| Strings::load("zh-TW")).t(key, &[])
}
pub fn tf(key: &str, args: &[(&str, &str)]) -> String {
    STRINGS.get_or_init(|| Strings::load("zh-TW")).t(key, args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_languages_have_the_same_desktop_keys() {
        let (zh, en) = (section(ZH_TW), section(EN));
        assert!(zh.len() > 20);
        let mut a: Vec<_> = zh.keys().collect();
        let mut b: Vec<_> = en.keys().collect();
        a.sort();
        b.sort();
        assert_eq!(a, b);
    }

    #[test]
    fn fills_placeholders() {
        let s = Strings::load("zh-TW");
        assert_eq!(s.t("reconnecting", &[("n", "3")]), "重新連線中…（第 3 次）");
        assert_eq!(Strings::load("en").t("signedInAs", &[("name", "Yuan")]), "Signed in as Yuan");
    }

    #[test]
    fn picks_the_language_from_the_system() {
        assert_eq!(pick_locale(Some("zh_TW.UTF-8")), "zh-TW");
        assert_eq!(pick_locale(Some("en_US.UTF-8")), "en");
        assert_eq!(pick_locale(Some("C.UTF-8")), "zh-TW");
        assert_eq!(pick_locale(None), "zh-TW");
    }
}
