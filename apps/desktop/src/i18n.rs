//! UI strings come from the same source as the web app (apps/web/scripts/locales.py →
//! apps/web/src/i18n/*.json), so both apps say the same thing. A bare key ("record") is from the
//! "desktop" section; a dotted one ("report.tabs.summary") is any of the web app's strings.
use std::collections::HashMap;
use std::sync::RwLock;

const ZH_TW: &str = include_str!("../../web/src/i18n/zh-TW.json");
const EN: &str = include_str!("../../web/src/i18n/en.json");

pub struct Strings {
    map: HashMap<String, String>,
    locale: &'static str,
}

fn flatten(prefix: &str, v: &serde_json::Value, out: &mut HashMap<String, String>) {
    match v {
        serde_json::Value::Object(o) => o.iter().for_each(|(k, v)| flatten(&if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") }, v, out)),
        serde_json::Value::String(s) => {
            out.insert(prefix.to_owned(), s.clone());
        }
        _ => {}
    }
}

fn all(json: &str) -> HashMap<String, String> {
    let v: serde_json::Value = serde_json::from_str(json).expect("bundled locale is valid JSON");
    let mut out = HashMap::new();
    flatten("", &v, &mut out);
    out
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
        let locale = if locale == "en" { "en" } else { "zh-TW" };
        Self { map: all(if locale == "en" { EN } else { ZH_TW }), locale }
    }
    /// `{{name}}` placeholders are filled from `args`.
    pub fn t(&self, key: &str, args: &[(&str, &str)]) -> String {
        let full = if key.contains('.') { key.to_owned() } else { format!("desktop.{key}") };
        let mut s = self.map.get(&full).cloned().unwrap_or_else(|| key.to_owned());
        for (k, v) in args {
            s = s.replace(&format!("{{{{{k}}}}}"), v);
        }
        s
    }
    pub fn has(&self, key: &str) -> bool {
        self.map.contains_key(key)
    }
}

static STRINGS: RwLock<Option<Strings>> = RwLock::new(None);
/// Set (or switch) the language.
pub fn init(locale: &str) {
    *STRINGS.write().unwrap() = Some(Strings::load(locale));
}
fn with<R>(f: impl FnOnce(&Strings) -> R) -> R {
    if STRINGS.read().unwrap().is_none() {
        init("zh-TW");
    }
    f(STRINGS.read().unwrap().as_ref().unwrap())
}
/// The language the app speaks now: "zh-TW" or "en".
pub fn current() -> &'static str {
    with(|s| s.locale)
}
pub fn t(key: &str) -> String {
    with(|s| s.t(key, &[]))
}
pub fn tf(key: &str, args: &[(&str, &str)]) -> String {
    with(|s| s.t(key, args))
}
/// `key` if that string exists, else `fallback` (for keys made from server values).
pub fn t_or(key: &str, fallback: &str) -> String {
    with(|s| if s.has(key) { s.t(key, &[]) } else { fallback.to_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(json: &str) -> Vec<String> {
        let mut k: Vec<String> = all(json).into_keys().collect();
        k.sort();
        k
    }

    #[test]
    fn both_languages_have_the_same_keys() {
        assert!(keys(ZH_TW).len() > 500);
        assert_eq!(keys(ZH_TW), keys(EN));
    }

    #[test]
    fn bare_keys_are_the_desktop_ones_and_dotted_keys_reach_the_web_strings() {
        let s = Strings::load("zh-TW");
        assert_eq!(s.t("reconnecting", &[("n", "3")]), "重新連線中…（第 3 次）");
        assert_eq!(s.t("report.tabs.summary", &[]), "摘要");
        assert_eq!(Strings::load("en").t("signedInAs", &[("name", "Yuan")]), "Signed in as Yuan");
        assert_eq!(Strings::load("en").t("report.tabs.summary", &[]), "Summary");
        // a missing key shows itself rather than nothing
        assert_eq!(s.t("no.such.key", &[]), "no.such.key");
    }

    #[test]
    fn picks_the_language_from_the_system() {
        assert_eq!(pick_locale(Some("zh_TW.UTF-8")), "zh-TW");
        assert_eq!(pick_locale(Some("en_US.UTF-8")), "en");
        assert_eq!(pick_locale(Some("C.UTF-8")), "zh-TW");
        assert_eq!(pick_locale(None), "zh-TW");
    }
}
