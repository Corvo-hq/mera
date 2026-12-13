//! A meeting's report: the header with its actions, the six tabs, and the dialogs (write again,
//! versions, download, share, delete). Reads `ReportPage`; every action goes through `Controller`.
use super::text_input::TextInput;
use super::theme::{Tokens, fmt_duration};
use super::{Kind, Tap, Tone, act, badge, button, checkbox, chip, dialog, empty, field, heading, status_dot, tab_bar};
use crate::controller::{Controller, Route};
use crate::i18n::{t, t_or, tf};
use crate::report::{Dialog, ReportPage, TABS, Tab, error_text, groups, who};
use gpui::{App, Bounds, Entity, FontWeight, IntoElement, PathBuilder, Pixels, ScrollHandle, SharedString, Window, canvas, div, point, prelude::*, px, relative};
use mera_client::dto::{EXPORT_SECTIONS, Report, Review, SHARE_SECTIONS, Summary};

pub struct Inputs {
    pub focus: Entity<TextInput>,
    /// a speaker's name and role (who is this / save to the library)
    pub name: Entity<TextInput>,
    pub role: Entity<TextInput>,
    pub transcript: ScrollHandle,
}

/// A date and time as people read it ("2026/12/14 09:30"), in local time.
pub fn date_time(iso: &str) -> String {
    use chrono::{DateTime, Local, NaiveDateTime};
    let t = match DateTime::parse_from_rfc3339(iso) {
        Ok(t) => t.with_timezone(&Local),
        Err(_) => match NaiveDateTime::parse_from_str(iso, "%Y-%m-%d %H:%M:%S") {
            Ok(n) => n.and_utc().with_timezone(&Local),
            Err(_) => return iso.to_owned(),
        },
    };
    t.format("%Y/%m/%d %H:%M").to_string()
}

/// "[3]": shows where a claim came from.
fn receipt(ctl: &Entity<Controller>, tk: &Tokens, id: impl Into<gpui::ElementId>, ids: &[String]) -> Option<gpui::AnyElement> {
    if ids.is_empty() {
        return None;
    }
    let ids = ids.to_vec();
    let n = ids.len();
    Some(
        div()
            .id(id)
            .flex_none()
            .px(px(5.))
            .rounded(px(4.))
            .bg(tk.soft)
            .text_size(px(11.))
            .text_color(tk.info)
            .cursor_pointer()
            .hover(|s| s.underline())
            .on_tap(act(ctl, move |c| c.show_source(&ids)))
            .child(format!("❝ {n}"))
            .into_any_element(),
    )
}

/// A bullet line with its receipt.
fn point_row(ctl: &Entity<Controller>, tk: &Tokens, id: SharedString, text: &str, ids: &[String], extra: Vec<gpui::AnyElement>) -> gpui::Div {
    div()
        .flex()
        .gap(px(8.))
        .text_size(px(14.))
        .line_height(relative(1.6))
        .child(div().flex_none().text_color(tk.muted).child("•"))
        .child(div().flex_1().min_w_0().flex().flex_wrap().items_center().gap(px(6.)).child(text.to_owned()).children(extra).children(receipt(ctl, tk, id, ids)))
}

