//! Settings → Recognition: your voiceprints, the voiceprint library and the post-meeting analysis,
//! and the page that records your voiceprint.
use super::report::date_time;
use super::text_input::TextInput;
use super::theme::Tokens;
use super::{Kind, Tone, act, badge, button, checkbox, chip, dialog, field, heading, tab_bar};
use crate::controller::{Controller, Route};
use crate::i18n::{t, tf};
use crate::voice::{Mic, RecognitionDialog, Step};
use gpui::{Entity, FontWeight, SharedString, div, prelude::*, px, relative};

pub fn language_name(code: &str) -> String {
    t(if code == "en" { "vpflow.lang_en" } else { "vpflow.lang_zh" })
}

fn section(tk: &Tokens, title: String, description: String) -> gpui::Div {
    div()
        .p(px(20.))
        .rounded(px(8.))
        .border_1()
        .border_color(tk.line)
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(div().flex().flex_col().gap(px(4.)).child(heading(tk, title)).child(div().text_size(px(13.)).text_color(tk.muted).line_height(relative(1.5)).child(description)))
}

/// The settings page: its tabs, then the open one.
pub fn settings(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, name: &Entity<TextInput>, narrow: bool) -> gpui::Div {
    let tab = match &c.route {
        Route::Settings(t) => t.clone(),
        _ => "recognition".into(),
    };
    let tabs = vec![("recognition", "settings.tabs.recognition")]
        .into_iter()
        .map(|(id, key)| {
            let on: Box<dyn Fn(&mut gpui::Window, &mut gpui::App)> = Box::new(act(ctl, move |c| c.go(Route::Settings(id.into()))));
            (SharedString::from(t(key)), tab == id, on)
        })
        .collect();
    let pad = if narrow { 20. } else { 32. };
    let body = div().max_w(px(820.)).flex().flex_col().gap(px(20.)).child(div().text_size(px(22.)).font_weight(super::STRONG).child(t("nav.settings"))).child(tab_bar("settings-tabs", tabs, tk)).child(recognition(ctl, c, tk));
    let base = div().relative().size_full().child(div().id("settings-page").size_full().overflow_y_scroll().px(px(pad)).pt(px(24.)).pb(px(48.)).child(body));
    match recognition_dialog(ctl, c, tk, name) {
        Some(d) => base.child(d),
        None => base,
    }
}

