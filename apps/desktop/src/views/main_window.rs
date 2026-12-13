//! Main window: connect / pairing / meetings + recording controls. Placeholder layout.
use super::text_input::TextInput;
use super::theme::*;
use crate::controller::{Controller, RecPhase, Screen};
use crate::i18n::{t, tf};
use gpui::{App, Context, Entity, IntoElement, MouseButton, SharedString, Window, div, prelude::*, px, rgb};

pub struct MainWindow {
    ctl: Entity<Controller>,
    server: Entity<TextInput>,
    title: Entity<TextInput>,
}

impl MainWindow {
    pub fn new(ctl: Entity<Controller>, cx: &mut Context<Self>) -> Self {
        cx.observe(&ctl, |_, _, cx| cx.notify()).detach();
        let server_now = ctl.read(cx).server.clone();
        let server = cx.new(|cx| TextInput::new(cx, "http://localhost:8787", server_now));
        let title = cx.new(|cx| TextInput::new(cx, t("titlePlaceholder"), ""));
        Self { ctl, server, title }
    }
}

pub fn button(id: &'static str, label: impl Into<SharedString>, primary: bool, on: impl Fn(&mut App) + 'static) -> impl IntoElement {
    div()
        .id(id)
        .px(px(12.))
        .py(px(6.))
        .rounded_md()
        .text_sm()
        .cursor_pointer()
        .when(primary, |d| d.bg(rgb(INK)).text_color(rgb(PAPER)))
        .when(!primary, |d| d.border_1().border_color(rgb(BORDER)).bg(rgb(0xffffff)))
        .hover(|s| s.opacity(0.85))
        .on_mouse_up(MouseButton::Left, move |_, _, cx| on(cx))
        .child(label.into())
}

impl Render for MainWindow {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let c = self.ctl.read(cx);
        let ctl = self.ctl.clone();
        let header = div()
            .flex()
            .items_center()
            .justify_between()
            .px(px(16.))
            .py(px(12.))
            .border_b_1()
            .border_color(rgb(BORDER))
            .child(div().flex().items_center().gap(px(8.)).child(div().size(px(10.)).rounded_full().bg(rgb(ACCENT))).child(div().font_weight(gpui::FontWeight::SEMIBOLD).child("Mera")))
            .when_some(c.user_name.clone(), |d, name| {
                let ctl = ctl.clone();
                d.child(
                    div()
                        .flex()
                        .gap(px(8.))
                        .items_center()
                        .text_xs()
                        .text_color(rgb(MUTED))
                        .child(tf("signedInAs", &[("name", &name)]))
                        .child(button("signout", t("signOut"), false, move |cx| ctl.update(cx, |c, cx| (c.sign_out(), cx.notify()).1))),
                )
            });

        let body = match c.screen.clone() {
            Screen::Connect => {
                let (ctl, server) = (ctl.clone(), self.server.clone());
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .p(px(16.))
                    .child(div().text_sm().child(t("server")))
                    .child(self.server.clone())
                    .child(div().text_xs().text_color(rgb(MUTED)).child(t("serverHint")))
                    .child(div().flex().child(button("signin", if c.busy { t("connecting") } else { t("signIn") }, true, move |cx| {
                        let s = server.read(cx).text();
                        ctl.update(cx, |c, cx| (c.sign_in(&s), cx.notify()).1);
                    })))
            }
            Screen::Pairing { user_code, verify_url } => {
                let ctl2 = ctl.clone();
                div()
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .p(px(16.))
                    .child(div().text_sm().child(tf("pairWaiting", &[("code", "")])))
                    .child(div().text_3xl().font_weight(gpui::FontWeight::SEMIBOLD).child(user_code))
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .child(button("reopen", t("openInBrowser"), false, move |_| crate::controller::open_in_browser(&verify_url)))
                            .child(button("cancel", t("cancel"), false, move |cx| ctl2.update(cx, |c, cx| (c.cancel_sign_in(), cx.notify()).1))),
                    )
            }
            Screen::Meetings => self.meetings(c, cx),
        };

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(PAPER))
            .text_color(rgb(INK))
            .child(header)
            .when_some(c.notice.clone(), |d, n| d.child(div().mx(px(16.)).mt(px(10.)).p(px(8.)).rounded_md().bg(rgb(PAPER_2)).text_xs().child(n)))
            .child(body)
    }
}