pub fn render(ctl: &Entity<Controller>, c: &Controller, p: &ReportPage, tk: &Tokens, inputs: &Inputs, narrow: bool) -> gpui::Div {
    let (Some(m), Some(r)) = (p.meeting.as_ref(), p.report.as_ref()) else {
        return div().p(px(32.)).text_color(tk.muted).child(t("common.loading"));
    };
    let pad = if narrow { 20. } else { 32. };
    let title = {
        let s = p.title();
        if s.is_empty() { t("meeting.untitled") } else { s }
    };
    let can_edit = p.can_edit();
    let live = p.live();
    let generating = p.generating();

    // where you are: Meetings (or the project) › this meeting
    let crumbs = div()
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(px(12.))
        .text_color(tk.muted)
        .child(match (&m.project_id, &m.project_name) {
            (Some(pid), Some(name)) => {
                let pid = pid.clone();
                button("crumb", name.clone(), Kind::Link, 0., tk, act(ctl, move |c| c.go(Route::Project(pid.clone())))).into_any_element()
            }
            _ => button("crumb", t("nav.meetings"), Kind::Link, 0., tk, act(ctl, |c| c.go(Route::Meetings))).into_any_element(),
        })
        .child("›")
        .child(div().truncate().max_w(px(320.)).child(title.clone()));

    let mut meta = vec![format!("{} · {}", date_time(m.started_at.as_deref().unwrap_or(&m.created_at)), fmt_duration(m.duration_ms))];
    if !m.attendees.is_empty() {
        meta.push(m.attendees.iter().take(6).cloned().collect::<Vec<_>>().join(", "));
    }
    let objective = (!m.objective.trim().is_empty() && m.objective.trim() != title.trim()).then(|| m.objective.clone());

    let actions = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(8.))
        .pt(px(12.))
        .border_t_1()
        .border_color(tk.line)
        .when(can_edit && !live, |d| {
            d.child(if r.summary.is_some() {
                button("regenerate", t("report.regenerate"), Kind::Outline, 32., tk, act(ctl, |c| c.dialog(Some(Dialog::Regenerate)))).when(generating, |b| b.opacity(0.5)).into_any_element()
            } else {
                let can = !generating && !p.transcript.segments.is_empty();
                button("generate", if p.busy == Some("generate") { t("common.loading") } else { t("report.generate") }, Kind::Primary, 32., tk, act(ctl, move |c| if can { c.generate("") }))
                    .when(!can, |b| b.opacity(0.5))
                    .into_any_element()
            })
        })
        .when(r.versions.len() > 1, |d| {
            let label = r.version.as_ref().map(|v| tf("report.versionLabel", &[("n", &v.version.to_string()), ("date", &date_time(&v.created_at))])).unwrap_or_default();
            d.child(button("versions", label, Kind::Outline, 32., tk, act(ctl, |c| c.dialog(Some(Dialog::Versions)))))
        })
        .child(button("copy", t("report.copy"), Kind::Outline, 32., tk, act(ctl, |c| c.copy_summary())).when(r.summary.is_none(), |b| b.opacity(0.5)))
        .child(button("download", t("report.download"), Kind::Outline, 32., tk, act(ctl, |c| c.dialog(Some(Dialog::Download)))))
        .when(can_edit, |d| d.child(button("share", t("share.button"), Kind::Outline, 32., tk, act(ctl, |c| c.dialog(Some(Dialog::Share))))))
        .when(can_edit, |d| d.child(div().flex_1()).child(button("delete", t("common.delete"), Kind::Link, 0., tk, act(ctl, |c| c.dialog(Some(Dialog::Delete)))).text_color(tk.bad)));

    let header = div()
        .flex()
        .flex_col()
        .gap(px(10.))
        .child(crumbs)
        .child(div().text_size(px(24.)).font_weight(super::STRONG).child(title.clone()))
        .child(div().flex().flex_wrap().gap(px(12.)).text_size(px(12.)).text_color(tk.muted).children(meta).when_some(m.project_name.clone(), |d, n| d.child(badge(tk, n, Tone::Info))))
        .when_some(objective, |d, o| d.child(div().text_size(px(14.)).line_height(relative(1.6)).child(o)))
        .child(actions);

    let banner = if generating {
        Some(div().flex().items_center().gap(px(10.)).p(px(14.)).rounded(px(8.)).bg(tk.soft).text_size(px(14.)).child(status_dot(tk, Tone::Info, 8.)).child(t("report.generating")))
    } else if r.status == "failed" {
        Some(
            div()
                .flex()
                .flex_col()
                .gap(px(4.))
                .p(px(14.))
                .rounded(px(8.))
                .border_1()
                .border_color(tk.bad)
                .text_size(px(14.))
                .child(div().font_weight(FontWeight::MEDIUM).text_color(tk.bad).child(t("reportError.title")))
                .child(error_text(r.error.as_deref())),
        )
    } else {
        None
    };

    let tabs = tab_bar(
        "report-tabs",
        TABS.iter()
            .map(|&tab| {
                let on: Box<dyn Fn(&mut Window, &mut App)> = Box::new(act(ctl, move |c| c.report_tab(tab)));
                (SharedString::from(t(&format!("report.tabs.{}", tab.key()))), p.tab == tab, on)
            })
            .collect(),
        tk,
    );

    let body: gpui::AnyElement = match p.tab {
        Tab::Summary => match &r.summary {
            Some(s) => summary(ctl, tk, s).into_any_element(),
            None => empty(tk, t("report.noSummary"), Some(if p.transcript.segments.is_empty() { t("report.noTranscriptHint") } else { t("report.noSummaryHint") })).into_any_element(),
        },
        Tab::Review => match &r.review {
            Some(v) => review(ctl, tk, v, m.duration_ms).into_any_element(),
            None => empty(tk, t("report.noReview"), Some(t("report.noSummaryHint"))).into_any_element(),
        },
        Tab::Speakers => div().flex().flex_col().gap(px(28.)).children(super::speakers::panel(ctl, p, tk)).child(stats(tk, r)).into_any_element(),
        Tab::Followups => followups(ctl, tk, r, can_edit).into_any_element(),
        Tab::Transcript => div().into_any_element(),
        Tab::Cards => cards(ctl, tk, p).into_any_element(),
    };

    // the transcript scrolls by itself so a receipt can bring a line into view
    // (each turn is a child of the scrolling box, so it can be scrolled to)
    let content = if p.tab == Tab::Transcript {
        div().id("report-body").flex_1().min_h_0().overflow_y_scroll().track_scroll(&inputs.transcript).px(px(pad)).pt(px(20.)).pb(px(48.)).flex().flex_col().gap(px(16.)).children(transcript(ctl, tk, p))
    } else {
        div().id("report-body").flex_1().min_h_0().overflow_y_scroll().px(px(pad)).pt(px(20.)).pb(px(48.)).child(body)
    };

    let page = div()
        .relative()
        .size_full()
        .flex()
        .flex_col()
        .child(div().px(px(pad)).pt(px(24.)).flex().flex_col().gap(px(16.)).child(header).children(banner).child(tabs))
        .child(content);

    let page = match p.dialog.clone() {
        Some(d) => page.child(report_dialog(ctl, c, p, tk, inputs, d)),
        None => page,
    };
    page.children(super::speakers::dialogs(ctl, p, tk, inputs))
}