fn recognition(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let r = &c.recognition;
    let list = r.voiceprints.as_ref().map(|v| v.voiceprints.clone());
    let can_add = r.can_add();
    let mine = section(tk, t("recognition.voiceprints"), t("voiceprint.description"))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(badge(tk, tf("recognition.enrolledCount", &[("n", &list.as_ref().map_or(0, |l| l.len()).to_string())]), if list.as_ref().is_some_and(|l| !l.is_empty()) { Tone::Good } else { Tone::Neutral }))
                .when(list.as_ref().is_some_and(|l| !l.is_empty()), |d| d.child(button("vp-add", t("recognition.add"), Kind::Outline, 28., tk, act(ctl, move |c| if can_add { c.start_enroll(None, None) })).when(!can_add, |b| b.opacity(0.5)))),
        )
        .child(match &list {
            None => div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading")),
            Some(l) if l.is_empty() => div()
                .flex()
                .flex_col()
                .items_start()
                .gap(px(10.))
                .child(div().text_size(px(14.)).child(t("voiceprint.none")))
                .child(button("vp-enroll", t("voiceprint.enroll"), Kind::Primary, 34., tk, act(ctl, |c| c.start_enroll(None, None)))),
            Some(l) => div().flex().flex_col().children(l.iter().enumerate().map(|(i, v)| {
                let (lang, id, id2) = (v.language.clone(), v.id.clone(), v.id.clone());
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .py(px(10.))
                    .when(i > 0, |d| d.border_t_1().border_color(tk.line))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(language_name(&v.language)))
                            .child(div().text_size(px(12.)).text_color(tk.muted).child(tf("recognition.enrolledOn", &[("date", &date_time(&v.created_at)), ("seconds", &format!("{:.0}", v.sample_seconds))]))),
                    )
                    .when(v.has_pyannote, |d| d.child(badge(tk, "pyannoteAI", Tone::Good)))
                    .child(button(("vp-redo", i), t("voiceprint.reenroll"), Kind::Link, 0., tk, act(ctl, move |c| c.start_enroll(Some(lang.clone()), Some(id.clone())))))
                    .child(button(("vp-delete", i), t("voiceprint.delete"), Kind::Link, 0., tk, act(ctl, move |c| c.recognition_dialog(Some(RecognitionDialog::DeleteVoiceprint(id2.clone()))))).text_color(tk.bad))
            })),
        })
        .child(div().text_size(px(12.)).text_color(tk.muted).child(t("voiceprint.privacy")));

    let contacts = r.contacts();
    let library = section(tk, t("library.title"), t("library.description"))
        .child(div().flex().child(badge(tk, tf("library.count", &[("n", &contacts.len().to_string())]), Tone::Neutral)))
        .child(if r.library.is_none() {
            div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading"))
        } else if contacts.is_empty() {
            div().text_size(px(13.)).text_color(tk.muted).child(t("library.empty"))
        } else {
            div().flex().flex_col().children(contacts.iter().enumerate().map(|(i, p)| {
                let (rid, did) = (p.id.clone(), p.id.clone());
                let several = p.voiceprints.len() > 1;
                div()
                    .flex()
                    .items_start()
                    .gap(px(12.))
                    .py(px(10.))
                    .when(i > 0, |d| d.border_t_1().border_color(tk.line))
                    .child(
                        div().flex_1().min_w_0().flex().flex_col().gap(px(3.)).child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(p.name.clone())).children(p.voiceprints.iter().enumerate().map(|(j, v)| {
                            let (vid, mid) = (v.id.clone(), v.meeting_id.clone());
                            let when = date_time(&v.created_at);
                            let label = match &v.meeting_title {
                                Some(title) => tf("library.fromMeeting", &[("title", if title.is_empty() { "—" } else { title }), ("date", &when)]),
                                None => when,
                            };
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .text_size(px(12.))
                                .text_color(tk.muted)
                                .child(match mid {
                                    Some(m) => button(SharedString::from(format!("lib-meeting-{i}-{j}")), label, Kind::Link, 0., tk, act(ctl, move |c| c.go(Route::Meeting(m.clone())))).text_size(px(12.)).text_color(tk.muted).into_any_element(),
                                    None => div().child(label).into_any_element(),
                                })
                                .child(format!("· {}", tf("library.seconds", &[("n", &format!("{:.0}", v.sample_seconds))])))
                                .when(several, |d| d.child(button(SharedString::from(format!("lib-sample-{i}-{j}")), "✕", Kind::Link, 0., tk, act(ctl, move |c| c.recognition_dialog(Some(RecognitionDialog::DeleteSample(vid.clone()))))).text_size(px(11.)).text_color(tk.bad)))
                        })),
                    )
                    .child(button(("lib-rename", i), t("library.rename"), Kind::Link, 0., tk, act(ctl, move |c| c.recognition_dialog(Some(RecognitionDialog::RenameContact(rid.clone()))))))
                    .child(button(("lib-delete", i), t("library.delete"), Kind::Link, 0., tk, act(ctl, move |c| c.recognition_dialog(Some(RecognitionDialog::DeleteContact(did.clone()))))).text_color(tk.bad))
            }))
        })
        .child(div().text_size(px(12.)).text_color(tk.muted).child(t("library.privacy")));

    let admin = matches!(c.role.as_deref(), Some("owner" | "admin"));
    let analysis = r.analysis.as_ref().map(|s| {
        let on = s.post_meeting_analysis;
        section(tk, t("analysis.title"), t("analysis.description"))
            .child(checkbox("analysis-on", on, t("analysis.toggle"), tk, !admin, act(ctl, move |c| c.set_analysis(Some(!on), None))))
            .child(div().text_size(px(13.)).child(t("analysis.retention")))
            .child(div().flex().flex_wrap().gap(px(6.)).children(["delete", "7d", "30d", "keep"].into_iter().map(|k| {
                let ch = chip(SharedString::from(format!("keep-{k}")), t(&format!("analysis.keep.{k}")), s.audio_retention == k, tk, act(ctl, move |c| if admin { c.set_analysis(None, Some(k)) }));
                if admin { ch } else { ch.opacity(0.6) }
            })))
            .child(div().text_size(px(12.)).text_color(tk.muted).child(t("analysis.retentionHint")))
            .when(s.voiceprint != "builtin", |d| d.child(div().text_size(px(12.)).text_color(tk.warn).child(t("analysis.needsBuiltin"))))
            .when(!admin, |d| d.child(div().text_size(px(12.)).text_color(tk.muted).child(t("analysis.adminOnly"))))
    });
    div().flex().flex_col().gap(px(16.)).child(mine).child(library).children(analysis)
}

