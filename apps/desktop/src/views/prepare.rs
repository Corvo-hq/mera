//! Setting a meeting up before it starts: its goal, the AI agent, project, languages, what records,
//! who is in it and their roles, background files. "Start" makes it and records at once.
use super::settings::{agent_name, section};
use super::text_input::TextInput;
use super::theme::Tokens;
use super::{Kind, Tone, act, badge, button, chip, field};
use crate::controller::Controller;
use crate::i18n::{t, tf};
use crate::prep::{MAX_ROLES, Who};
use gpui::{App, Context, Entity, ExternalPaths, FontWeight, PathPromptOptions, SharedString, Window, div, prelude::*, px, relative};

pub struct Inputs {
    pub objective: Entity<TextInput>,
    pub title: Entity<TextInput>,
    pub roles: Vec<Entity<TextInput>>,
    pub names: Vec<Entity<TextInput>>,
}

impl Inputs {
    pub fn new<V: 'static>(cx: &mut Context<V>) -> Self {
        let mut make = |p: String| cx.new(|cx| TextInput::new(cx, p, ""));
        Self {
            objective: make(t("newMeeting.objectivePlaceholder")),
            title: make(t("newMeeting.meetingTitle")),
            roles: (0..MAX_ROLES).map(|_| make(t("newMeeting.rolePlaceholder"))).collect(),
            names: (0..MAX_ROLES).map(|_| make(t("newMeeting.roleNamePlaceholder"))).collect(),
        }
    }

    pub fn by_name(&self, name: &str) -> Option<&Entity<TextInput>> {
        match name {
            "prep_objective" => Some(&self.objective),
            "prep_title" => Some(&self.title),
            n => {
                if let Some(i) = n.strip_prefix("role_name_") {
                    return i.parse::<usize>().ok().and_then(|i| self.names.get(i));
                }
                n.strip_prefix("role_").and_then(|i| i.parse::<usize>().ok()).and_then(|i| self.roles.get(i))
            }
        }
    }
}

fn texts(list: &[Entity<TextInput>], cx: &App) -> Vec<String> {
    list.iter().map(|i| i.read(cx).text()).collect()
}

fn label(tk: &Tokens, s: String) -> gpui::Div {
    div().text_size(px(12.)).text_color(tk.muted).child(s)
}

fn hint(tk: &Tokens, s: String) -> gpui::Div {
    div().text_size(px(12.)).text_color(tk.muted).line_height(relative(1.5)).child(s)
}

/// A card to pick (agent, capture source): a title and a line under it.
fn pick(id: impl Into<SharedString>, title: String, sub: String, on: bool, tk: &Tokens, f: impl Fn(&mut Window, &mut App) + 'static) -> gpui::Stateful<gpui::Div> {
    div()
        .id(gpui::ElementId::Name(id.into()))
        .flex_1()
        .min_w(px(180.))
        .p(px(12.))
        .rounded(px(8.))
        .border_1()
        .border_color(if on { tk.ink } else { tk.line })
        .when(on, |d| d.bg(tk.soft))
        .cursor_pointer()
        .hover(|s| s.bg(tk.soft))
        .on_click(move |_, w, cx| f(w, cx))
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(title))
        .child(div().text_size(px(12.)).text_color(tk.muted).line_height(relative(1.4)).child(sub))
}

fn langs() -> [(&'static str, &'static str); 2] {
    [("zh-TW", "繁體中文"), ("en", "English")]
}