fn summary(ctl: &Entity<Controller>, tk: &Tokens, s: &Summary) -> gpui::Div {
    let mut col = div().flex().flex_col().gap(px(24.)).max_w(px(760.)).child(div().text_size(px(15.)).line_height(relative(1.7)).child(s.overview.clone()));
    for (i, sec) in s.sections.iter().enumerate() {
        col = col.child(
            div().flex().flex_col().gap(px(8.)).child(heading(tk, sec.heading.clone())).children(sec.points.iter().enumerate().map(|(j, pt)| point_row(ctl, tk, format!("sec-{i}-{j}").into(), &pt.text, &pt.segment_ids, vec![]))),
        );
    }
    if !s.decisions.is_empty() {
        col = col.child(div().flex().flex_col().gap(px(8.)).child(heading(tk, t("report.decisions"))).children(s.decisions.iter().enumerate().map(|(j, d)| point_row(ctl, tk, format!("dec-{j}").into(), &d.text, &d.segment_ids, vec![]))));
    }
    if !s.action_items.is_empty() {
        col = col.child(div().flex().flex_col().gap(px(8.)).child(heading(tk, t("report.actionItems"))).children(s.action_items.iter().enumerate().map(|(j, a)| {
            let mut extra = vec![];
            if let Some(o) = &a.owner {
                extra.push(badge(tk, o.clone(), Tone::Info).into_any_element());
            }
            if let Some(d) = &a.due {
                extra.push(badge(tk, d.clone(), Tone::Neutral).into_any_element());
            }
            point_row(ctl, tk, format!("act-{j}").into(), &a.text, &a.segment_ids, extra)
        })));
    }
    col
}

fn goal_tone(status: &str) -> Tone {
    match status {
        "achieved" => Tone::Good,
        "partial" => Tone::Warn,
        _ => Tone::Bad,
    }
}
fn moment_tone(kind: &str) -> Tone {
    match kind {
        "win" => Tone::Good,
        "missed" => Tone::Warn,
        "risk" => Tone::Bad,
        _ => Tone::Info,
    }
}