fn recognition_dialog(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, name: &Entity<TextInput>) -> Option<gpui::Stateful<gpui::Div>> {
    let r = &c.recognition;
    let d = r.dialog.as_ref()?;
    let (title, body, go, kind) = match d {
        RecognitionDialog::DeleteVoiceprint(_) => (t("voiceprint.delete"), Some(t("voiceprint.confirmDelete")), t("common.delete"), Kind::Stop),
        RecognitionDialog::DeleteSample(_) => (t("library.deleteSample"), Some(t("library.deleteSampleConfirm")), t("common.delete"), Kind::Stop),
        RecognitionDialog::DeleteContact(id) => (t("library.delete"), Some(tf("library.deleteConfirm", &[("name", &r.contact(id).map(|c| c.name.clone()).unwrap_or_default())])), t("common.delete"), Kind::Stop),
        RecognitionDialog::RenameContact(_) => (t("library.rename"), None, t("common.save"), Kind::Primary),
    };
    let (ctl2, n) = (ctl.clone(), name.clone());
    let content = div()
        .flex()
        .flex_col()
        .gap(px(16.))
        .child(match body {
            Some(b) => div().text_size(px(14.)).line_height(relative(1.6)).child(b),
            None => div().child(field(tk, name.clone(), 38.)),
        })
        .child(
            div()
                .flex()
                .justify_end()
                .gap(px(8.))
                .child(button("rd-cancel", t("common.cancel"), Kind::Outline, 36., tk, act(ctl, |c| c.recognition_dialog(None))))
                .child(button("rd-confirm", if r.busy { t("common.loading") } else { go }, kind, 36., tk, move |_, cx| {
                    let text = n.read(cx).text();
                    ctl2.update(cx, |c, cx| {
                        c.confirm_recognition(&text);
                        cx.notify();
                    });
                })),
        );
    Some(dialog(tk, title, content, 420., act(ctl, |c| c.recognition_dialog(None))))
}

/// Recording your voiceprint: a page of its own, one step at a time.
pub fn enroll(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, narrow: bool) -> gpui::Div {
    let Some(e) = c.enroll.as_ref() else { return div() };
    let labels = [t("vpflow.stepLanguage"), tf("vpflow.passageN", &[("n", "1")]), tf("vpflow.passageN", &[("n", "2")]), tf("vpflow.passageN", &[("n", "3")]), t("vpflow.stepBuild")];
    let current = match e.step {
        Step::Language => 0,
        Step::Passage(i) => i + 1,
        Step::Build => 4,
        Step::Done => 5,
    };
    let stepper = div()
        .flex()
        .items_center()
        .gap(px(10.))
        .child(div().flex_1().flex().flex_wrap().gap(px(6.)).children(labels.iter().enumerate().map(|(i, l)| {
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(px(12.))
                .text_color(if i <= current { tk.ink } else { tk.muted })
                .when(i == current, |d| d.font_weight(FontWeight::MEDIUM))
                .child(div().size(px(18.)).rounded_full().flex().items_center().justify_center().text_size(px(10.)).when(i < current, |d| d.bg(tk.ink).text_color(tk.surface).child("✓")).when(i >= current, |d| d.border_1().border_color(if i == current { tk.ink } else { tk.line }).child((i + 1).to_string())))
                .child(l.clone())
                .when(i < labels.len() - 1, |d| d.child(div().w(px(14.)).h(px(1.)).bg(tk.line)))
        })))
        .child(button("enroll-exit", t("vpflow.exit"), Kind::Link, 0., tk, act(ctl, |c| c.leave_enroll())).when(e.mic == Mic::Recording, |b| b.opacity(0.5)));

    let body = match e.step {
        Step::Language => language_step(ctl, c, tk),
        Step::Passage(i) => passage_step(ctl, c, tk, i),
        Step::Build => build_step(ctl, c, tk),
        Step::Done => done_step(ctl, c, tk),
    };
    let pad = if narrow { 20. } else { 40. };
    let base = div().relative().size_full().child(div().id("enroll-page").size_full().overflow_y_scroll().px(px(pad)).pt(px(24.)).pb(px(48.)).flex().flex_col().gap(px(36.)).child(stepper).child(div().w_full().max_w(px(640.)).mx_auto().child(body)));
    if e.before_open {
        base.child(dialog(
            tk,
            t("vpflow.beforeTitle"),
            div()
                .flex()
                .flex_col()
                .gap(px(12.))
                .children(["1", "2", "3", "4"].iter().map(|k| div().flex().gap(px(8.)).text_size(px(14.)).line_height(relative(1.5)).child(div().text_color(tk.good).child("✓")).child(t(&format!("vpflow.before_{k}")))))
                .child(div().flex().justify_end().child(button("before-ok", t("vpflow.gotIt"), Kind::Primary, 34., tk, act(ctl, |c| c.enroll_before(false))))),
            460.,
            act(ctl, |c| c.enroll_before(false)),
        ))
    } else {
        base
    }
}

