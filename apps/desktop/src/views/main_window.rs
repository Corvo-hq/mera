//! Main window: connect, confirm in the browser, then the meetings with the recording card.
use super::anim::{FADE, ThemeFade, ease_out};
use super::text_input::TextInput;
use super::theme::{ACCENT, Tokens, fmt_duration};
use super::{Kind, Tap, button, dot, field, when};
use crate::controller::{Controller, LEVEL_BARS, RecPhase, Route, Screen, Theme, sources_label};
use crate::i18n::{t, tf};
use gpui::{Animation, AnimationExt, Context, ElementId, Entity, Focusable, FontWeight, IntoElement, ScrollHandle, SharedString, Window, WindowAppearance, div, prelude::*, px, relative, rgb};
use std::time::{Duration, Instant};

pub struct MainWindow {
    ctl: Entity<Controller>,
    server: Entity<TextInput>,
    title: Entity<TextInput>,
    name: Entity<TextInput>,
    fade: ThemeFade,
    /// the voice whose name field was last shown (to focus the field when it opens)
    naming_shown: Option<String>,
    report: super::report::Inputs,
    project: super::projects::Inputs,
    settings: super::settings::Inputs,
    prepare: super::prepare::Inputs,
    /// the language the fields' hints are in (they are made again when it changes)
    locale: &'static str,
}

/// Below this width the side bar gives way to a row of links at the top.
pub const NARROW: f32 = 760.;

/// The pages in the side bar: (route, string key).
fn nav() -> Vec<(Route, &'static str)> {
    vec![(Route::Meetings, "nav.meetings"), (Route::Projects, "nav.projects"), (Route::Friends, "nav.friends"), (Route::Settings("profile".into()), "nav.settings")]
}

pub fn system_dark(window: &Window) -> bool {
    matches!(window.appearance(), WindowAppearance::Dark | WindowAppearance::VibrantDark)
}

/// Colours for this frame: the theme, fading for a moment after it changes.
pub fn frame_tokens(fade: &mut ThemeFade, theme: Theme, window: &Window, reduce_motion: bool) -> Tokens {
    let dark = theme.is_dark(system_dark(window));
    if reduce_motion {
        return Tokens::theme(dark);
    }
    let (tk, fading) = fade.tokens(dark, Instant::now());
    if fading {
        window.request_animation_frame();
    }
    tk
}

pub fn theme_label(theme: Theme) -> String {
    t(match theme {
        Theme::System => "themeSystem",
        Theme::Light => "themeLight",
        Theme::Dark => "themeDark",
    })
}

/// Fade in and rise 6px when `key` first appears.
fn appear(key: impl Into<SharedString>, el: gpui::Div) -> impl IntoElement {
    el.with_animation(ElementId::Name(key.into()), Animation::new(FADE).with_easing(ease_out), |d, t| d.opacity(t).mt(px(6. * (1. - t))))
}

impl MainWindow {
    pub fn new(ctl: Entity<Controller>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&ctl, |_, _, cx| cx.notify()).detach();
        cx.observe_window_appearance(window, |_, _, cx| cx.notify()).detach();
        let server_now = ctl.read(cx).server.clone();
        let server = cx.new(|cx| TextInput::new(cx, "http://localhost:8787", server_now));
        let (title, name, report, project, settings, prepare) = Self::inputs(cx);
        Self { ctl, server, title, name, fade: ThemeFade::default(), naming_shown: None, report, project, settings, prepare, locale: crate::i18n::current() }
    }

    /// Every text field (but the server's), with its hint in the app's language.
    fn inputs(cx: &mut Context<Self>) -> (Entity<TextInput>, Entity<TextInput>, super::report::Inputs, super::projects::Inputs, super::settings::Inputs, super::prepare::Inputs) {
        let title = cx.new(|cx| TextInput::new(cx, t("titlePlaceholder"), ""));
        let name = cx.new(|cx| TextInput::new(cx, t("namePlaceholder"), ""));
        let focus = cx.new(|cx| TextInput::new(cx, t("report.focusPlaceholder"), ""));
        let spk_name = cx.new(|cx| TextInput::new(cx, t("speakers.name"), ""));
        let role = cx.new(|cx| TextInput::new(cx, t("newMeeting.rolePlaceholder"), ""));
        let settings = super::settings::Inputs::new(cx);
        let prepare = super::prepare::Inputs::new(cx);
        let pname = cx.new(|cx| TextInput::new(cx, t("projects.namePlaceholder"), ""));
        let pobjective = cx.new(|cx| TextInput::new(cx, t("projects.objectiveHint"), ""));
        (title, name, super::report::Inputs { focus, name: spk_name, role, transcript: ScrollHandle::new() }, super::projects::Inputs { name: pname, objective: pobjective }, settings, prepare)
    }

    fn act(&self, f: impl Fn(&mut Controller) + 'static) -> impl Fn(&mut Window, &mut gpui::App) + 'static {
        let ctl = self.ctl.clone();
        move |_, cx| {
            ctl.update(cx, |c, cx| {
                f(c);
                cx.notify()
            })
        }
    }
}

