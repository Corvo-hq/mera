//! The always-on-top caption window: who is speaking and the last lines. Placeholder layout.
use super::theme::*;
use crate::controller::{Controller, RecPhase};
use crate::exclusion::Exclusion;
use crate::i18n::{t, tf};
use gpui::{Context, Entity, IntoElement, Window, div, prelude::*, px, rgb};

pub struct Overlay {
    ctl: Entity<Controller>,
    pub exclusion: Exclusion,
    /// false where the window system wouldn't keep it above others (GNOME on Wayland)
    pub on_top: bool,
}

impl Overlay {
    pub fn new(ctl: Entity<Controller>, exclusion: Exclusion, on_top: bool, cx: &mut Context<Self>) -> Self {
        cx.observe(&ctl, |_, _, cx| cx.notify()).detach();
        Self { ctl, exclusion, on_top }
    }
}

impl Render for Overlay {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let c = self.ctl.read(cx);
        let lines = c.captions(6);
        let speaking = lines.last().filter(|_| c.phase == RecPhase::Live).map(|l| (if l.is_self { t("you") } else { l.name.clone() }, l.key.clone(), l.is_self));
        let (pause_ctl, stop_ctl) = (self.ctl.clone(), self.ctl.clone());
        let paused = c.phase == RecPhase::Paused;
        let dot = match c.phase {
            RecPhase::Live => ACCENT,
            RecPhase::Paused => 0xf59e0b,
            _ => MUTED,
        };
        let status = match c.phase {
            RecPhase::Reconnecting(n) => Some(tf("reconnecting", &[("n", &n.to_string())])),
            RecPhase::Connecting => Some(t("connecting")),
            RecPhase::Calibrating => Some(t("calibrating")),
            _ => None,
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(PAPER))
            .text_color(rgb(INK))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .px(px(10.))
                    .py(px(6.))
                    .border_b_1()
                    .border_color(rgb(BORDER))
                    .text_xs()
                    .child(div().size(px(8.)).rounded_full().bg(rgb(dot)))
                    .child(fmt_duration(c.elapsed_ms))
                    .when_some(speaking, |d, (name, key, me)| d.child(div().text_color(rgb(MUTED)).child(t("speaking"))).child(div().font_weight(gpui::FontWeight::SEMIBOLD).text_color(rgb(if me { INK } else { speaker_color(&key) })).child(name)))
                    .when_some(status, |d, s| d.child(div().text_color(rgb(MUTED)).child(s)))
                    .child(div().flex_1())
                    .child(super::main_window::button("ov-pause", if paused { t("resume") } else { t("pause") }, false, move |cx| {
                        pause_ctl.update(cx, |c, cx| {
                            if c.phase == RecPhase::Paused { c.resume() } else { c.pause() }
                            cx.notify()
                        })
                    }))
                    .child(super::main_window::button("ov-stop", t("stop"), true, move |cx| stop_ctl.update(cx, |c, cx| (c.stop_recording(), cx.notify()).1))),
            )
            .child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .justify_end()
                    .gap(px(6.))
                    .min_h_0()
                    .px(px(10.))
                    .py(px(8.))
                    .overflow_hidden()
                    .when(lines.is_empty(), |d| d.child(div().text_sm().text_color(rgb(MUTED)).child(t("waiting"))))
                    .children(lines.into_iter().map(|l| {
                        div()
                            .flex()
                            .flex_col()
                            .child(
                                div()
                                    .flex()
                                    .items_start()
                                    .gap(px(6.))
                                    .child(div().flex_none().pt(px(2.)).text_xs().font_weight(gpui::FontWeight::SEMIBOLD).text_color(rgb(if l.is_self { INK } else { speaker_color(&l.key) })).when(l.unknown, |d| d.italic()).child(if l.is_self { t("you") } else { l.name.clone() }))
                                    .child(div().flex_1().min_w_0().text_sm().when(!l.is_final, |d| d.text_color(rgb(MUTED))).child(l.text)),
                            )
                            .when_some(l.translation, |d, tr| d.child(div().text_xs().text_color(rgb(MUTED)).child(format!("↳ {tr}"))))
                    })),
            )
            .child(div().px(px(10.)).py(px(3.)).text_xs().text_color(rgb(MUTED)).child(match self.exclusion {
                Exclusion::Hidden => t("hiddenFromCapture"),
                _ => t("visibleToCapture"),
            }))
            .when(!self.on_top, |d| d.child(div().px(px(10.)).pb(px(4.)).text_xs().text_color(rgb(MUTED)).child(t("pinHint"))))
    }
}
