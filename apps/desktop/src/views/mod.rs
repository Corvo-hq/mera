//! Screens. They read `Controller` state and call its methods; everything else lives there.
pub mod anim;
pub mod chrome;
pub mod main_window;
pub mod overlay;
pub mod report;
pub mod speakers;
pub mod projects;
pub mod recognition;
pub mod settings;
pub mod prepare;
pub mod friends;
pub mod onboarding;
pub mod account;
pub mod text_input;
pub mod theme;

use crate::i18n::tf;
use chrono::{DateTime, Local, NaiveDate};
use gpui::{App, ElementId, Entity, FontWeight, Hsla, IntoElement, Rgba, SharedString, Window, div, prelude::*, px, relative, rgb};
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
    let d = div().id(id).flex().items_center().justify_center().cursor_pointer().on_click(move |_, w, cx| {
        cx.stop_propagation();
        on(w, cx)
    });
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

/// A click handler that changes the controller (and redraws).
pub fn act(ctl: &Entity<crate::controller::Controller>, f: impl Fn(&mut crate::controller::Controller) + 'static) -> impl Fn(&mut Window, &mut App) + 'static {
    let ctl = ctl.clone();
    move |_, cx| {
        ctl.update(cx, |c, cx| {
            f(c);
            cx.notify()
        })
    }
}

/// A click that does one thing (and does not reach what is underneath).
/// Facts about one thing side by side, spaced apart (not strung together with dots).
pub fn facts(tk: &Tokens, parts: impl IntoIterator<Item = String>) -> gpui::Div {
    div().flex().flex_wrap().gap_x(px(12.)).text_size(px(12.)).text_color(tk.muted).children(parts.into_iter().filter(|p| !p.is_empty()).map(|p| div().child(p)))
}

pub trait Tap {
    fn on_tap(self, f: impl Fn(&mut Window, &mut App) + 'static) -> Self;
}
impl Tap for gpui::Stateful<gpui::Div> {
    fn on_tap(self, f: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        self.on_click(move |_, w, cx| {
            cx.stop_propagation();
            f(w, cx)
        })
    }
}

/// What a badge says about its subject.
#[derive(Clone, Copy, PartialEq)]
pub enum Tone {
    Neutral,
    Info,
    Good,
    Warn,
    Bad,
}

fn tone_color(tk: &Tokens, tone: Tone) -> Rgba {
    match tone {
        Tone::Neutral => tk.muted,
        Tone::Info => tk.info,
        Tone::Good => tk.good,
        Tone::Warn => tk.warn,
        Tone::Bad => tk.bad,
    }
}

/// A small label: coloured text on the soft background.
pub fn badge(tk: &Tokens, text: impl Into<SharedString>, tone: Tone) -> gpui::Div {
    div().flex_none().px(px(7.)).py(px(1.)).rounded(px(5.)).bg(tk.soft).text_size(px(11.)).text_color(tone_color(tk, tone)).child(text.into())
}

/// A tick box with its label; the whole row is clickable.
pub fn checkbox(id: impl Into<ElementId>, checked: bool, label: impl Into<SharedString>, tk: &Tokens, disabled: bool, on: impl Fn(&mut Window, &mut App) + 'static) -> gpui::Stateful<gpui::Div> {
    let bx = div()
        .flex_none()
        .size(px(16.))
        .rounded(px(4.))
        .border_1()
        .border_color(if checked { tk.ink } else { tk.muted })
        .when(checked, |d| d.bg(tk.ink))
        .flex()
        .items_center()
        .justify_center()
        .when(checked, |d| d.child(div().text_size(px(11.)).text_color(tk.surface).child("✓")));
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(px(8.))
        .text_size(px(13.))
        .when(disabled, |d| d.opacity(0.5))
        .when(!disabled, |d| d.cursor_pointer().on_click(move |_, w, cx| on(w, cx)))
        .child(bx)
        .child(label.into())
}

/// One choice of a few, side by side.
pub fn chip(id: impl Into<ElementId>, label: impl Into<SharedString>, on_now: bool, tk: &Tokens, on: impl Fn(&mut Window, &mut App) + 'static) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex_none()
        .px(px(10.))
        .h(px(28.))
        .flex()
        .items_center()
        .rounded(px(6.))
        .border_1()
        .text_size(px(13.))
        .cursor_pointer()
        .on_click(move |_, w, cx| on(w, cx))
        .when(on_now, |d| d.border_color(tk.ink).bg(tk.soft).font_weight(FontWeight::MEDIUM))
        .when(!on_now, |d| d.border_color(tk.line).text_color(tk.muted).hover(|s| s.bg(tk.soft)))
        .child(label.into())
}

/// A row of tabs; the open one is underlined in ink. Scrolls sideways when narrow, without a scrollbar.
pub fn tab_bar(id: &'static str, tabs: Vec<(SharedString, bool, Box<dyn Fn(&mut Window, &mut App)>)>, tk: &Tokens) -> gpui::Stateful<gpui::Div> {
    let line = tk.line;
    div().id(id).flex().gap(px(4.)).overflow_x_scroll().border_b_1().border_color(line).children(tabs.into_iter().enumerate().map(|(i, (label, open, on))| {
        div()
            .id((id, i))
            .flex_none()
            .px(px(12.))
            .pt(px(8.))
            .pb(px(9.))
            .text_size(px(14.))
            .cursor_pointer()
            .border_b_2()
            .border_color(if open { tk.ink } else { gpui::transparent_black().into() })
            .when(open, |d| d.font_weight(FontWeight::MEDIUM))
            .when(!open, |d| d.text_color(tk.muted).hover(|s| s.text_color(tk.ink)))
            .on_click(move |_, w, cx| on(w, cx))
            .child(label)
    }))
}

/// A dialog over the page: a dimmed backdrop (click it to close) and a card.
pub fn dialog(tk: &Tokens, title: impl Into<SharedString>, body: impl IntoElement, width: f32, on_close: impl Fn(&mut Window, &mut App) + 'static) -> gpui::Stateful<gpui::Div> {
    div()
        .id("dialog")
        .absolute()
        .top_0()
        .left_0()
        .size_full()
        .bg(Hsla { h: 0., s: 0., l: 0., a: 0.4 })
        .flex()
        .items_center()
        .justify_center()
        .p(px(24.))
        .on_click(move |_, w, cx| on_close(w, cx))
        .child(
            div()
                .id("dialog-card")
                .occlude()
                .on_click(|_, _, cx| cx.stop_propagation())
                .w(px(width))
                .max_w_full()
                .max_h(relative(0.9))
                .overflow_y_scroll()
                .p(px(20.))
                .rounded(px(12.))
                .bg(tk.surface)
                .border_1()
                .border_color(tk.line)
                .flex()
                .flex_col()
                .gap(px(14.))
                .child(div().text_size(px(16.)).font_weight(STRONG).child(title.into()))
                .child(body),
        )
}

/// A heading inside a page.
pub fn heading(tk: &Tokens, text: impl Into<SharedString>) -> gpui::Div {
    let _ = tk;
    div().text_size(px(15.)).font_weight(STRONG).child(text.into())
}

/// An empty state: a title and a hint.
pub fn empty(tk: &Tokens, title: impl Into<SharedString>, hint: Option<String>) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(6.))
        .py(px(48.))
        .child(div().text_size(px(15.)).font_weight(FontWeight::MEDIUM).child(title.into()))
        .when_some(hint, |d, h| d.child(div().max_w(px(420.)).text_size(px(13.)).text_color(tk.muted).text_center().child(h)))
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

/// One of the AI's live cards: its kind, title and text.
pub fn card(tk: &Tokens, card: &mera_protocol::Card) -> gpui::Div {
    div()
        .p(px(12.))
        .rounded(px(8.))
        .bg(tk.surface)
        .border_1()
        .border_color(tk.line)
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(div().text_size(px(11.)).text_color(tk.muted).child(crate::i18n::t(&format!("cards.{}", card.kind))))
        .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(card.title.clone()))
        .when(!card.body.is_empty(), |d| d.child(div().text_size(px(13.)).line_height(relative(1.5)).child(card.body.clone())))
}