impl Render for MainWindow {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let reduce = cx.reduce_motion();
        let theme = self.ctl.read(cx).theme;
        let tk = frame_tokens(&mut self.fade, theme, window, reduce);

        // the language changed: the fields' hints too
        if crate::i18n::current() != self.locale {
            self.locale = crate::i18n::current();
            (self.title, self.name, self.report, self.project, self.settings, self.prepare) = Self::inputs(cx);
            self.ctl.update(cx, |c, _| c.refill());
        }
        if let Some(text) = self.ctl.update(cx, |c, _| c.friends.fill.take()) {
            self.settings.friend.update(cx, |i, cx| i.set_text(&text, cx));
        }

        // focus the name field when it opens
        let naming = self.ctl.read(cx).naming.clone();
        if naming != self.naming_shown {
            if naming.is_some() {
                self.name.update(cx, |n, cx| n.clear(cx));
                window.focus(&self.name.focus_handle(cx), cx);
            }
            self.naming_shown = naming;
        }

        // a receipt asked to bring a transcript line into view
        if let Some(i) = self.ctl.update(cx, |c, _| c.report.as_mut().and_then(|p| p.scroll_to.take())) {
            self.report.transcript.scroll_to_item(i);
        }
        // a project dialog opened: its fields start with the project as it is (or empty)
        if let Some((name, objective)) = self.ctl.update(cx, |c, _| c.project.as_mut().and_then(|p| p.fill.take()).or_else(|| c.projects.fill.take())) {
            self.project.name.update(cx, |i, cx| i.set_text(&name, cx));
            self.project.objective.update(cx, |i, cx| i.set_text(&objective, cx));
        }
        if let Some(name) = self.ctl.update(cx, |c, _| c.recognition.fill.take()) {
            self.settings.contact.update(cx, |i, cx| i.set_text(&name, cx));
        }
        let (fill, secret) = self.ctl.update(cx, |c, _| (std::mem::take(&mut c.settings.fill), c.settings.secret_fields));
        for (i, f) in self.settings.fields.iter().enumerate() {
            f.update(cx, |f, _| f.set_secret(secret[i]));
        }
        for (name, text) in fill {
            if let Some(input) = self.settings.by_name(name) {
                input.update(cx, |i, cx| i.set_text(&text, cx));
            }
        }
        let fill = self.ctl.update(cx, |c, _| c.prep.as_mut().map(|p| std::mem::take(&mut p.fill)).unwrap_or_default());
        for (name, text) in fill {
            if let Some(input) = self.prepare.by_name(name) {
                input.update(cx, |i, cx| i.set_text(&text, cx));
            }
        }
        // a speaker dialog opened: its fields start with what is known
        if let Some((name, role)) = self.ctl.update(cx, |c, _| c.report.as_mut().and_then(|p| p.speakers.fill.take())) {
            self.report.name.update(cx, |i, cx| i.set_text(&name, cx));
            self.report.role.update(cx, |i, cx| i.set_text(&role, cx));
        }