fn review(ctl: &Entity<Controller>, tk: &Tokens, v: &Review, duration_ms: f64) -> gpui::Div {
    let count = |s: &str| v.goals.iter().filter(|g| g.status == s).count().to_string();
    let mut col = div().flex().flex_col().gap(px(28.)).max_w(px(760.)).child(
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(div().text_size(px(17.)).font_weight(FontWeight::MEDIUM).line_height(relative(1.5)).child(v.headline.clone()))
            .child(div().text_size(px(13.)).text_color(tk.muted).child(tf("review.goalCount", &[("total", &v.goals.len().to_string()), ("achieved", &count("achieved")), ("partial", &count("partial")), ("missed", &count("missed"))]))),
    );
    col = col.child(div().flex().flex_col().gap(px(10.)).child(heading(tk, t("review.goals"))).children(v.goals.iter().enumerate().map(|(i, g)| {
        div()
            .flex()
            .gap(px(12.))
            .p(px(12.))
            .rounded(px(8.))
            .border_1()
            .border_color(tk.line)
            .child(status_dot(tk, goal_tone(&g.status), 10.).mt(px(6.)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .child(div().flex().flex_wrap().items_center().gap(px(8.)).child(div().font_weight(FontWeight::MEDIUM).child(g.goal.clone())).child(badge(tk, t_or(&format!("review.status.{}", g.status), &g.status), goal_tone(&g.status))))
                    .child(div().flex().flex_wrap().items_center().gap(px(6.)).text_size(px(13.)).text_color(tk.muted).child(g.evidence.clone()).children(receipt(ctl, tk, ("goal", i), &g.segment_ids))),
            )
    })));
    if !v.key_moments.is_empty() {
        let mut moments = v.key_moments.clone();
        moments.sort_by(|a, b| a.at_ms.total_cmp(&b.at_ms));
        col = col.child(div().flex().flex_col().gap(px(14.)).child(heading(tk, t("review.keyMoments"))).children(moments.into_iter().enumerate().map(|(i, mo)| {
            let at = mo.at_ms;
            div()
                .flex()
                .gap(px(12.))
                .child(status_dot(tk, moment_tone(&mo.kind), 9.).mt(px(6.)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(6.))
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .gap(px(8.))
                                .text_size(px(14.))
                                .child(div().id(("moment-at", i)).text_size(px(12.)).text_color(tk.info).cursor_pointer().hover(|s| s.underline()).on_tap(act(ctl, move |c| c.show_time(at))).child(fmt_duration(at)))
                                .child(div().font_weight(FontWeight::MEDIUM).child(mo.label.clone()))
                                .child(badge(tk, t_or(&format!("review.kind.{}", mo.kind), &mo.kind), moment_tone(&mo.kind))),
                        )
                        .child(div().flex().flex_wrap().items_center().gap(px(6.)).text_size(px(14.)).line_height(relative(1.6)).child(mo.description.clone()).children(receipt(ctl, tk, ("moment", i), &mo.segment_ids)))
                        .when_some(mo.you_could_say.clone(), |d, say| {
                            d.child(div().pl(px(12.)).py(px(6.)).border_l_2().border_color(tk.warn).text_size(px(14.)).child(div().text_size(px(11.)).text_color(tk.muted).child(t("review.youCouldSay"))).child(format!("“{say}”")))
                        }),
                )
        })));
    }
    if !v.for_next_time.is_empty() {
        col = col.child(div().flex().flex_col().gap(px(10.)).child(heading(tk, t("review.forNextTime"))).children(v.for_next_time.iter().map(|n| {
            div().flex().flex_col().gap(px(2.)).text_size(px(14.)).child(n.text.clone()).when_some(n.you_could_say.clone(), |d, s| d.child(div().text_color(tk.muted).italic().child(format!("“{s}”"))))
        })));
    }
    if !v.emotion.you.is_empty() || !v.emotion.room.is_empty() {
        col = col.child(
            div()
                .flex()
                .flex_col()
                .gap(px(10.))
                .child(heading(tk, t("review.emotionTitle")))
                .child(emotion_chart(tk, v, duration_ms))
                .child(div().flex().gap(px(16.)).text_size(px(12.)).child(div().flex().items_center().gap(px(6.)).child(div().w(px(14.)).h(px(2.)).bg(tk.ink)).child(t("review.you"))).child(div().flex().items_center().gap(px(6.)).child(div().w(px(14.)).h(px(2.)).bg(tk.info)).child(t("review.room"))))
                .when(!v.emotion.narrative.is_empty(), |d| d.child(div().text_size(px(14.)).line_height(relative(1.6)).child(v.emotion.narrative.clone())))
                .child(div().text_size(px(12.)).text_color(tk.muted).child(t("review.emotionNote"))),
        );
    }
    col
}