pub fn page(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs, narrow: bool) -> gpui::Div {
    let Some(p) = &c.prep else { return div() };
    let viewer = c.role.as_deref() == Some("viewer");

    let goal = section(tk, t("newMeeting.objective"), Some(t("newMeeting.objectiveHint")))
        .child(field(tk, inputs.objective.clone(), 40.))
        .child(div().flex().flex_col().gap(px(6.)).child(label(tk, t("newMeeting.meetingTitle"))).child(field(tk, inputs.title.clone(), 36.)).child(hint(tk, t("newMeeting.meetingTitleHint"))));

    let chosen = p.agent().map(|a| a.id.clone());
    let agents = section(tk, t("newMeeting.agent"), None).child(match &p.agents {
        None => div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading")),
        Some(list) => div()
            .flex()
            .flex_col()
            .gap(px(10.))
            .child(div().flex().flex_wrap().gap(px(8.)).children(list.iter().map(|a| {
                let id = a.id.clone();
                let desc = if a.builtin { crate::i18n::t_or(&format!("agents.builtin.{}.description", a.key), &a.description) } else { a.description.clone() };
                pick(format!("agent-{}", a.id), agent_name(a), desc, chosen.as_deref() == Some(a.id.as_str()), tk, act(ctl, move |c| c.prep_agent(&id)))
            })))
            .when_some(p.agent(), |d, a| d.child(div().flex().flex_wrap().gap(px(4.)).children(a.card_types.iter().map(|k| badge(tk, t(&format!("cards.{k}")), Tone::Neutral))))),
    });

    let lang_chips = |id: &str, current: Option<&str>, none: (Option<&'static str>, String), f: fn(&mut Controller, Option<&str>)| {
        let mut values: Vec<(Option<&'static str>, String)> = vec![none];
        values.extend(langs().into_iter().map(|(v, s)| (Some(v), s.to_owned())));
        div().flex().flex_wrap().gap(px(6.)).children(values.into_iter().map(|(v, text)| chip(SharedString::from(format!("{id}-{}", v.unwrap_or("none"))), text, current == v, tk, act(ctl, move |c| f(c, v)))))
    };
    let mut projects = vec![(None, t("newMeeting.noProject"))];
    projects.extend(p.projects.iter().map(|x| (Some(x.id.clone()), x.name.clone())));
    let setup = section(tk, t("setUpSection"), None)
        .child(div().flex().flex_col().gap(px(8.)).child(label(tk, t("newMeeting.project"))).child(div().flex().flex_wrap().gap(px(6.)).children(projects.into_iter().map(|(id, name)| {
            let on = id == p.project_id;
            let key = id.clone().unwrap_or_else(|| "none".into());
            chip(SharedString::from(format!("prep-project-{key}")), name, on, tk, act(ctl, move |c| c.prep_project(id.as_deref())))
        }))))
        .child(div().flex().flex_col().gap(px(8.)).child(label(tk, t("newMeeting.language"))).child(lang_chips("prep-lang", Some(p.language.as_str()), (Some("auto"), t("newMeeting.langAuto")), |c, v| c.prep_language(v.unwrap_or("auto")))))
        .child(div().flex().flex_col().gap(px(8.)).child(label(tk, t("newMeeting.translateTo"))).child(lang_chips("prep-translate", p.translate_to.as_deref(), (None, t("newMeeting.translateOff")), |c, v| c.prep_translate(v))).child(hint(tk, t("newMeeting.translateHint"))))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(label(tk, t("newMeeting.capture")))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap(px(8.))
                        .child(pick("prep-cap-both", t("capture.source_systemMic"), t("capture.sourceHint_systemMic"), !p.mic_only, tk, act(ctl, |c| c.prep_mic_only(false))))
                        .child(pick("prep-cap-mic", t("capture.source_mic"), t("capture.sourceHint_mic"), p.mic_only, tk, act(ctl, |c| c.prep_mic_only(true)))),
                ),
        );

    // who is in it, and their roles
    let mut who_options: Vec<(Who, String)> = vec![(Who::Unknown, t("newMeeting.roleWhoUnknown"))];
    if let Some(me) = c.settings.account.as_ref().map(|a| a.user.id.clone()) {
        who_options.push((Who::User(me), t("common.me")));
    }
    who_options.extend(p.people.iter().map(|x| (Who::User(x.user_id.clone()), x.name.clone())));
    who_options.push((Who::Name, t("newMeeting.roleWhoName")));
    let roles = p.roles.iter().enumerate().map(|(i, who)| {
        let (rt, rn) = (inputs.roles.clone(), inputs.names.clone());
        let remove = {
            let ctl = ctl.clone();
            move |_: &mut Window, cx: &mut App| {
                let (texts, names) = (texts(&rt, cx), texts(&rn, cx));
                ctl.update(cx, |c, cx| {
                    c.prep_remove_role(i, &texts, &names);
                    cx.notify();
                });
            }
        };
        div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .p(px(12.))
            .rounded(px(8.))
            .border_1()
            .border_color(tk.line)
            .child(div().flex().items_center().gap(px(8.)).child(div().flex_1().child(field(tk, inputs.roles[i].clone(), 34.))).child(button(("role-x", i), "✕", Kind::Link, 0., tk, remove).text_color(tk.muted)))
            .child(div().flex().flex_wrap().gap(px(6.)).children(who_options.iter().enumerate().map(|(j, (w, text))| {
                let w2 = w.clone();
                chip(SharedString::from(format!("role-{i}-who-{j}")), text.clone(), w == who, tk, act(ctl, move |c| c.prep_role_who(i, w2.clone())))
            })))
            .when(*who == Who::Name, |d| d.child(field(tk, inputs.names[i].clone(), 34.)))
    });
    let people = section(tk, t("newMeeting.participants"), Some(t("newMeeting.participantsHint")))
        .child(if p.people.is_empty() {
            div().text_size(px(13.)).text_color(tk.muted).child(t("newMeeting.noPeople"))
        } else {
            div().flex().flex_wrap().gap(px(6.)).children(p.people.iter().map(|x| {
                let id = x.user_id.clone();
                let on = p.participants.contains(&x.user_id);
                let text = format!("{}{}", x.name, if x.has_voiceprint { " ✓" } else { "" });
                chip(SharedString::from(format!("person-{}", x.user_id)), text, on, tk, act(ctl, move |c| c.prep_participant(&id)))
            }))
        })
        .child(div().pt(px(8.)).flex().flex_col().gap(px(4.)).child(label(tk, t("newMeeting.roles"))).child(hint(tk, t("newMeeting.rolesHint"))))
        .children(roles)
        .when(p.roles.len() < MAX_ROLES, |d| d.child(div().flex().child(button("role-add", format!("+ {}", t("newMeeting.addRole")), Kind::Outline, 30., tk, act(ctl, |c| c.prep_add_role())))));

    let (soft, ink) = (tk.soft, tk.ink);
    let ctl_pick = ctl.clone();
    let ctl_drop = ctl.clone();
    let files = section(tk, t("newMeeting.files"), Some(t("prepFilesHint")))
        .children(p.files.iter().enumerate().map(|(i, f)| {
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .text_size(px(13.))
                .child(div().flex_1().min_w_0().truncate().child(f.name.clone()))
                .child(div().text_size(px(12.)).text_color(tk.muted).child(tf("newMeeting.chars", &[("n", &f.text.chars().count().to_string())])))
                .child(button(("prep-file-x", i), t("common.remove"), Kind::Link, 0., tk, act(ctl, move |c| c.prep_remove_file(i))).text_color(tk.bad))
        }))
        .child(
            div()
                .id("prep-files")
                .p(px(14.))
                .rounded(px(8.))
                .border_1()
                .border_dashed()
                .border_color(tk.line)
                .drag_over::<ExternalPaths>(move |s, _, _, _| s.bg(soft).border_color(ink))
                .on_drop(move |paths: &ExternalPaths, _, cx| {
                    let paths = paths.paths().to_vec();
                    ctl_drop.update(cx, |c, cx| {
                        c.prep_add_files(paths);
                        cx.notify();
                    });
                })
                .flex()
                .items_center()
                .gap(px(12.))
                .child(button("prep-attach", if p.reading { t("common.loading") } else { t("newMeeting.attach") }, Kind::Outline, 30., tk, move |_, cx| {
                    let ctl = ctl_pick.clone();
                    let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some(t("newMeeting.attach").into()) });
                    cx.spawn(async move |cx| {
                        if let Ok(Ok(Some(paths))) = rx.await {
                            let _ = ctl.update(cx, |c, cx| {
                                c.prep_add_files(paths);
                                cx.notify();
                            });
                        }
                    })
                    .detach();
                }))
                .child(hint(tk, t("dropFiles"))),
        );

    let start = {
        let ctl = ctl.clone();
        let (o, ti, rt, rn) = (inputs.objective.clone(), inputs.title.clone(), inputs.roles.clone(), inputs.names.clone());
        move |_: &mut Window, cx: &mut App| {
            let (objective, title, texts, names) = (o.read(cx).text(), ti.read(cx).text(), texts(&rt, cx), texts(&rn, cx));
            ctl.update(cx, |c, cx| {
                c.start_prepared(&objective, &title, &texts, &names);
                cx.notify();
            });
        }
    };
    let footer = div()
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(div().p(px(12.)).rounded(px(8.)).bg(tk.soft).text_size(px(13.)).line_height(relative(1.5)).child(t("newMeeting.consent")))
        .child(div().flex().justify_end().child(if viewer {
            div().text_size(px(13.)).text_color(tk.muted).child(t("errors.viewerReadOnly")).into_any_element()
        } else {
            button("prep-start", if p.starting { t("connecting") } else { format!("● {}", t("startRecording")) }, Kind::Primary, 42., tk, start).px(px(22.)).into_any_element()
        }));

    let pad = if narrow { 20. } else { 32. };
    div().size_full().child(
        div().id("prepare-page").size_full().overflow_y_scroll().px(px(pad)).pt(px(24.)).pb(px(48.)).child(
            div()
                .max_w(px(760.))
                .flex()
                .flex_col()
                .gap(px(16.))
                .child(div().flex().flex_col().gap(px(4.)).child(div().text_size(px(22.)).font_weight(super::STRONG).child(t("newMeeting.title"))).child(div().text_size(px(13.)).text_color(tk.muted).child(t("newMeeting.subtitle"))))
                .child(goal)
                .child(agents)
                .child(setup)
                .child(people)
                .child(files)
                .child(footer),
        ),
    )
}