        let c = self.ctl.read(cx);
        let bar = super::chrome::draws_title_bar(window).then(|| super::chrome::title_bar(window, &tk, "Mera", self.act(|c| c.quit())));
        if c.screen == Screen::Meetings {
            let narrow = f32::from(window.viewport_size().width) < NARROW;
            let page = div()
                .size_full()
                .flex()
                .flex_col()
                .when_some(super::FONT, |d, f| d.font_family(f))
                .bg(tk.surface)
                .text_color(tk.ink)
                .text_size(px(14.))
                .children(bar)
                .child(self.shell(c, &tk, narrow));
            return super::chrome::frame(window, &tk, page);
        }
        let (body, key) = match c.screen.clone() {
            Screen::Connect => (self.connect(c, &tk), "connect"),
            Screen::Pairing { user_code, verify_url } => (self.pairing(c, &tk, user_code, verify_url), "pairing"),
            Screen::Meetings => unreachable!(),
        };
        let footer = div()
            .flex()
            .justify_between()
            .items_center()
            .px(px(24.))
            .py(px(12.))
            .border_t_1()
            .border_color(tk.line)
            .child(button("theme", theme_label(c.theme), Kind::Link, 0., &tk, self.act(|c| c.cycle_theme())))
            .child(lang_switch(&self.ctl, &tk));

        let page = div()
            .size_full()
            .flex()
            .flex_col()
            .when_some(super::FONT, |d, f| d.font_family(f))
            .bg(tk.surface)
            .text_color(tk.ink)
            .text_size(px(14.))
            .children(bar)
            .when_some(c.notice.clone(), |d, n| d.child(div().mx(px(24.)).mt(px(16.)).px(px(12.)).py(px(10.)).rounded(px(8.)).bg(tk.soft).text_size(px(13.)).child(n)))
            .child(div().flex_1().min_h_0().child(appear(key, div().size_full().child(body))))
            .child(footer);
        super::chrome::frame(window, &tk, page)
    }
}