/// Where a point of the emotion line goes: time across, -2..+2 up.
pub fn chart_point(at_ms: f64, score: f64, duration_ms: f64, w: f32, h: f32) -> (f32, f32) {
    let x = if duration_ms > 0.0 { (at_ms / duration_ms).clamp(0.0, 1.0) as f32 * w } else { 0.0 };
    let y = (1.0 - ((score.clamp(-2.0, 2.0) + 2.0) / 4.0) as f32) * h;
    (x, y)
}

fn emotion_chart(tk: &Tokens, v: &Review, duration_ms: f64) -> impl IntoElement {
    let lines = [(v.emotion.you.iter().map(|p| (p.at_ms, p.score)).collect::<Vec<_>>(), tk.ink), (v.emotion.room.iter().map(|p| (p.at_ms, p.score)).collect::<Vec<_>>(), tk.info)];
    let (grid, mid) = (tk.line, tk.bar);
    canvas(
        |_, _, _| (),
        move |b: Bounds<Pixels>, _, window: &mut Window, _| {
            let (w, h) = (f32::from(b.size.width), f32::from(b.size.height));
            let at = |x: f32, y: f32| point(b.origin.x + px(x), b.origin.y + px(y));
            // the neutral line and the edges
            for (y, c) in [(0.0, grid), (h / 2.0, mid), (h, grid)] {
                let mut p = PathBuilder::stroke(px(1.));
                p.move_to(at(0.0, y));
                p.line_to(at(w, y));
                if let Ok(p) = p.build() {
                    window.paint_path(p, c);
                }
            }
            for (pts, color) in &lines {
                if pts.len() < 2 {
                    continue;
                }
                let mut sorted = pts.clone();
                sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut p = PathBuilder::stroke(px(2.));
                for (i, (ms, s)) in sorted.iter().enumerate() {
                    let (x, y) = chart_point(*ms, *s, duration_ms, w, h);
                    if i == 0 { p.move_to(at(x, y)) } else { p.line_to(at(x, y)) }
                }
                if let Ok(p) = p.build() {
                    window.paint_path(p, *color);
                }
            }
        },
    )
    .w_full()
    .h(px(140.))
}

fn stats(tk: &Tokens, r: &Report) -> gpui::Div {
    if r.stats.is_empty() {
        return empty(tk, t("report.noStats"), None);
    }
    let mut rows = r.stats.clone();
    rows.sort_by(|a, b| b.talk_ms.total_cmp(&a.talk_ms));
    let cell = |w: f32| div().flex_none().w(px(w));
    let head = div()
        .flex()
        .gap(px(12.))
        .py(px(8.))
        .text_size(px(12.))
        .text_color(tk.muted)
        .child(div().flex_1().child(t("stats.speaker")))
        .child(cell(80.).child(t("stats.talkTime")))
        .child(div().flex_1().child(t("stats.share")))
        .child(cell(64.).text_right().child(t("stats.turns")))
        .child(cell(64.).text_right().child(t("stats.questions")));
    div().flex().flex_col().max_w(px(760.)).child(head).children(rows.into_iter().map(|s| {
        let pct = (s.share * 100.0).round().clamp(0.0, 100.0) as f32;
        div()
            .flex()
            .items_center()
            .gap(px(12.))
            .py(px(10.))
            .border_t_1()
            .border_color(tk.line)
            .text_size(px(14.))
            .child(div().flex_1().min_w_0().truncate().font_weight(FontWeight::MEDIUM).child(if s.is_self { t("common.you") } else { s.name.clone() }))
            .child(cell(80.).text_size(px(13.)).child(fmt_duration(s.talk_ms)))
            .child(
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(div().flex_1().h(px(6.)).rounded(px(3.)).bg(tk.soft).child(div().h_full().w(relative(pct / 100.0)).rounded(px(3.)).bg(if s.is_self { gpui::rgb(super::theme::ACCENT) } else { tk.info })))
                    .child(div().w(px(36.)).text_right().text_size(px(12.)).child(format!("{pct:.0}%"))),
            )
            .child(cell(64.).text_right().child(s.turns.to_string()))
            .child(cell(64.).text_right().child(s.questions.to_string()))
    }))
}