fn centered(tk: &Tokens, title: String, body: String) -> gpui::Div {
    div().flex().flex_col().items_center().gap(px(8.)).child(div().text_size(px(24.)).font_weight(super::STRONG).child(title)).child(div().text_size(px(14.)).text_color(tk.muted).line_height(relative(1.6)).child(body))
}

fn language_step(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let e = c.enroll.as_ref().unwrap();
    let ready = e.language.is_some() && e.all_passages.is_some();
    let options = div().flex().flex_wrap().gap(px(12.)).children(["zh-TW", "en"].into_iter().map(|l| {
        let on = e.language.as_deref() == Some(l);
        div()
            .id(SharedString::from(format!("lang-{l}")))
            .flex_1()
            .min_w(px(220.))
            .p(px(16.))
            .rounded(px(8.))
            .border_1()
            .border_color(if on { tk.ink } else { tk.line })
            .when(on, |d| d.bg(tk.soft))
            .cursor_pointer()
            .hover(|s| s.bg(tk.soft))
            .on_click({
                let ctl = ctl.clone();
                move |_, _, cx| ctl.update(cx, |c, cx| {
                    c.enroll_language(l);
                    cx.notify();
                })
            })
            .flex()
            .items_center()
            .gap(px(12.))
            .child(div().size(px(18.)).rounded_full().border_1().border_color(if on { tk.ink } else { tk.muted }).flex().items_center().justify_center().when(on, |d| d.child(div().size(px(8.)).rounded_full().bg(tk.ink))))
            .child(div().flex().flex_col().gap(px(2.)).child(div().font_weight(FontWeight::MEDIUM).child(language_name(l))).child(div().text_size(px(12.)).text_color(tk.muted).child(t(if l == "en" { "vpflow.languageHint_en" } else { "vpflow.languageHint_zh" }))))
    }));
    div()
        .flex()
        .flex_col()
        .gap(px(24.))
        .child(centered(tk, t("vpflow.languageTitle"), t("vpflow.languageBody")))
        .child(options)
        .child(
            div()
                .flex()
                .flex_wrap()
                .gap(px(4.))
                .text_size(px(13.))
                .text_color(tk.muted)
                .line_height(relative(1.6))
                .child(t("vpflow.consentLine"))
                .child(button("before-link", t("vpflow.beforeLink"), Kind::Link, 0., tk, act(ctl, |c| c.enroll_before(true))).text_size(px(13.))),
        )
        .child(
            div()
                .flex()
                .justify_between()
                .child(button("lang-back", t("common.back"), Kind::Outline, 36., tk, act(ctl, |c| c.leave_enroll())))
                .child(button("lang-agree", format!("{} →", t("vpflow.agree")), Kind::Primary, 36., tk, act(ctl, |c| c.enroll_agree())).when(!ready, |b| b.opacity(0.5))),
        )
}