impl MainWindow {
    fn meetings(&self, c: &Controller, _cx: &Context<Self>) -> gpui::Div {
        let ctl = self.ctl.clone();
        let recording = c.recording.as_ref().map(|r| r.title.clone());
        let controls = match recording {
            Some(title) => {
                let (a, b) = (ctl.clone(), ctl.clone());
                let phase = match c.phase {
                    RecPhase::Connecting => t("connecting"),
                    RecPhase::Calibrating => t("calibrating"),
                    RecPhase::Live => t("live"),
                    RecPhase::Paused => t("paused"),
                    RecPhase::Reconnecting(n) => tf("reconnecting", &[("n", &n.to_string())]),
                    RecPhase::Idle => String::new(),
                };
                let sources = c.sources.map(crate::controller::sources_label).unwrap_or_default();
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .p(px(12.))
                    .rounded_md()
                    .border_1()
                    .border_color(rgb(BORDER))
                    .child(div().flex().justify_between().child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(title)).child(div().text_sm().child(fmt_duration(c.elapsed_ms))))
                    .child(div().h(px(4.)).w_full().rounded_full().bg(rgb(PAPER_2)).child(div().h(px(4.)).rounded_full().bg(rgb(ACCENT)).w(gpui::relative((c.level() * 4.0).min(1.0))).into_any_element()))
                    .child(div().flex().gap(px(6.)).items_center().text_xs().text_color(rgb(MUTED)).child(div().size(px(8.)).rounded_full().bg(rgb(if c.phase == RecPhase::Live { ACCENT } else { MUTED }))).child(phase).child(format!("· {sources}")))
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .child(if c.phase == RecPhase::Paused {
                                button("resume", t("resume"), false, move |cx| a.update(cx, |c, cx| (c.resume(), cx.notify()).1)).into_any_element()
                            } else {
                                button("pause", t("pause"), false, move |cx| a.update(cx, |c, cx| (c.pause(), cx.notify()).1)).into_any_element()
                            })
                            .child(button("stop", t("stop"), true, move |cx| b.update(cx, |c, cx| (c.stop_recording(), cx.notify()).1))),
                    )
            }
            None => {
                let (a, title) = (ctl.clone(), self.title.clone());
                div()
                    .flex()
                    .gap(px(8.))
                    .items_center()
                    .child(div().flex_1().child(self.title.clone()))
                    .child(button("record", if c.busy { t("connecting") } else { t("record") }, true, move |cx| {
                        let s = title.read(cx).text();
                        title.update(cx, |t, cx| t.clear(cx));
                        a.update(cx, |c, cx| (c.record_new(&s), cx.notify()).1);
                    }))
            }
        };
        let r = ctl.clone();
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .p(px(16.))
            .child(controls)
            .child(div().flex().justify_between().items_center().child(div().text_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(t("meetings"))).child(button("refresh", t("refresh"), false, move |cx| r.update(cx, |c, _| c.refresh()))))
            .child(
                div()
                    .id("meetings")
                    .flex()
                    .flex_col()
                    .overflow_y_scroll()
                    .when(c.meetings.is_empty(), |d| d.child(div().text_xs().text_color(rgb(MUTED)).child(t("noMeetings"))))
                    .children(c.meetings.iter().take(30).enumerate().map(|(i, m)| {
                        let (ctl, m2) = (ctl.clone(), m.clone());
                        let can_continue = m.status != "ended" && c.recording.is_none();
                        div()
                            .id(("meeting", i))
                            .flex()
                            .justify_between()
                            .items_center()
                            .py(px(6.))
                            .border_b_1()
                            .border_color(rgb(PAPER_2))
                            .child(div().text_sm().child(if m.title.is_empty() { t("untitled") } else { m.title.clone() }))
                            .child(
                                div()
                                    .flex()
                                    .gap(px(8.))
                                    .items_center()
                                    .child(div().text_xs().text_color(rgb(MUTED)).child(fmt_duration(m.duration_ms)))
                                    .when(can_continue, |d| d.child(button("continue", t("continue"), false, move |cx| ctl.update(cx, |c, cx| (c.record_into(&m2), cx.notify()).1)))),
                            )
                    })),
            )
    }
}