impl MainWindow {
    /// Signed in: the side bar (or, when narrow, a row of links) and the page.
    fn shell(&self, c: &Controller, tk: &Tokens, narrow: bool) -> gpui::Div {
        let current = match &c.route {
            Route::Meeting(_) | Route::Prepare(None) | Route::Onboarding => Route::Meetings,
            Route::Project(_) | Route::Prepare(Some(_)) => Route::Projects,
            Route::Settings(_) | Route::Enroll => Route::Settings("profile".into()),
            r => r.clone(),
        };
        let links = nav().into_iter().enumerate().map(|(i, (route, key))| {
            let on = route == current;
            let r2 = route.clone();
            div()
                .id(("nav", i))
                .px(px(12.))
                .py(px(7.))
                .rounded(px(6.))
                .text_size(px(14.))
                .cursor_pointer()
                .when(on, |d| d.bg(tk.soft).font_weight(FontWeight::MEDIUM))
                .when(!on, |d| d.text_color(tk.muted).hover(|s| s.text_color(tk.ink)))
                .on_tap(self.act(move |c| c.go(r2.clone())))
                .flex()
                .items_center()
                .gap(px(8.))
                .child(t(key))
                .when(route == Route::Friends && c.friends.incoming() > 0, |d| d.child(div().px(px(6.)).rounded_full().bg(rgb(ACCENT)).text_color(rgb(super::theme::ON_ACCENT)).text_size(px(11.)).child(c.friends.incoming().to_string())))
        });
        let rec = c.recording.as_ref().map(|r| {
            let title = r.title.clone();
            div()
                .id("nav-rec")
                .flex()
                .items_center()
                .gap(px(8.))
                .px(px(12.))
                .py(px(7.))
                .rounded(px(6.))
                .text_size(px(13.))
                .cursor_pointer()
                .hover(|s| s.bg(tk.soft))
                .on_tap(self.act(|c| c.go(Route::Meetings)))
                .child(dot(rgb(ACCENT), 8.))
                .child(div().flex_1().min_w_0().truncate().child(title))
                .child(div().text_color(tk.muted).child(fmt_duration(c.elapsed_ms)))
        });

        // the first run: its own pages, without the side bar
        if c.onboarding.is_some() && matches!(c.route, Route::Onboarding | Route::Enroll) {
            let notice = c.notice.clone().map(|n| div().absolute().bottom(px(20.)).left_0().right_0().flex().justify_center().child(div().max_w(px(520.)).px(px(16.)).py(px(10.)).rounded(px(8.)).bg(tk.ink).text_color(tk.surface).text_size(px(13.)).child(n)));
            if c.route == Route::Onboarding {
                return div().relative().size_full().child(super::onboarding::page(&self.ctl, c, tk, &self.settings.onboard_name, &self.settings.onboard_job)).children(notice);
            }
            let step = match c.enroll.as_ref().map(|e| e.step) {
                Some(crate::voice::Step::Passage(i)) => 2 + i,
                Some(crate::voice::Step::Build) => 5,
                Some(crate::voice::Step::Done) => 6,
                _ => 1,
            };
            let skip = c.enroll.as_ref().is_some_and(|e| e.step != crate::voice::Step::Done);
            let content = div()
                .w_full()
                .flex()
                .flex_col()
                .gap(px(12.))
                .child(super::recognition::enroll(&self.ctl, c, tk, narrow))
                .when(skip, |d| d.child(div().flex().justify_center().child(button("onboard-skip", t("vpflow.skip"), Kind::Link, 0., tk, self.act(|c| c.finish_onboarding())))));
            return div().relative().size_full().child(super::onboarding::shell(tk, super::onboarding::corner(&self.ctl, c, tk), super::onboarding::steps(tk, step), content)).children(notice);
        }
        let page: gpui::AnyElement = match &c.route {
            Route::Friends => super::friends::page(&self.ctl, c, tk, &self.settings.friend, narrow).into_any_element(),
            Route::Meeting(_) => match &c.report {
                Some(p) => super::report::render(&self.ctl, c, p, tk, &self.report, narrow).into_any_element(),
                None => div().into_any_element(),
            },
            Route::Prepare(_) => super::prepare::page(&self.ctl, c, tk, &self.prepare, narrow).into_any_element(),
            Route::Settings(_) => super::settings::page(&self.ctl, c, tk, &self.settings, narrow).into_any_element(),
            Route::Enroll => super::recognition::enroll(&self.ctl, c, tk, narrow).into_any_element(),
            Route::Projects => super::projects::list(&self.ctl, c, tk, &self.project, narrow).into_any_element(),
            Route::Project(_) => super::projects::detail(&self.ctl, c, tk, &self.project, narrow).into_any_element(),
            _ => self.meetings(c, tk).into_any_element(),
        };
        // a toast at the bottom, over the page (and its dialogs), so nothing below it moves
        let notice = c.notice.clone().map(|n| {
            div().absolute().bottom(px(20.)).left_0().right_0().flex().justify_center().px(px(24.)).child(
                div()
                    .id("notice")
                    .occlude()
                    .max_w(px(560.))
                    .flex()
                    .items_center()
                    .gap(px(14.))
                    .pl(px(16.))
                    .pr(px(10.))
                    .py(px(10.))
                    .rounded(px(8.))
                    .bg(tk.ink)
                    .text_color(tk.surface)
                    .text_size(px(13.))
                    .shadow_md()
                    .child(div().flex_1().line_height(relative(1.5)).child(n))
                    .child(div().id("notice-close").px(px(6.)).cursor_pointer().opacity(0.7).hover(|s| s.opacity(1.)).on_tap(self.act(|c| c.notice = None)).child("✕")),
            )
        });
        let main = div().relative().flex_1().min_w_0().h_full().flex().flex_col().child(div().flex_1().min_h_0().child(appear(format!("{:?}", c.route), div().size_full().child(page)))).children(notice);

        if narrow {
            let top = div()
                .flex()
                .items_center()
                .gap(px(4.))
                .px(px(16.))
                .py(px(8.))
                .border_b_1()
                .border_color(tk.line)
                .children(links)
                .child(div().flex_1())
                .children(rec.map(|r| r.max_w(px(160.))))
                .child(button("theme", theme_label(c.theme), Kind::Link, 0., tk, self.act(|c| c.cycle_theme())));
            return div().flex_1().min_h_0().w_full().flex().flex_col().child(top).child(main);
        }

        let side = div()
            .flex_none()
            .w(px(216.))
            .h_full()
            .flex()
            .flex_col()
            .gap(px(2.))
            .px(px(12.))
            .py(px(16.))
            .border_r_1()
            .border_color(tk.line)
            .child(div().px(px(12.)).pb(px(14.)).text_size(px(17.)).font_weight(super::STRONG).child("Mera"))
            .children(links)
            .child(div().flex_1())
            .children(rec)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .px(px(12.))
                    .pt(px(12.))
                    .mt(px(8.))
                    .border_t_1()
                    .border_color(tk.line)
                    .when_some(c.user_name.clone(), |d, n| d.child(div().text_size(px(13.)).truncate().child(n)))
                    .child(div().flex().flex_wrap().gap(px(12.)).child(button("theme", theme_label(c.theme), Kind::Link, 0., tk, self.act(|c| c.cycle_theme()))).child(lang_switch(&self.ctl, tk)).child(button("signout", t("signOut"), Kind::Link, 0., tk, self.act(|c| c.sign_out())))),
            );
        div().flex_1().min_h_0().w_full().flex().child(side).child(main)
    }

    fn connect(&self, c: &Controller, tk: &Tokens) -> gpui::Div {
        let (ctl, server) = (self.ctl.clone(), self.server.clone());
        div()
            .flex()
            .flex_col()
            .gap(px(20.))
            .pt(px(44.))
            .px(px(32.))
            .child(heading(tk, t("connectTitle"), t("connectBody")))
            .child(div().flex().flex_col().gap(px(6.)).child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).child(t("serverLabel"))).child(field(tk, self.server.clone(), 40.)))
            .child(
                button("signin", if c.busy { t("connecting") } else { t("signIn") }, Kind::Primary, 44., tk, move |_, cx| {
                    let s = server.read(cx).text();
                    ctl.update(cx, |c, cx| (c.sign_in(&s), cx.notify()).1);
                })
                .w_full(),
            )
    }

    fn pairing(&self, c: &Controller, tk: &Tokens, code: String, url: String) -> gpui::Div {
        let sweep = div().relative().h(px(2.)).w_full().bg(tk.soft).overflow_hidden().child(
            div()
                .absolute()
                .top_0()
                .h(px(2.))
                .w(relative(0.3))
                .bg(tk.ink)
                .with_animation("sweep", Animation::new(Duration::from_millis(1600)).repeat().with_easing(gpui::ease_in_out), |d, t| d.left(relative(-0.3 + 1.3 * t))),
        );
        div()
            .flex()
            .flex_col()
            .gap(px(24.))
            .pt(px(44.))
            .px(px(32.))
            .child(heading(tk, t("pairTitle"), t("pairBody")))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(34.)).font_weight(super::STRONG).child(code))
                    .child(sweep)
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(tf("pairValid", &[("n", &c.pairing_minutes_left().unwrap_or(10).to_string())]))),
            )
            .child(
                div()
                    .flex()
                    .justify_between()
                    .child(button("reopen", t("openInBrowser"), Kind::Link, 0., tk, move |_, _| crate::controller::open_in_browser(&url)))
                    .child(button("cancel", t("cancel"), Kind::Link, 0., tk, self.act(|c| c.cancel_sign_in()))),
            )
    }

    fn meetings(&self, c: &Controller, tk: &Tokens) -> gpui::Div {
        let head = div()
            .flex()
            .justify_between()
            .items_center()
            .px(px(24.))
            .pt(px(20.))
            .pb(px(16.))
            .child(div().text_size(px(18.)).font_weight(super::STRONG).child(t("meetings")))
            .child(button("refresh", t("refresh"), Kind::Link, 0., tk, self.act(|c| c.refresh())));

        let top = match &c.recording {
            Some(r) => appear("rec-card", self.recording_card(c, tk, r.title.clone())).into_any_element(),
            None => {
                let (ctl, title) = (self.ctl.clone(), self.title.clone());
                let quick = div()
                    .flex()
                    .gap(px(8.))
                    .child(div().flex_1().child(field(tk, self.title.clone(), 44.)))
                    .child(
                        button("record", "", Kind::Primary, 44., tk, move |_, cx| {
                            let s = title.read(cx).text();
                            title.update(cx, |t, cx| t.clear(cx));
                            ctl.update(cx, |c, cx| (c.record_new(&s), cx.notify()).1);
                        })
                        .gap(px(8.))
                        .child(dot(rgb(ACCENT), 8.))
                        .child(if c.busy { t("connecting") } else { t("record") }),
                    );
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .px(px(24.))
                    .pb(px(20.))
                    .child(quick)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .text_size(px(12.))
                            .child(button("prepare", t("setUp"), Kind::Link, 0., tk, self.act(|c| c.go(Route::Prepare(None)))).text_size(px(13.)))
                            .child(div().text_color(tk.muted).child(t("setUpHint"))),
                    )
                    .into_any_element()
            }
        };

        let today = chrono::Local::now().date_naive();
        let rows = c.meetings.iter().take(50).enumerate().map(|(i, m)| {
            let m2 = m.clone();
            let id = m.id.clone();
            let can_continue = m.status != "ended" && c.recording.is_none();
            let at = when(m.started_at.as_deref().unwrap_or(&m.created_at), today).unwrap_or_default();
            let meta = if m.status == "ended" { at } else { tf("notEnded", &[("when", &at)]) };
            div()
                .id(("meeting", i))
                .flex()
                .justify_between()
                .items_center()
                .gap(px(12.))
                .py(px(12.))
                .border_t_1()
                .border_color(tk.line)
                .cursor_pointer()
                .hover(|s| s.bg(tk.soft))
                .on_tap(self.act(move |c| c.go(Route::Meeting(id.clone()))))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(3.))
                        .min_w_0()
                        .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).truncate().child(if m.title.is_empty() { t("untitled") } else { m.title.clone() }))
                        .child(div().text_size(px(12.)).text_color(tk.muted).child(meta)),
                )
                .child(if can_continue {
                    button(("continue", i), t("continue"), Kind::Outline, 32., tk, self.act(move |c| c.record_into(&m2))).into_any_element()
                } else {
                    div().flex_none().text_size(px(13.)).text_color(tk.muted).child(fmt_duration(m.duration_ms)).into_any_element()
                })
        });

        div().size_full().max_w(px(760.)).flex().flex_col().child(head).child(top).child(
            div()
                .id("meetings")
                .flex_1()
                .min_h_0()
                .flex()
                .flex_col()
                .px(px(24.))
                .overflow_y_scroll()
                .when(c.meetings.is_empty(), |d| d.child(div().py(px(12.)).border_t_1().border_color(tk.line).text_size(px(13.)).text_color(tk.muted).child(t("noMeetings"))))
                .children(rows),
        )
    }

    fn recording_card(&self, c: &Controller, tk: &Tokens, title: String) -> gpui::Div {
        let status = match c.phase {
            RecPhase::Live => tf("recordingWith", &[("sources", &c.sources.map(sources_label).unwrap_or_default())]),
            RecPhase::Paused => t("paused"),
            RecPhase::Calibrating => t("calibrating"),
            RecPhase::Reconnecting(n) => tf("reconnecting", &[("n", &n.to_string())]),
            RecPhase::Connecting | RecPhase::Idle => t("connecting"),
        };
        let paused = c.phase == RecPhase::Paused;

        // newest level on the right; louder bars in the text colour
        let pad = LEVEL_BARS.saturating_sub(c.levels.len());
        let bars = (0..LEVEL_BARS).map(|i| {
            let l = if i < pad { 0.0 } else { c.levels[i - pad] };
            div().flex_1().h(px(3. + 25. * l)).rounded(px(2.)).bg(if l > 0.55 { tk.ink } else { tk.bar })
        });

        let voices = c.unknown_voices();
        let naming = c.naming.clone();
        let names = (!voices.is_empty()).then(|| {
            div().flex().flex_col().gap(px(8.)).pt(px(12.)).border_t_1().border_color(tk.line).child(div().text_size(px(12.)).text_color(tk.muted).child(t("unnamedVoices"))).children(voices.into_iter().enumerate().map(|(i, (label, name))| {
                let color = tk.speaker(&format!("spk:{label}"));
                if naming.as_deref() == Some(label.as_str()) {
                    let (ctl, input) = (self.ctl.clone(), self.name.clone());
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(6.))
                        .child(div().text_size(px(13.)).font_weight(super::STRONG).text_color(color).child(tf("nameFor", &[("who", &name)])))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(8.))
                                .child(div().flex_1().child(field(tk, self.name.clone(), 36.)))
                                .child(button("save-name", t("save"), Kind::Primary, 36., tk, move |_, cx| {
                                    let s = input.read(cx).text();
                                    ctl.update(cx, |c, cx| (c.name_speaker(&s), cx.notify()).1);
                                }))
                                .child(button("cancel-name", t("cancel"), Kind::Link, 0., tk, self.act(|c| c.cancel_naming()))),
                        )
                } else {
                    let l2 = label.clone();
                    div()
                        .flex()
                        .items_center()
                        .gap(px(12.))
                        .child(div().text_size(px(13.)).font_weight(super::STRONG).text_color(color).child(name))
                        .child(button(("name", i), t("nameVoice"), Kind::Link, 0., tk, self.act(move |c| c.start_naming(&l2))))
                }
            }))
        });

        div()
            .mx(px(24.))
            .mb(px(20.))
            .p(px(16.))
            .rounded(px(10.))
            .bg(tk.soft)
            .flex()
            .flex_col()
            .gap(px(14.))
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_start()
                    .gap(px(12.))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(4.))
                            .min_w_0()
                            .child(div().text_size(px(15.)).font_weight(super::STRONG).truncate().child(title.clone()))
                            .child(div().text_size(px(12.)).text_color(tk.muted).child(status))
                            .when_some(crate::prep::goal_shown(&c.live.objective, &title).map(str::to_owned), |d, g| d.child(div().text_size(px(13.)).line_height(relative(1.5)).child(format!("{}：{g}", t("goal")))))
                            .when(c.live.agent.is_some() || c.live.translate_to.is_some(), |d| {
                                d.child(
                                    div()
                                        .flex()
                                        .flex_wrap()
                                        .gap(px(6.))
                                        .pt(px(2.))
                                        .when_some(c.live.agent.clone(), |d, a| d.child(super::badge(tk, format!("{} {a}", t("live.metaAgent")), super::Tone::Neutral)))
                                        .when_some(c.live.translate_to.clone(), |d, l| d.child(super::badge(tk, format!("{} {}", t("live.metaTranslate"), if l == "en" { "English" } else { "繁體中文" }), super::Tone::Info))),
                                )
                            }),
                    )
                    .child(div().flex_none().text_size(px(24.)).font_weight(FontWeight::MEDIUM).child(fmt_duration(c.elapsed_ms))),
            )
            .child(div().h(px(28.)).flex().items_center().gap(px(3.)).children(bars))
            .child(
                div()
                    .flex()
                    .gap(px(8.))
                    .child(button("pause", if paused { t("resume") } else { t("pause") }, Kind::Outline, 40., tk, self.act(move |c| if paused { c.resume() } else { c.pause() })).flex_1())
                    .child(button("stop", t("stopAndSave"), Kind::Stop, 40., tk, self.act(|c| c.stop_recording())).flex_1()),
            )
            .when(c.overlay_hidden, |d| d.child(button("show-captions", t("showCaptions"), Kind::Link, 0., tk, self.act(|c| c.show_overlay()))))
            .children(names)
            .child(cards(c, tk))
    }
}

