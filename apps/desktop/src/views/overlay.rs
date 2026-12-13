//! The caption window: recording state, who is speaking, and the last lines as they are heard.
use super::anim::{BREATH, FADE, SLIDE, ThemeFade, Typewriter, ease_out};
use super::main_window::frame_tokens;
use super::theme::{ACCENT, fmt_duration};
use super::{Kind, button, dot};
use crate::controller::{Controller, RecPhase};
use crate::exclusion::Exclusion;
use crate::i18n::{t, tf};
use gpui::{Animation, AnimationExt, Context, ElementId, Entity, FontWeight, IntoElement, Window, div, prelude::*, pulsating_between, px, relative, rgb};
use std::time::Instant;

/// lines shown at once
const LINES: usize = 3;

pub struct Overlay {
    ctl: Entity<Controller>,
    pub exclusion: Exclusion,
    /// false where the window system wouldn't keep it above others (GNOME on Wayland)
    pub on_top: bool,
    fade: ThemeFade,
    typer: Typewriter,
    opened: Instant,
    closing: Option<Instant>,
}

impl Overlay {
    pub fn new(ctl: Entity<Controller>, exclusion: Exclusion, on_top: bool, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&ctl, |_, _, cx| cx.notify()).detach();
        cx.observe_window_appearance(window, |_, _, cx| cx.notify()).detach();
        Self { ctl, exclusion, on_top, fade: ThemeFade::default(), typer: Typewriter::default(), opened: Instant::now(), closing: None }
    }

    /// Slide out; the window is removed after `anim::SLIDE`.
    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.closing = Some(Instant::now());
        cx.notify();
    }
}

impl Render for Overlay {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let reduce = cx.reduce_motion();
        let now = Instant::now();
        let tk = frame_tokens(&mut self.fade, self.ctl.read(cx).theme, window, reduce);

        // slide in from the right (and back out when the recording ends)
        let shown = match self.closing {
            Some(at) => 1.0 - ease_out(now.duration_since(at).as_secs_f32() / SLIDE.as_secs_f32()),
            None => ease_out(now.duration_since(self.opened).as_secs_f32() / SLIDE.as_secs_f32()),
        };
        let shown = if reduce { if self.closing.is_some() { 0.0 } else { 1.0 } } else { shown };
        let mut animating = self.closing.is_some() && shown > 0.0 || self.closing.is_none() && shown < 1.0;

        let c = self.ctl.read(cx);
        let lines = c.captions(LINES);
        let ids: Vec<&str> = lines.iter().map(|l| l.id.as_str()).collect();
        self.typer.keep(&ids);
        let speaking = lines.last().filter(|_| c.phase == RecPhase::Live).map(|l| if l.is_self { t("you") } else { l.name.clone() });
        let status = match c.phase {
            RecPhase::Reconnecting(n) => Some(tf("reconnecting", &[("n", &n.to_string())])),
            RecPhase::Connecting => Some(t("connecting")),
            RecPhase::Calibrating => Some(t("calibrating")),
            RecPhase::Paused => Some(t("paused")),
            _ => None,
        };
        let paused = c.phase == RecPhase::Paused;
        let live_dot = if c.phase == RecPhase::Live {
            dot(rgb(ACCENT), 8.).with_animation("breath", Animation::new(BREATH).repeat().with_easing(pulsating_between(0.35, 1.0)), |d, t| d.opacity(t)).into_any_element()
        } else {
            dot(tk.muted, 8.).into_any_element()
        };