fn passage_step(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, i: usize) -> gpui::Div {
    let e = c.enroll.as_ref().unwrap();
    let now = std::time::Instant::now();
    let tokens = e.tokens();
    let pointer = e.pointer;
    let lit = tk.ink;
    let dim = gpui::Rgba { a: 0.3, ..tk.ink };
    let text = div().flex().flex_wrap().text_size(px(24.)).line_height(relative(1.7)).children(tokens.iter().enumerate().map(|(j, tok)| div().text_color(if j < pointer { lit } else { dim }).child(tok.text.clone())));
    let recording = e.mic == Mic::Recording;
    let levels = div().h(px(40.)).flex().items_center().justify_center().gap(px(5.)).children(e.levels.iter().map(|lv| {
        let h = (lv * 220.).clamp(3., 36.);
        div().w(px(3.)).h(px(h)).rounded_full().bg(if recording { tk.warn } else { tk.line })
    }));
    let progress = div().w(px(240.)).h(px(4.)).rounded_full().bg(tk.line).child(div().h_full().rounded_full().bg(tk.warn).w(relative(e.progress())));
    let mic = div()
        .id("enroll-mic")
        .size(px(72.))
        .rounded_full()
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .bg(if recording { tk.bad } else { tk.ink })
        .text_color(tk.surface)
        .text_size(px(22.))
        .on_click({
            let ctl = ctl.clone();
            move |_, _, cx| ctl.update(cx, |c, cx| {
                c.enroll_mic();
                cx.notify();
            })
        })
        .child(if recording { "❚❚" } else { "●" });
    let status = match e.mic {
        Mic::Idle if e.takes[i].is_some() => t("vpflow.recorded"),
        Mic::Idle => t("vpflow.tapToStart"),
        Mic::Paused => t("vpflow.paused"),
        Mic::Recording => tf("vpflow.listening", &[("seconds", &format!("{:.0}", e.current.voiced()))]),
    };
    let quiet = e.quiet(now);
    let mut right = div().flex().gap(px(8.));
    if e.mic == Mic::Paused {
        right = right.child(button("enroll-restart", format!("↺ {}", t("vpflow.restart")), Kind::Outline, 36., tk, act(ctl, |c| c.enroll_restart())));
    }
    if e.mic == Mic::Idle && e.takes[i].is_some() {
        right = right.child(button("enroll-next", format!("{} →", t("common.continue")), Kind::Primary, 36., tk, act(ctl, |c| c.enroll_next())));
    } else if e.mic != Mic::Idle {
        right = right.child(button("enroll-done", t("vpflow.doneReading"), Kind::Outline, 36., tk, act(ctl, |c| c.enroll_finish())));
    }
    div()
        .flex()
        .flex_col()
        .gap(px(28.))
        .when(quiet, |d| {
            d.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .px(px(16.))
                    .py(px(12.))
                    .rounded(px(8.))
                    .border_1()
                    .border_color(tk.warn)
                    .text_size(px(13.))
                    .child(div().flex_1().child(t("vpflow.quietHint")))
                    .child(button("quiet-done", t("vpflow.doneReading"), Kind::Outline, 30., tk, act(ctl, |c| c.enroll_finish()))),
            )
        })
        .child(div().flex().justify_center().text_size(px(13.)).text_color(tk.muted).child(tf("vpflow.passageHint", &[("n", &(i + 1).to_string())])))
        .child(text)
        .child(levels)
        .child(div().flex().flex_col().items_center().gap(px(12.)).child(mic).child(progress).child(div().text_size(px(12.)).text_color(tk.muted).child(status)).child(div().text_size(px(11.)).text_color(tk.muted).child(t(if e.simulated { "enroll.timedMode" } else { "enroll.followMode" }))))
        .children(e.error.clone().map(|m| div().px(px(14.)).py(px(10.)).rounded(px(6.)).border_1().border_color(tk.bad).text_color(tk.bad).text_size(px(13.)).child(m)))
        .child(div().flex().justify_between().child(button("enroll-back", t("common.back"), Kind::Outline, 36., tk, act(ctl, |c| c.enroll_back())).when(recording, |b| b.opacity(0.5))).child(right))
}

fn build_step(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let e = c.enroll.as_ref().unwrap();
    div()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(24.))
        .child(centered(tk, t("vpflow.buildTitle"), t("vpflow.buildBody")))
        .child(div().flex().gap(px(8.)).children(e.takes.iter().enumerate().map(|(i, tk_)| {
            let label = tf("vpflow.passageN", &[("n", &(i + 1).to_string())]);
            match tk_ {
                Some(take) => badge(tk, format!("✓ {label} · {:.0}s", take.seconds()), Tone::Good),
                None => badge(tk, label, Tone::Neutral),
            }
        })))
        .children(e.error.clone().map(|m| div().px(px(14.)).py(px(10.)).rounded(px(6.)).border_1().border_color(tk.bad).text_color(tk.bad).text_size(px(13.)).child(m)))
        .child(
            div()
                .flex()
                .gap(px(8.))
                .child(button("build-back", t("common.back"), Kind::Outline, 40., tk, act(ctl, |c| c.enroll_back())))
                .child(button("build-go", if e.building { t("common.loading") } else { t("vpflow.build") }, Kind::Primary, 40., tk, act(ctl, |c| c.build_voiceprint())).when(!e.ready_to_build() || e.building, |b| b.opacity(0.5))),
        )
}

fn done_step(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let e = c.enroll.as_ref().unwrap();
    div()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(18.))
        .child(div().size(px(72.)).rounded_full().bg(tk.good).flex().items_center().justify_center().text_color(gpui::white()).text_size(px(32.)).child("✓"))
        .child(centered(tk, t("vpflow.doneTitle"), tf("vpflow.doneBody", &[("language", &e.language.as_deref().map(language_name).unwrap_or_default())])))
        .child(div().text_size(px(12.)).text_color(tk.muted).child(t("vpflow.released")))
        .child(button("enroll-finish", t("vpflow.finish"), Kind::Primary, 40., tk, act(ctl, |c| c.leave_enroll())))
}
