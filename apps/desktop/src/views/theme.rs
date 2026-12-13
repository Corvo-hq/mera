//! Colours. Neutral greys in two themes; the one accent (coral) only marks recording.
use gpui::Rgba;

pub struct Palette {
    /// behind cards and fields
    pub surface: u32,
    pub field: u32,
    /// the recording card
    pub soft: u32,
    pub line: u32,
    pub ink: u32,
    pub muted: u32,
    /// quiet level-meter bars
    pub bar: u32,
    /// speaker colours, same order as the web transcript's palette
    pub speakers: [u32; 7],
    /// status text: achieved / partial / missed / information
    pub good: u32,
    pub warn: u32,
    pub bad: u32,
    pub info: u32,
}

pub const LIGHT: Palette = Palette {
    surface: 0xffffff,
    field: 0xffffff,
    soft: 0xf4f4f4,
    line: 0xe2e2e2,
    ink: 0x0b0b0d,
    muted: 0x666666,
    bar: 0xc8c8c8,
    speakers: [0x3f6283, 0x8a4f39, 0x3b7356, 0x6e4a85, 0x7a6a3a, 0x3d6f78, 0x86455f],
    good: 0x1d6b45,
    warn: 0x8a5200,
    bad: 0xb3261e,
    info: 0x3f6283,
};

pub const DARK: Palette = Palette {
    surface: 0x161616,
    field: 0x1c1c1c,
    soft: 0x1f1f1f,
    line: 0x2a2a2a,
    ink: 0xededed,
    muted: 0x9a9a9a,
    bar: 0x3a3a3a,
    speakers: [0x8fb0cf, 0xd99a80, 0x86c3a2, 0xb99ad0, 0xcfbb86, 0x86c0cc, 0xd090ac],
    good: 0x6fcf97,
    warn: 0xf2b35a,
    bad: 0xff8a7a,
    info: 0x8fb0cf,
};

/// "signal coral": the recording dot and the stop button
pub const ACCENT: u32 = 0xff6b3d;
/// text on the accent
pub const ON_ACCENT: u32 = 0x0b0b0d;

/// A palette ready to draw, which can be blended into another (the theme switch fades).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tokens {
    pub surface: Rgba,
    pub field: Rgba,
    pub soft: Rgba,
    pub line: Rgba,
    pub ink: Rgba,
    pub muted: Rgba,
    pub bar: Rgba,
    pub speakers: [Rgba; 7],
    pub good: Rgba,
    pub warn: Rgba,
    pub bad: Rgba,
    pub info: Rgba,
}

fn c(hex: u32) -> Rgba {
    gpui::rgb(hex)
}
fn mix(a: Rgba, b: Rgba, t: f32) -> Rgba {
    Rgba { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t }
}

impl Tokens {
    pub fn of(p: &Palette) -> Self {
        Self { surface: c(p.surface), field: c(p.field), soft: c(p.soft), line: c(p.line), ink: c(p.ink), muted: c(p.muted), bar: c(p.bar), speakers: p.speakers.map(c), good: c(p.good), warn: c(p.warn), bad: c(p.bad), info: c(p.info) }
    }
    pub fn theme(dark: bool) -> Self {
        Self::of(if dark { &DARK } else { &LIGHT })
    }
    /// `t` = 0 is `self`, 1 is `to`
    pub fn blend(&self, to: &Tokens, t: f32) -> Self {
        if t >= 1.0 {
            return *to;
        }
        let t = t.max(0.0);
        let mut s = [self.speakers[0]; 7];
        for (i, v) in s.iter_mut().enumerate() {
            *v = mix(self.speakers[i], to.speakers[i], t);
        }
        Self {
            surface: mix(self.surface, to.surface, t),
            field: mix(self.field, to.field, t),
            soft: mix(self.soft, to.soft, t),
            line: mix(self.line, to.line, t),
            ink: mix(self.ink, to.ink, t),
            muted: mix(self.muted, to.muted, t),
            bar: mix(self.bar, to.bar, t),
            speakers: s,
            good: mix(self.good, to.good, t),
            warn: mix(self.warn, to.warn, t),
            bad: mix(self.bad, to.bad, t),
            info: mix(self.info, to.info, t),
        }
    }
    pub fn speaker(&self, key: &str) -> Rgba {
        self.speakers[speaker_index(key)]
    }
}

/// Which speaker colour a voice gets: the web transcript's hash (Transcript.tsx speakerColor).
pub fn speaker_index(key: &str) -> usize {
    let mut h: i32 = 0;
    for c in key.encode_utf16() {
        h = h.wrapping_mul(31).wrapping_add(c as i32);
    }
    (h.unsigned_abs() as usize) % 7
}

pub fn fmt_duration(ms: f64) -> String {
    let s = (ms / 1000.0).max(0.0) as u64;
    if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{:02}:{:02}", s / 60, s % 60) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn luminance(hex: u32) -> f64 {
        let ch = |s: u32| {
            let x = ((hex >> s) & 255) as f64 / 255.0;
            if x <= 0.03928 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) }
        };
        0.2126 * ch(16) + 0.7152 * ch(8) + 0.0722 * ch(0)
    }
    fn contrast(a: u32, b: u32) -> f64 {
        let (x, y) = (luminance(a), luminance(b));
        (x.max(y) + 0.05) / (x.min(y) + 0.05)
    }

    #[test]
    fn all_text_is_readable_in_both_themes() {
        // every colour text is drawn in, on every background it is drawn on: WCAG AA (4.5:1)
        for (name, p) in [("light", &LIGHT), ("dark", &DARK)] {
            for bg in [p.surface, p.field, p.soft] {
                for fg in [p.ink, p.muted, p.good, p.warn, p.bad, p.info].iter().chain(p.speakers.iter()) {
                    let r = contrast(*fg, bg);
                    assert!(r >= 4.5, "{name}: {fg:06x} on {bg:06x} is {r:.2}:1");
                }
            }
        }
        assert!(contrast(ON_ACCENT, ACCENT) >= 4.5);
    }

    #[test]
    fn speaker_colours_follow_the_web_app() {
        // indices computed with the web's speakerColor()
        assert_eq!(speaker_index("spk:1"), 1);
        assert_eq!(speaker_index("user:u_abc"), 0);
    }

    #[test]
    fn the_theme_switch_blends_from_one_palette_to_the_other() {
        let (l, d) = (Tokens::theme(false), Tokens::theme(true));
        assert_eq!(l.blend(&d, 0.0), l);
        assert_eq!(l.blend(&d, 1.0), d);
        let mid = l.blend(&d, 0.5).surface;
        assert!(mid.r < l.surface.r && mid.r > d.surface.r);
    }

    #[test]
    fn durations() {
        assert_eq!(fmt_duration(65_400.0), "01:05");
        assert_eq!(fmt_duration(3_725_000.0), "1:02:05");
    }
}