        let header = div()
            .h(px(48.))
            .flex_none()
            .flex()
            .items_center()
            .gap(px(10.))
            .pl(px(16.))
            .pr(px(8.))
            .border_b_1()
            .border_color(tk.line)
            // the left part drags the window (where the window system lets an app move itself)
            .child(
                div()
                    .id("drag")
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .on_mouse_down(gpui::MouseButton::Left, |_, w, _| w.start_window_move())
                    .child(live_dot)
                    .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(fmt_duration(c.elapsed_ms)))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(tk.muted).child(status.or(speaking.map(|n| format!("{}{n}", t("speaking")))).unwrap_or_default())),
            )
            .child(button("ov-pause", if paused { t("resume") } else { t("pause") }, Kind::Outline, 32., &tk, act(&self.ctl, move |c| if paused { c.resume() } else { c.pause() })))
            .child(button("ov-stop", t("stop"), Kind::Stop, 32., &tk, act(&self.ctl, |c| c.stop_recording())))
            .child(button("ov-hide", "✕", Kind::Link, 0., &tk, act(&self.ctl, |c| c.hide_overlay())).w(px(28.)).h(px(28.)).text_size(px(15.)).text_color(tk.ink));

        let mut rows = vec![];
        for l in &lines {
            let (text, typing) = if reduce { (l.text.as_str(), false) } else { self.typer.reveal(&l.id, &l.text, now) };
            animating |= typing;
            let who = if l.is_self { t("you") } else { l.name.clone() };
            let color = if l.is_self { tk.ink } else { tk.speaker(&l.key) };
            let label = l.label.clone();
            rows.push(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .text_size(px(12.))
                            .child(div().font_weight(super::STRONG).text_color(color).child(who))
                            .when(l.unknown, |d| d.child(button(ElementId::Name(format!("name-{}", l.id).into()), t("nameVoice"), Kind::Link, 0., &tk, act(&self.ctl, move |c| c.start_naming(&label))).text_size(px(12.)).underline())),
                    )
                    .child(div().text_size(px(15.)).line_height(relative(1.55)).text_color(if l.is_final { tk.ink } else { tk.muted }).child(text.to_owned()))
                    .when_some(l.translation.clone(), |d, tr| {
                        d.child(
                            div()
                                .text_size(px(13.))
                                .line_height(relative(1.5))
                                .text_color(tk.muted)
                                .child(tr)
                                .with_animation(ElementId::Name(format!("tr-{}", l.id).into()), Animation::new(FADE).with_easing(ease_out), |d, t| d.opacity(t)),
                        )
                    }),
            );
        }

        // the AI's newest suggestion, until it is put away (the main window keeps them all)
        let card = c.live.latest().cloned().map(|card| {
            div()
                .flex_none()
                .mx(px(12.))
                .mt(px(10.))
                .relative()
                .child(super::card(&tk, &card).bg(tk.soft).pr(px(36.)))
                .child(div().absolute().top(px(6.)).right(px(6.)).child(button("ov-card-away", "✕", Kind::Link, 0., &tk, act(&self.ctl, |c| c.dismiss_card())).w(px(24.)).h(px(24.)).text_size(px(12.)).text_color(tk.muted)))
                .with_animation(ElementId::Name(format!("card-{}", card.id).into()), Animation::new(FADE).with_easing(ease_out), |d, t| d.opacity(t))
        });

        let footer = div()
            .flex_none()
            .px(px(16.))
            .py(px(8.))
            .border_t_1()
            .border_color(tk.line)
            .text_size(px(12.))
            .text_color(tk.muted)
            .child(match self.exclusion {
                Exclusion::Hidden => t("hiddenFromCapture"),
                _ => t("visibleToCapture"),
            })
            .when(!self.on_top, |d| d.child(div().pt(px(2.)).child(t("pinHint"))));

        if animating {
            window.request_animation_frame();
        }
        div().size_full().when_some(super::FONT, |d, f| d.font_family(f)).bg(tk.surface).overflow_hidden().child(
            div()
                .size_full()
                .ml(px(28. * (1. - shown)))
                .opacity(shown)
                .flex()
                .flex_col()
                .text_color(tk.ink)
                .child(header)
                .children(card)
                .child(
                    div()
                        .flex_1()
                        .min_h_0()
                        .overflow_hidden()
                        .flex()
                        .flex_col()
                        .justify_end()
                        .gap(px(14.))
                        .p(px(16.))
                        .when(lines.is_empty(), |d| d.child(div().text_size(px(14.)).text_color(tk.muted).child(t("waiting"))))
                        .children(rows),
                )
                .child(footer),
        )
    }
}

fn act(ctl: &Entity<Controller>, f: impl Fn(&mut Controller) + 'static) -> impl Fn(&mut Window, &mut gpui::App) + 'static {
    let ctl = ctl.clone();
    move |_, cx| {
        ctl.update(cx, |c, cx| {
            f(c);
            cx.notify()
        })
    }
}