fn followups(ctl: &Entity<Controller>, tk: &Tokens, r: &Report, can_edit: bool) -> gpui::Div {
    if r.followups.is_empty() {
        return empty(tk, t("report.noFollowups"), None);
    }
    div().flex().flex_col().gap(px(10.)).max_w(px(760.)).children(r.followups.iter().enumerate().map(|(i, f)| {
        let id = f.id.clone();
        let mut label = div().flex().flex_wrap().items_center().gap(px(6.)).child(div().when(f.done, |d| d.line_through().text_color(tk.muted)).child(f.text.clone()));
        if let Some(o) = &f.owner {
            label = label.child(badge(tk, o.clone(), Tone::Info));
        }
        if let Some(d) = &f.due {
            label = label.child(badge(tk, d.clone(), Tone::Neutral));
        }
        div().flex().items_start().gap(px(6.)).child(checkbox(("followup", i), f.done, "", tk, !can_edit, act(ctl, move |c| c.toggle_followup(&id))).mt(px(3.))).child(label.children(receipt(ctl, tk, ("followup-src", i), &f.segment_ids)))
    }))
}

fn transcript(ctl: &Entity<Controller>, tk: &Tokens, p: &ReportPage) -> Vec<gpui::AnyElement> {
    let t_ = &p.transcript;
    if t_.segments.is_empty() {
        return vec![empty(tk, t("report.noTranscript"), None).into_any_element()];
    }
    let can_edit = p.can_edit();
    let hint = can_edit.then(|| div().text_size(px(12.)).text_color(tk.muted).child(t("speakers.clickHint")).into_any_element());
    hint.into_iter().chain(groups(t_).into_iter().enumerate().map(|(gi, g)| {
        let first = &t_.segments[g.segments[0]];
        let w = who(first, t_);
        let name = if w.is_self { t("common.you") } else { w.name.clone() };
        let color = if w.is_self { tk.ink } else { tk.speaker(&w.key) };
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .text_size(px(12.))
                    .child(match (can_edit, first.speaker_label.clone()) {
                        (true, Some(label)) => div()
                            .id(("turn-speaker", gi))
                            .font_weight(super::STRONG)
                            .text_color(color)
                            .cursor_pointer()
                            .hover(|s| s.underline())
                            .on_tap(act(ctl, move |c| c.speaker_dialog(Some(crate::speakers::SpeakerDialog::Rename(label.clone())))))
                            .child(name)
                            .into_any_element(),
                        _ => div().font_weight(super::STRONG).text_color(color).child(name).into_any_element(),
                    })
                    .when_some(w.role, |d, r| d.child(div().text_color(tk.muted).child(r)))
                    .child(div().text_color(tk.muted).child(fmt_duration(first.start_ms))),
            )
            .child(div().flex().flex_col().gap(px(2.)).children(g.segments.iter().map(|&i| {
                let s = &t_.segments[i];
                let marked = p.highlight.contains(&s.id);
                div()
                    .px(px(6.))
                    .py(px(2.))
                    .rounded(px(4.))
                    .when(marked, |d| d.bg(tk.soft).border_l_2().border_color(tk.warn))
                    .child(div().text_size(px(14.)).line_height(relative(1.6)).when(!s.is_final, |d| d.text_color(tk.muted)).child(s.text.clone()))
                    .when_some(s.translation.clone(), |d, tr| d.child(div().text_size(px(13.)).text_color(tk.muted).child(format!("↳ {tr}"))))
            })))
            .max_w(px(760.))
            .into_any_element()
    }))
    .collect()
}

fn cards(ctl: &Entity<Controller>, tk: &Tokens, p: &ReportPage) -> gpui::Div {
    let cards = &p.transcript.cards;
    if cards.is_empty() {
        return empty(tk, t("report.noCards"), None);
    }
    div().flex().flex_wrap().gap(px(12.)).max_w(px(900.)).children(cards.iter().enumerate().map(|(i, card)| {
        let trig = card.trigger_segment_id.clone();
        div()
            .w(px(280.))
            .flex_grow(1.)
            .p(px(14.))
            .rounded(px(8.))
            .border_1()
            .border_color(tk.line)
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(div().text_size(px(11.)).text_color(tk.muted).child(t_or(&format!("cards.{}", card.kind), &card.kind)))
            .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(card.title.clone()))
            .child(div().text_size(px(14.)).line_height(relative(1.6)).child(card.body.clone()))
            .when_some(trig, |d, id| d.child(div().flex().child(button(("card-src", i), t("live.jumpToLine"), Kind::Link, 0., tk, act(ctl, move |c| c.show_source(std::slice::from_ref(&id)))))))
    }))
}

