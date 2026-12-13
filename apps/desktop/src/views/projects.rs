//! Projects: the list (cards) and one project (roll-up, reference files, meetings), with their
//! dialogs: new / edit, move meetings here, delete.
use super::report::date_time;
use super::text_input::TextInput;
use super::theme::{Tokens, fmt_duration};
use super::{Kind, Tap, act, button, checkbox, dialog, empty, field, heading};
use crate::controller::{Controller, Route};
use crate::i18n::{t, tf};
use crate::projects::{ProjectDialog, can_delete, can_edit};
use gpui::{Entity, ExternalPaths, FontWeight, PathPromptOptions, SharedString, div, prelude::*, px, relative};

pub struct Inputs {
    pub name: Entity<TextInput>,
    pub objective: Entity<TextInput>,
}

fn page(narrow: bool) -> gpui::Stateful<gpui::Div> {
    let pad = if narrow { 20. } else { 32. };
    div().id("projects-page").size_full().overflow_y_scroll().px(px(pad)).pt(px(24.)).pb(px(48.))
}

/// The name / objective dialog (new or edit).
fn form(ctl: &Entity<Controller>, tk: &Tokens, inputs: &Inputs, title: String, save: String, busy: bool, edit: bool) -> gpui::Stateful<gpui::Div> {
    let (ctl2, n, o) = (ctl.clone(), inputs.name.clone(), inputs.objective.clone());
    dialog(
        tk,
        title,
        div()
            .flex()
            .flex_col()
            .gap(px(10.))
            .child(div().text_size(px(12.)).text_color(tk.muted).child(t("projects.name")))
            .child(field(tk, inputs.name.clone(), 38.))
            .child(div().text_size(px(12.)).text_color(tk.muted).child(t("projects.objective")))
            .child(field(tk, inputs.objective.clone(), 38.))
            .child(div().text_size(px(12.)).text_color(tk.muted).child(t("projects.objectiveHint")))
            .child(
                div()
                    .flex()
                    .justify_end()
                    .gap(px(8.))
                    .pt(px(6.))
                    .child(button("project-cancel", t("common.cancel"), Kind::Outline, 36., tk, act(ctl, |c| c.project_dialog(None))))
                    .child(button("project-save", if busy { t("common.loading") } else { save }, Kind::Primary, 36., tk, move |_, cx| {
                        let (name, objective) = (n.read(cx).text(), o.read(cx).text());
                        ctl2.update(cx, |c, cx| {
                            if edit { c.update_project(&name, &objective) } else { c.create_project(&name, &objective) }
                            cx.notify();
                        });
                    })),
            ),
        460.,
        act(ctl, |c| c.project_dialog(None)),
    )
}

pub fn list(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs, narrow: bool) -> gpui::Div {
    let s = &c.projects;
    let editable = can_edit(c.role.as_deref());
    let head = div()
        .flex()
        .items_start()
        .justify_between()
        .gap(px(16.))
        .pb(px(20.))
        .child(div().flex().flex_col().gap(px(4.)).child(div().text_size(px(22.)).font_weight(super::STRONG).child(t("nav.projects"))).child(div().text_size(px(13.)).text_color(tk.muted).child(t("projects.subtitle"))))
        .when(editable, |d| d.child(button("project-new", t("projects.new"), Kind::Primary, 36., tk, act(ctl, |c| c.project_dialog(Some(ProjectDialog::New))))));
    let body: gpui::AnyElement = match &s.list {
        None => div().text_color(tk.muted).child(t("common.loading")).into_any_element(),
        Some(l) if l.is_empty() => empty(tk, t("projects.empty"), Some(t("projects.emptyHint"))).into_any_element(),
        Some(l) => div()
            .flex()
            .flex_wrap()
            .gap(px(12.))
            .children(l.iter().enumerate().map(|(i, p)| {
                let id = p.id.clone();
                div()
                    .id(("project", i))
                    .w(px(280.))
                    .p(px(16.))
                    .rounded(px(8.))
                    .border_1()
                    .border_color(tk.line)
                    .cursor_pointer()
                    .hover(|s| s.bg(tk.soft))
                    .on_tap(act(ctl, move |c| c.go(Route::Project(id.clone()))))
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(div().font_weight(FontWeight::MEDIUM).child(p.name.clone()))
                    .child(div().h(px(40.)).overflow_hidden().text_size(px(13.)).line_height(relative(1.5)).text_color(tk.muted).child(if p.objective.is_empty() { t("projects.noObjective") } else { p.objective.clone() }))
                    .child(div().flex().gap(px(14.)).text_size(px(12.)).text_color(tk.muted).child(tf("projects.meetingCount", &[("n", &p.meeting_count.to_string())])).child(tf("projects.fileCount", &[("n", &p.file_count.to_string())])))
            }))
            .into_any_element(),
    };
    let base = div().relative().size_full().child(page(narrow).child(div().max_w(px(960.)).child(head).child(body)));
    match s.dialog {
        Some(ProjectDialog::New) => base.child(form(ctl, tk, inputs, t("projects.new"), t("common.create"), s.busy, false)),
        _ => base,
    }
}

