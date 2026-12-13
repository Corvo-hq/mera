//! Motion that depends on time, kept apart from drawing so it can be tested: captions that type
//! themselves out, and the fade between themes. (Motion GPUI can run on its own, such as the
//! breathing dot or the window sliding in, is set up where it is drawn.)
use super::theme::Tokens;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use unicode_segmentation::UnicodeSegmentation;

/// screen changes, translations fading in
pub const FADE: Duration = Duration::from_millis(320);
/// the caption window sliding in and out
pub const SLIDE: Duration = Duration::from_millis(400);
/// the theme switch
pub const THEME_FADE: Duration = Duration::from_millis(250);
/// the recording dot's breath
pub const BREATH: Duration = Duration::from_millis(1600);

/// characters a second a caption types at, before catching up
const TYPE_RATE: f32 = 40.0;

pub fn ease_out(t: f32) -> f32 {
    1.0 - (1.0 - t.clamp(0.0, 1.0)).powi(3)
}

/// Captions appear character by character, as if typed; a line that falls far behind speeds up so
/// the text on screen is never much older than what was heard.
#[derive(Default)]
pub struct Typewriter {
    lines: HashMap<String, (f32, Instant)>,
}

impl Typewriter {
    /// How much of line `id` (its text) to show at `now`, and whether it is still typing.
    pub fn reveal<'a>(&mut self, id: &str, text: &'a str, now: Instant) -> (&'a str, bool) {
        let total = text.graphemes(true).count();
        let (shown, last) = self.lines.entry(id.to_owned()).or_insert((0.0, now));
        let behind = (total as f32 - *shown).max(0.0);
        let dt = now.saturating_duration_since(*last).as_secs_f32();
        *shown = (*shown + dt * (TYPE_RATE + behind * 3.0)).min(total as f32);
        *last = now;
        let n = *shown as usize;
        let end = text.grapheme_indices(true).nth(n).map_or(text.len(), |(i, _)| i);
        (&text[..end], n < total)
    }
    /// Forget lines that scrolled away.
    pub fn keep(&mut self, ids: &[&str]) {
        self.lines.retain(|k, _| ids.contains(&k.as_str()));
    }
}

/// Colours fade from one theme to the other when it changes.
pub struct ThemeFade {
    dark: Option<bool>,
    from: Tokens,
    at: Instant,
}

impl Default for ThemeFade {
    fn default() -> Self {
        Self { dark: None, from: Tokens::theme(false), at: Instant::now() }
    }
}

impl ThemeFade {
    /// The colours to draw with at `now`, and whether they are still changing.
    pub fn tokens(&mut self, dark: bool, now: Instant) -> (Tokens, bool) {
        let target = Tokens::theme(dark);
        let t = now.saturating_duration_since(self.at).as_secs_f32() / THEME_FADE.as_secs_f32();
        match self.dark {
            None => {
                self.dark = Some(dark);
                self.from = target;
                (target, false)
            }
            Some(d) if d != dark => {
                // start from what is on screen now (a switch back mid-fade doesn't jump)
                self.from = self.from.blend(&Tokens::theme(d), ease_out(t));
                self.dark = Some(dark);
                self.at = now;
                (self.from, true)
            }
            Some(_) if t < 1.0 => (self.from.blend(&target, ease_out(t)), true),
            Some(_) => (target, false),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_caption_types_itself_out() {
        let mut tw = Typewriter::default();
        let t0 = Instant::now();
        assert_eq!(tw.reveal("a", "大家好，今天先看進度", t0), ("", true));
        let (shown, typing) = tw.reveal("a", "大家好，今天先看進度", t0 + Duration::from_millis(100));
        assert!(!shown.is_empty() && typing, "{shown}");
        assert_eq!(tw.reveal("a", "大家好，今天先看進度", t0 + Duration::from_secs(2)), ("大家好，今天先看進度", false));
    }

    #[test]
    fn a_long_line_catches_up_instead_of_lagging() {
        let mut tw = Typewriter::default();
        let t0 = Instant::now();
        let long = "字".repeat(200);
        tw.reveal("a", &long, t0);
        // at 40 a second this would take 5 s; catching up it is done in about one
        let (shown, _) = tw.reveal("a", &long, t0 + Duration::from_millis(600));
        assert!(shown.chars().count() > 100, "{}", shown.chars().count());
    }

    #[test]
    fn growing_text_continues_where_it_was_and_shrinking_text_is_cut() {
        let mut tw = Typewriter::default();
        let t0 = Instant::now();
        tw.reveal("a", "abc", t0);
        assert_eq!(tw.reveal("a", "abc", t0 + Duration::from_secs(1)).0, "abc");
        // the recogniser revised the line: more words come in typing, not all at once
        let (shown, typing) = tw.reveal("a", "abc defghijklmnop", t0 + Duration::from_millis(1010));
        assert!(shown.starts_with("abc") && shown.len() < 17 && typing);
        // and a shorter revision is never sliced inside a character
        assert_eq!(tw.reveal("a", "你好", t0 + Duration::from_secs(3)).0, "你好");
    }

    #[test]
    fn the_theme_fades_only_when_it_changes() {
        let mut f = ThemeFade::default();
        let t0 = Instant::now();
        assert_eq!(f.tokens(false, t0), (Tokens::theme(false), false));
        let (start, fading) = f.tokens(true, t0 + Duration::from_secs(5));
        assert!(fading);
        assert_eq!(start, Tokens::theme(false));
        let (mid, _) = f.tokens(true, t0 + Duration::from_secs(5) + Duration::from_millis(100));
        assert_ne!(mid, Tokens::theme(false));
        assert_ne!(mid, Tokens::theme(true));
        assert_eq!(f.tokens(true, t0 + Duration::from_secs(6)), (Tokens::theme(true), false));
    }
}