fn report_dialog(ctl: &Entity<Controller>, c: &Controller, p: &ReportPage, tk: &Tokens, inputs: &Inputs, d: Dialog) -> gpui::Stateful<gpui::Div> {
    let close = act(ctl, |c| c.dialog(None));
    match d {
        Dialog::Regenerate => {
            let (ctl2, input) = (ctl.clone(), inputs.focus.clone());
            let busy = p.busy == Some("generate");
            dialog(
                tk,
                t("report.differentRead"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(13.)).text_color(tk.muted).line_height(relative(1.6)).child(t("report.differentReadHint")))
                    .child(field(tk, inputs.focus.clone(), 40.))
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap(px(8.))
                            .child(button("regen-same", t("report.regenerateSame"), Kind::Outline, 36., tk, act(ctl, |c| c.generate(""))))
                            .child(button("regen-focus", if busy { t("common.loading") } else { t("report.regenerateFocus") }, Kind::Primary, 36., tk, move |_, cx| {
                                let f = input.read(cx).text();
                                if !f.trim().is_empty() {
                                    input.update(cx, |i, cx| i.clear(cx));
                                    ctl2.update(cx, |c, cx| (c.generate(&f), cx.notify()).1);
                                }
                            })),
                    ),
                480.,
                close,
            )
        }
        Dialog::Versions => {
            let r = p.report.as_ref();
            let current = r.and_then(|r| r.version.as_ref()).map(|v| v.id.clone());
            let can = p.can_edit();
            dialog(
                tk,
                t("report.regenerate"),
                div().flex().flex_col().gap(px(6.)).children(r.map(|r| r.versions.clone()).unwrap_or_default().into_iter().enumerate().map(|(i, v)| {
                    let id = v.id.clone();
                    let label = format!("{}{}", tf("report.versionLabel", &[("n", &v.version.to_string()), ("date", &date_time(&v.created_at))]), v.focus.as_ref().map(|f| format!(" · {}", f.chars().take(40).collect::<String>())).unwrap_or_default());
                    chip(("version", i), label, current.as_deref() == Some(&v.id), tk, act(ctl, move |c| if can { c.restore_version(&id) })).h(px(36.))
                })),
                480.,
                close,
            )
        }
        Dialog::Download => {
            let sel = p.export_sections.clone();
            let none = sel.is_empty();
            dialog(
                tk,
                t("report.download"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(t("report.include")))
                    .children(EXPORT_SECTIONS.iter().map(|&s| checkbox(SharedString::from(format!("export-{s}")), sel.contains(&s), t(&format!("report.tabs.{s}")), tk, false, act(ctl, move |c| c.toggle_export_section(s)))))
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .child(button("export-docx", "Word (.docx)", Kind::Primary, 36., tk, act(ctl, |c| c.export("docx"))).flex_1().when(none, |b| b.opacity(0.5)))
                            .child(button("export-md", "Markdown (.md)", Kind::Outline, 36., tk, act(ctl, |c| c.export("md"))).flex_1().when(none, |b| b.opacity(0.5))),
                    ),
                380.,
                close,
            )
        }
        Dialog::Share => {
            let has_cards = !p.transcript.cards.is_empty();
            let sel = p.share_sections.clone();
            let links = p.shares.clone();
            dialog(
                tk,
                t("share.title"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(14.))
                    .child(div().text_size(px(13.)).text_color(tk.muted).child(t("share.hint")))
                    .child(div().flex().flex_wrap().gap(px(14.)).children(SHARE_SECTIONS.iter().map(|&s| {
                        let disabled = s == "cards" && !has_cards;
                        checkbox(SharedString::from(format!("share-sec-{s}")), sel.contains(&s) && !disabled, t(&format!("share.sections.{s}")), tk, disabled, act(ctl, move |c| c.toggle_share_section(s)))
                    })))
                    .child(div().flex().flex_wrap().items_center().gap(px(8.)).text_size(px(13.)).child(t("share.expires")).children([Some(7u32), Some(30), Some(90), None].into_iter().enumerate().map(|(i, d)| {
                        let label = match d {
                            Some(n) => tf("share.days", &[("n", &n.to_string())]),
                            None => t("share.never"),
                        };
                        chip(("share-days", i), label, p.share_days == d, tk, act(ctl, move |c| c.share_days(d)))
                    })))
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(t("share.snapshotNote")))
                    .child(button("share-create", if p.busy == Some("share") { t("common.loading") } else { t("share.create") }, Kind::Primary, 36., tk, act(ctl, |c| c.create_share())).when(sel.is_empty(), |b| b.opacity(0.5)))
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(t("share.existing")))
                    .child(match links {
                        None => div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading")),
                        Some(l) if l.is_empty() => div().text_size(px(13.)).text_color(tk.muted).child(t("share.none")),
                        Some(l) => div().flex().flex_col().gap(px(8.)).children(l.into_iter().enumerate().map(|(i, l)| {
                            let (a, b) = (l.id.clone(), l.id.clone());
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .gap(px(8.))
                                .text_size(px(12.))
                                .child(div().flex_1().min_w(px(160.)).truncate().px(px(8.)).py(px(4.)).rounded(px(4.)).bg(tk.soft).child(crate::controller::share_url(&c.server, &l)))
                                .child(div().text_color(tk.muted).child(l.sections.iter().map(|s| t(&format!("share.sections.{s}"))).collect::<Vec<_>>().join(", ")))
                                .child(div().text_color(tk.muted).child(match &l.expires_at {
                                    Some(e) => tf("share.expiresOn", &[("date", &date_time(e))]),
                                    None => t("share.never"),
                                }))
                                .child(if l.revoked_at.is_some() {
                                    badge(tk, t("share.revoked"), Tone::Bad).into_any_element()
                                } else {
                                    div()
                                        .flex()
                                        .gap(px(10.))
                                        .child(button(("share-copy", i), t("report.copy"), Kind::Link, 0., tk, act(ctl, move |c| c.copy_share(&a))))
                                        .child(button(("share-revoke", i), t("share.revoke"), Kind::Link, 0., tk, act(ctl, move |c| c.revoke_share(&b))).text_color(tk.bad))
                                        .into_any_element()
                                })
                        })),
                    })
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(t("share.warning"))),
                620.,
                close,
            )
        }
        Dialog::Delete => dialog(
            tk,
            t("common.delete"),
            div()
                .flex()
                .flex_col()
                .gap(px(16.))
                .child(div().text_size(px(14.)).line_height(relative(1.6)).child(t("report.confirmDelete")))
                .child(
                    div()
                        .flex()
                        .justify_end()
                        .gap(px(8.))
                        .child(button("delete-cancel", t("common.cancel"), Kind::Outline, 36., tk, act(ctl, |c| c.dialog(None))))
                        .child(button("delete-confirm", t("common.delete"), Kind::Stop, 36., tk, act(ctl, |c| c.delete_meeting()))),
                ),
            400.,
            close,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emotion_points_fill_the_chart_by_time_and_score() {
        assert_eq!(chart_point(0.0, 2.0, 60_000.0, 400.0, 100.0), (0.0, 0.0));
        assert_eq!(chart_point(60_000.0, -2.0, 60_000.0, 400.0, 100.0), (400.0, 100.0));
        assert_eq!(chart_point(30_000.0, 0.0, 60_000.0, 400.0, 100.0), (200.0, 50.0));
        // out-of-range values stay on the chart; no duration puts points at the start
        assert_eq!(chart_point(90_000.0, 5.0, 60_000.0, 400.0, 100.0), (400.0, 0.0));
        assert_eq!(chart_point(10.0, 0.0, 0.0, 400.0, 100.0).0, 0.0);
    }

    #[test]
    fn dates_read_in_local_time() {
        let utc = "2026-12-13T12:00:00.000Z";
        let local = chrono::DateTime::parse_from_rfc3339(utc).unwrap().with_timezone(&chrono::Local);
        assert_eq!(date_time(utc), local.format("%Y/%m/%d %H:%M").to_string());
        assert_eq!(date_time("2026-12-13 12:00:00"), date_time(utc));
        assert_eq!(date_time("garbage"), "garbage");
    }
}