pub fn detail(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs, narrow: bool) -> gpui::Div {
    let Some(p) = c.project.as_ref() else { return div() };
    let Some(d) = p.detail.as_ref() else {
        return div().p(px(32.)).text_color(tk.muted).child(t("common.loading"));
    };
    let pr = &d.project;
    let editable = can_edit(c.role.as_deref());
    let section = |tk: &Tokens| div().p(px(18.)).rounded(px(8.)).border_1().border_color(tk.line).flex().flex_col().gap(px(12.));

    let head = div()
        .flex()
        .flex_wrap()
        .items_start()
        .gap(px(10.))
        .child(
            div()
                .flex_1()
                .min_w(px(240.))
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(div().flex().items_center().gap(px(6.)).text_size(px(12.)).text_color(tk.muted).child(button("crumb", t("nav.projects"), Kind::Link, 0., tk, act(ctl, |c| c.go(Route::Projects)))).child("›"))
                .child(div().text_size(px(24.)).font_weight(super::STRONG).child(pr.name.clone()))
                .child(div().text_size(px(14.)).text_color(tk.muted).line_height(relative(1.6)).child(if pr.objective.is_empty() { t("projects.noObjective") } else { pr.objective.clone() })),
        )
        .when(editable, |d| {
            d.child(button("project-edit", t("common.edit"), Kind::Outline, 32., tk, act(ctl, |c| c.project_dialog(Some(ProjectDialog::Edit)))))
                .child(button("project-move", t("projects.moveHere"), Kind::Outline, 32., tk, act(ctl, |c| c.project_dialog(Some(ProjectDialog::Move)))))
                .child(button("project-prepare", t("setUp"), Kind::Outline, 32., tk, {
                    let id = pr.id.clone();
                    act(ctl, move |c| c.go(crate::controller::Route::Prepare(Some(id.clone()))))
                }))
                .child(button("project-record", t("projects.newMeetingHere"), Kind::Primary, 32., tk, act(ctl, |c| c.record_in_project())).when(c.recording.is_some(), |b| b.opacity(0.5)))
        });

    let has_meetings = !d.meetings.is_empty();
    let summary = section(tk)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(heading(tk, t("projects.summary")))
                .when(editable, |d| {
                    let label = if p.summarizing { t("common.loading") } else if pr.summary.is_some() { t("projects.refreshSummary") } else { t("projects.generateSummary") };
                    d.child(button("project-summarize", label, Kind::Outline, 30., tk, act(ctl, move |c| if has_meetings { c.summarize_project() })).when(!has_meetings || p.summarizing, |b| b.opacity(0.5)))
                }),
        )
        .child(match &pr.summary {
            Some(s) => div().text_size(px(14.)).line_height(relative(1.7)).child(s.clone()),
            None => div().text_size(px(13.)).text_color(tk.muted).child(t("projects.noSummary")),
        });

    let ctl_pick = ctl.clone();
    let ctl_drop = ctl.clone();
    let files = section(tk)
        .id("project-files")
        // files dropped on the box are added too
        .on_drop(move |paths: &ExternalPaths, _, cx| {
            let paths = paths.paths().to_vec();
            ctl_drop.update(cx, |c, cx| {
                c.add_files(paths);
                cx.notify();
            });
        })
        .child(
            div()
                .flex()
                .items_start()
                .justify_between()
                .gap(px(12.))
                .child(div().flex().flex_col().gap(px(2.)).child(heading(tk, t("projects.knowledge"))).child(div().text_size(px(12.)).text_color(tk.muted).child(t("projects.knowledgeHint"))))
                .when(editable, |d| {
                    d.child(button("project-add-files", if p.uploading { t("common.loading") } else { t("projects.addFiles") }, Kind::Outline, 30., tk, move |_, cx| {
                        let ctl = ctl_pick.clone();
                        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some(t("projects.addFiles").into()) });
                        cx.spawn(async move |cx| {
                            if let Ok(Ok(Some(paths))) = rx.await {
                                let _ = ctl.update(cx, |c, cx| {
                                    c.add_files(paths);
                                    cx.notify();
                                });
                            }
                        })
                        .detach();
                    }))
                }),
        )
        .child(if d.files.is_empty() {
            div().text_size(px(13.)).text_color(tk.muted).child(t("projects.noFiles"))
        } else {
            div().flex().flex_col().children(d.files.iter().enumerate().map(|(i, f)| {
                let fid = f.id.clone();
                div()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .py(px(8.))
                    .when(i > 0, |d| d.border_t_1().border_color(tk.line))
                    .text_size(px(14.))
                    .child(div().flex_1().min_w_0().truncate().child(f.name.clone()))
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(tf("projects.tokens", &[("n", &f.tokens.to_string())])))
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(date_time(&f.created_at)))
                    .when(editable, |d| d.child(button(("file-delete", i), t("common.delete"), Kind::Link, 0., tk, act(ctl, move |c| c.remove_file(&fid))).text_color(tk.bad)))
            }))
        });

    let meetings = div().flex().flex_col().gap(px(8.)).child(heading(tk, t("nav.meetings"))).child(if d.meetings.is_empty() {
        div().text_size(px(13.)).text_color(tk.muted).child(t("projects.noMeetings"))
    } else {
        div().flex().flex_col().children(d.meetings.iter().enumerate().map(|(i, m)| {
            let id = m.id.clone();
            div()
                .id(("project-meeting", i))
                .flex()
                .items_center()
                .gap(px(12.))
                .px(px(8.))
                .py(px(10.))
                .border_t_1()
                .border_color(tk.line)
                .cursor_pointer()
                .hover(|s| s.bg(tk.soft))
                .on_tap(act(ctl, move |c| c.go(Route::Meeting(id.clone()))))
                .child(div().flex_1().min_w_0().truncate().text_size(px(14.)).child(if m.title.is_empty() { t("meeting.untitled") } else { m.title.clone() }))
                .child(div().text_size(px(12.)).text_color(tk.muted).child(format!("{} · {}", date_time(m.started_at.as_deref().unwrap_or(&m.created_at)), fmt_duration(m.duration_ms))))
        }))
    });

    let body = div()
        .max_w(px(960.))
        .flex()
        .flex_col()
        .gap(px(20.))
        .child(head)
        .child(summary)
        .child(files)
        .child(meetings)
        .when(can_delete(c.role.as_deref()), |d| d.child(div().flex().child(button("project-delete", t("projects.delete"), Kind::Link, 0., tk, act(ctl, |c| c.project_dialog(Some(ProjectDialog::Delete)))).text_color(tk.bad))));
    let base = div().relative().size_full().child(page(narrow).child(body));

    let close = act(ctl, |c| c.project_dialog(None));
    match p.dialog {
        Some(ProjectDialog::Edit) => base.child(form(ctl, tk, inputs, t("common.edit"), t("common.save"), p.busy, true)),
        Some(ProjectDialog::Move) => {
            let n = p.picked.len();
            let list = match &p.movable {
                None => div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading")).into_any_element(),
                Some(l) if l.is_empty() => div().text_size(px(13.)).text_color(tk.muted).child(t("projects.nothingToMove")).into_any_element(),
                Some(l) => div().id("movable").max_h(px(360.)).overflow_y_scroll().flex().flex_col().children(l.iter().enumerate().map(|(i, m)| {
                    let id = m.id.clone();
                    div()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .py(px(6.))
                        .when(i > 0, |d| d.border_t_1().border_color(tk.line))
                        .child(div().flex_1().min_w_0().child(checkbox(SharedString::from(format!("move-{i}")), p.picked.contains(&m.id), if m.title.is_empty() { t("meeting.untitled") } else { m.title.clone() }, tk, false, act(ctl, move |c| c.toggle_move_pick(&id)))))
                        .child(div().flex_none().text_size(px(12.)).text_color(tk.muted).child(format!("{} · {}", m.project_name.clone().unwrap_or_else(|| t("newMeeting.noProject")), date_time(&m.created_at))))
                })).into_any_element(),
            };
            base.child(dialog(
                tk,
                tf("projects.moveTitle", &[("name", &pr.name)]),
                div().flex().flex_col().gap(px(12.)).child(list).child(
                    div()
                        .flex()
                        .justify_end()
                        .gap(px(8.))
                        .child(button("move-cancel", t("common.cancel"), Kind::Outline, 36., tk, act(ctl, |c| c.project_dialog(None))))
                        .child(button("move-go", if p.busy { t("common.loading") } else { tf("projects.moveN", &[("n", &n.to_string())]) }, Kind::Primary, 36., tk, act(ctl, |c| c.move_here())).when(n == 0, |b| b.opacity(0.5))),
                ),
                620.,
                close,
            ))
        }
        Some(ProjectDialog::Delete) => base.child(dialog(
            tk,
            t("projects.delete"),
            div()
                .flex()
                .flex_col()
                .gap(px(16.))
                .child(div().text_size(px(14.)).line_height(relative(1.6)).child(t("projects.confirmDelete")))
                .child(
                    div()
                        .flex()
                        .justify_end()
                        .gap(px(8.))
                        .child(button("pdel-cancel", t("common.cancel"), Kind::Outline, 36., tk, act(ctl, |c| c.project_dialog(None))))
                        .child(button("pdel-confirm", t("common.delete"), Kind::Stop, 36., tk, act(ctl, |c| c.delete_project()))),
                ),
            400.,
            close,
        )),
        _ => base,
    }
}
