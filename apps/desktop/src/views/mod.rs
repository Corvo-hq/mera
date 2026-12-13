//! Screens. Placeholder layouts on Mera's tokens until the designed screens arrive; they only read
//! `Controller` state and call its methods, so they can be replaced wholesale.
pub mod main_window;
pub mod overlay;
pub mod text_input;

pub mod theme {
    // the web app's tokens (apps/web/src/index.css)
    pub const INK: u32 = 0x0b0b0d;
    pub const PAPER: u32 = 0xfafafa;
    pub const PAPER_2: u32 = 0xf4f4f5;
    pub const BORDER: u32 = 0xe4e4e7;
    pub const MUTED: u32 = 0x71717a;
    /// the one accent ("signal coral")
    pub const ACCENT: u32 = 0xff6b3d;
    /// speaker colours (same palette as the web transcript)
    pub const SPEAKERS: [u32; 7] = [0x4F6D8F, 0x8F5F4F, 0x4F8F6D, 0x7A4F8F, 0x8F7F4F, 0x4F858F, 0x8F4F6A];

    pub fn speaker_color(key: &str) -> u32 {
        // same hash as apps/web/src/components/Transcript.tsx speakerColor
        let mut h: i32 = 0;
        for c in key.encode_utf16() {
            h = h.wrapping_mul(31).wrapping_add(c as i32);
        }
        SPEAKERS[(h.unsigned_abs() as usize) % SPEAKERS.len()]
    }

    pub fn fmt_duration(ms: f64) -> String {
        let s = (ms / 1000.0).max(0.0) as u64;
        if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{:02}:{:02}", s / 60, s % 60) }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn speaker_colours_match_the_web_app() {
            // values computed with the web's speakerColor()
            assert_eq!(speaker_color("spk:1"), SPEAKERS[1]);
            assert_eq!(speaker_color("user:u_abc"), SPEAKERS[0]);
        }
        #[test]
        fn durations() {
            assert_eq!(fmt_duration(65_400.0), "01:05");
            assert_eq!(fmt_duration(3_725_000.0), "1:02:05");
        }
    }
}
