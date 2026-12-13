//! Screens. They read `Controller` state and call its methods; everything else lives there.
pub mod anim;
pub mod chrome;
pub mod main_window;
pub mod overlay;
pub mod text_input;
pub mod theme;

use crate::i18n::tf;
use chrono::{DateTime, Local, NaiveDate};
use gpui::{App, ElementId, FontWeight, IntoElement, Rgba, SharedString, div, prelude::*, px, rgb};
use theme::{ACCENT, ON_ACCENT, Tokens};

/// Headings and names. Linux's usual CJK font (Noto Sans CJK) has no semibold, and asking for one
/// draws regular text, so it gets bold there.
#[cfg(target_os = "linux")]
pub const STRONG: FontWeight = FontWeight::BOLD;
#[cfg(not(target_os = "linux"))]
pub const STRONG: FontWeight = FontWeight::SEMIBOLD;

/// The typeface: on Linux one with bold CJK glyphs (Noto Sans CJK TC, Ubuntu's and Fedora's default
/// for Chinese); elsewhere the system's.
#[cfg(target_os = "linux")]
pub const FONT: Option<&str> = Some("Noto Sans CJK TC");
#[cfg(not(target_os = "linux"))]
pub const FONT: Option<&str> = None;

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    /// the screen's main action: ink on the page
    Primary,
    Outline,
    /// stopping a recording: the accent
    Stop,
    /// a quiet text action
    Link,
}

/// A button. `h` is its height in pixels (links ignore it).
pub fn button(id: impl Into<ElementId>, label: impl Into<SharedString>, kind: Kind, h: f32, tk: &Tokens, on: impl Fn(&mut gpui::Window, &mut App) + 'static) -> gpui::Stateful<gpui::Div> {
    let d = div().id(id).flex().items_center().justify_center().cursor_pointer().on_click(move |_, w, cx| on(w, cx));
    let d = match kind {
        Kind::Link => d.text_size(px(13.)).text_color(tk.muted).hover(|s| s.underline()),
        _ => d.h(px(h)).px(px(if h >= 40. { 18. } else { 12. })).rounded(px(if h >= 40. { 8. } else { 6. })).text_size(px(if h >= 40. { 14. } else { 13. })).font_weight(FontWeight::MEDIUM).hover(|s| s.opacity(0.88)),
    };
    match kind {
        Kind::Primary => d.bg(tk.ink).text_color(tk.surface),
        Kind::Outline => d.bg(tk.surface).border_1().border_color(tk.line).text_color(tk.ink),
        Kind::Stop => d.bg(rgb(ACCENT)).text_color(rgb(ON_ACCENT)),
        Kind::Link => d,
    }
    .child(label.into())
}

/// The box around a text field.
pub fn field(tk: &Tokens, input: impl IntoElement, h: f32) -> gpui::Div {
    div().flex().items_center().h(px(h)).px(px(12.)).rounded(px(8.)).border_1().border_color(tk.line).bg(tk.field).text_color(tk.ink).child(input)
}

/// The recording dot.
pub fn dot(color: Rgba, size: f32) -> gpui::Div {
    div().flex_none().size(px(size)).rounded_full().bg(color)
}

/// When a meeting was, for the list: "Today 14:00", "Yesterday 16:00", or the date.
pub fn when(iso: &str, today: NaiveDate) -> Option<String> {
    // the server sends SQLite's "YYYY-MM-DD HH:MM:SS" (UTC); RFC 3339 is read too
    let t = match DateTime::parse_from_rfc3339(iso) {
        Ok(t) => t.with_timezone(&Local),
        Err(_) => chrono::NaiveDateTime::parse_from_str(iso, "%Y-%m-%d %H:%M:%S").ok()?.and_utc().with_timezone(&Local),
    };
    let time = t.format("%H:%M").to_string();
    let date = t.date_naive();
    Some(if date == today {
        tf("today", &[("time", &time)])
    } else if today.pred_opt() == Some(date) {
        tf("yesterday", &[("time", &time)])
    } else {
        tf("date", &[("m", &t.format("%-m").to_string()), ("d", &t.format("%-d").to_string())])
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn meeting_times_read_like_a_person_would_say_them() {
        let at = |d: u32, h: u32| Local.with_ymd_and_hms(2026, 12, d, h, 5, 0).unwrap().to_rfc3339();
        let today = NaiveDate::from_ymd_opt(2026, 12, 13).unwrap();
        assert_eq!(when(&at(13, 14), today), Some(tf("today", &[("time", "14:05")])));
        assert_eq!(when(&at(12, 9), today), Some(tf("yesterday", &[("time", "09:05")])));
        assert_eq!(when(&at(1, 9), today), Some(tf("date", &[("m", "12"), ("d", "1")])));
        // the server's timestamps are UTC; the list shows them in local time
        let utc = "2026-12-13T12:00:00.000Z";
        let local = DateTime::parse_from_rfc3339(utc).unwrap().with_timezone(&Local);
        assert_eq!(when(utc, local.date_naive()), Some(tf("today", &[("time", &local.format("%H:%M").to_string())])));
        assert_eq!(when("2026-12-13 12:00:00", local.date_naive()), when(utc, local.date_naive()));
        assert_eq!(when("not a date", today), None);
    }
}