/// What the AI agent has suggested in this meeting, newest first.
fn cards(c: &Controller, tk: &Tokens) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .gap(px(8.))
        .pt(px(12.))
        .border_t_1()
        .border_color(tk.line)
        .child(div().text_size(px(12.)).text_color(tk.muted).child(t("suggestions")))
        .when(c.live.cards.is_empty(), |d| d.child(div().text_size(px(13.)).text_color(tk.muted).child(t("noSuggestions"))))
        .children(c.live.cards.iter().take(8).map(|card| super::card(tk, card)))
}

/// The other language, by its own name: one click switches the whole app.
fn lang_switch(ctl: &Entity<Controller>, tk: &Tokens) -> gpui::Stateful<gpui::Div> {
    let (code, name) = if crate::i18n::current() == "en" { ("zh-TW", "繁體中文") } else { ("en", "English") };
    let ctl = ctl.clone();
    button("lang", name, Kind::Link, 0., tk, move |_, cx| {
        ctl.update(cx, |c, cx| {
            c.switch_locale(code);
            cx.notify();
        })
    })
}

fn heading(tk: &Tokens, title: String, body: String) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(div().text_size(px(22.)).font_weight(super::STRONG).child(title))
        .child(div().text_size(px(14.)).line_height(relative(1.6)).text_color(tk.muted).child(body))
}
