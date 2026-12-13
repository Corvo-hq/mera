//! Settings: the tab list and every tab (Recognition's voiceprint parts are in `recognition.rs`).
use super::report::date_time;
use super::text_input::TextInput;
use super::theme::Tokens;
use super::{Kind, Tone, act, badge, button, checkbox, chip, dialog, field, heading, tab_bar};
use crate::controller::{Controller, Route};
use crate::i18n::{t, tf};
use crate::settings::{CARD_TYPES, FIELD_NAMES, MAX_FIELDS, PROVIDER_KINDS, ROLES, SettingsDialog, TABS, assignable_roles, can_remove, device_name, is_admin, provider_options, timezones};
use gpui::{App, Context, Entity, FontWeight, ImageFormat, PathPromptOptions, SharedString, Window, div, img, prelude::*, px, relative};
use std::sync::Arc;

/// The text fields of every tab, made once.
pub struct Inputs {
    pub profile_name: Entity<TextInput>,
    pub profile_username: Entity<TextInput>,
    pub profile_job: Entity<TextInput>,
    pub ws_name: Entity<TextInput>,
    pub invite_email: Entity<TextInput>,
    pub term: Entity<TextInput>,
    pub agent_name: Entity<TextInput>,
    pub agent_desc: Entity<TextInput>,
    pub domains: Entity<TextInput>,
    pub token_name: Entity<TextInput>,
    pub delete_email: Entity<TextInput>,
    pub contact: Entity<TextInput>,
    pub fields: Vec<Entity<TextInput>>,
    pub friend: Entity<TextInput>,
    pub onboard_name: Entity<TextInput>,
    pub onboard_job: Entity<TextInput>,
}

impl Inputs {
    pub fn new<V: 'static>(cx: &mut Context<V>) -> Self {
        let mut make = |placeholder: String| cx.new(|cx| TextInput::new(cx, placeholder, ""));
        Self {
            profile_name: make(t("settings.name")),
            profile_username: make(t("settings.username")),
            profile_job: make(t("onboarding.jobTitlePlaceholder")),
            ws_name: make(t("team.workspace")),
            invite_email: make("name@company.com".into()),
            term: make(t("vocabulary.placeholder")),
            agent_name: make(t("agents.name")),
            agent_desc: make(t("agents.descriptionLabel")),
            domains: make("example.com".into()),
            token_name: make(t("integrations.tokenName")),
            delete_email: make(String::new()),
            contact: make(t("speakers.name")),
            fields: (0..MAX_FIELDS).map(|_| make(String::new())).collect(),
            friend: make(t("friends.usernamePlaceholder")),
            onboard_name: make(t("onboarding.fullName")),
            onboard_job: make(t("onboarding.jobTitlePlaceholder")),
        }
    }

    pub fn by_name(&self, name: &str) -> Option<&Entity<TextInput>> {
        Some(match name {
            "profile_name" => &self.profile_name,
            "profile_username" => &self.profile_username,
            "profile_job" => &self.profile_job,
            "ws_name" => &self.ws_name,
            "invite_email" => &self.invite_email,
            "term" => &self.term,
            "agent_name" => &self.agent_name,
            "agent_desc" => &self.agent_desc,
            "domains" => &self.domains,
            "token_name" => &self.token_name,
            "delete_email" => &self.delete_email,
            "friend" => &self.friend,
            "onboard_name" => &self.onboard_name,
            "onboard_job" => &self.onboard_job,
            n => return FIELD_NAMES.iter().position(|f| *f == n).map(|i| &self.fields[i]),
        })
    }
}

/// Read some fields and act on their text.
fn with_text(ctl: &Entity<Controller>, inputs: Vec<Entity<TextInput>>, f: impl Fn(&mut Controller, Vec<String>) + 'static) -> impl Fn(&mut Window, &mut App) + 'static {
    let ctl = ctl.clone();
    move |_, cx| {
        let texts: Vec<String> = inputs.iter().map(|i| i.read(cx).text()).collect();
        ctl.update(cx, |c, cx| {
            f(c, texts);
            cx.notify();
        });
    }
}

pub fn section(tk: &Tokens, title: String, description: Option<String>) -> gpui::Div {
    div()
        .p(px(20.))
        .rounded(px(8.))
        .border_1()
        .border_color(tk.line)
        .flex()
        .flex_col()
        .gap(px(12.))
        .child(div().flex().flex_col().gap(px(4.)).child(heading(tk, title)).when_some(description, |d, s| d.child(div().text_size(px(13.)).text_color(tk.muted).line_height(relative(1.5)).child(s))))
}

fn label(tk: &Tokens, text: String) -> gpui::Div {
    div().text_size(px(12.)).text_color(tk.muted).child(text)
}

fn hint(tk: &Tokens, text: String) -> gpui::Div {
    div().text_size(px(12.)).text_color(tk.muted).line_height(relative(1.5)).child(text)
}

fn muted(tk: &Tokens, text: String) -> gpui::Div {
    div().text_size(px(13.)).text_color(tk.muted).child(text)
}

fn row(i: usize, tk: &Tokens) -> gpui::Div {
    div().flex().items_center().gap(px(12.)).py(px(10.)).when(i > 0, |d| d.border_t_1().border_color(tk.line))
}

/// A choice with a line of explanation, side by side with the others.
fn option(id: impl Into<SharedString>, title: String, sub: String, on: bool, tk: &Tokens, f: impl Fn(&mut Window, &mut App) + 'static) -> gpui::Stateful<gpui::Div> {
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
        .child(div().text_size(px(12.)).text_color(tk.muted).child(sub))
}

/// Chips for a few values; `f` gets the one picked.
fn chips(id: &str, tk: &Tokens, values: Vec<(String, String)>, current: &str, enabled: bool, ctl: &Entity<Controller>, f: impl Fn(&mut Controller, &str) + Clone + 'static) -> gpui::Div {
    div().flex().flex_wrap().gap(px(6.)).children(values.into_iter().map(|(value, text)| {
        let f = f.clone();
        let v = value.clone();
        let ch = chip(SharedString::from(format!("{id}-{value}")), text, current == value, tk, act(ctl, move |c| if enabled { f(c, &v) }));
        if enabled { ch } else { ch.opacity(0.6) }
    }))
}

fn lang_options() -> Vec<(String, String)> {
    vec![("zh-TW".into(), "繁體中文".into()), ("en".into(), "English".into())]
}

/// The settings page: the tabs, then the open one.
pub fn page(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs, narrow: bool) -> gpui::Div {
    let tab = match &c.route {
        Route::Settings(t) => t.clone(),
        _ => "profile".into(),
    };
    let body = match tab.as_str() {
        "general" => general(ctl, c, tk),
        "meetings" => meetings(ctl, c, tk),
        "recognition" => super::recognition::recognition(ctl, c, tk).child(vocabulary(ctl, c, tk, inputs)),
        "team" => team(ctl, c, tk, inputs),
        "agents" => agents(ctl, c, tk),
        "providers" => providers(ctl, c, tk, inputs),
        "integrations" => integrations(ctl, c, tk, inputs),
        "usage" => usage(c, tk),
        "account" => account(ctl, c, tk),
        _ => profile(ctl, c, tk, inputs),
    };
    let content = div().flex_1().min_w_0().max_w(px(820.)).flex().flex_col().gap(px(16.)).child(body);
    let layout = if narrow {
        let tabs = TABS
            .iter()
            .map(|(id, key)| {
                let on: Box<dyn Fn(&mut Window, &mut App)> = Box::new(act(ctl, move |c| c.settings_tab(id)));
                (SharedString::from(t(key)), tab == *id, on)
            })
            .collect();
        div().flex().flex_col().gap(px(16.)).child(div().text_size(px(22.)).font_weight(super::STRONG).child(t("nav.settings"))).child(tab_bar("settings-tabs", tabs, tk)).child(content)
    } else {
        let nav = div().w(px(170.)).flex_none().flex().flex_col().gap(px(2.)).child(div().pb(px(10.)).px(px(10.)).text_size(px(20.)).font_weight(super::STRONG).child(t("nav.settings"))).children(TABS.iter().map(|(id, key)| {
            let on = tab == *id;
            div()
                .id(SharedString::from(format!("settings-tab-{id}")))
                .px(px(10.))
                .py(px(6.))
                .rounded(px(6.))
                .text_size(px(14.))
                .cursor_pointer()
                .when(on, |d| d.bg(tk.soft).font_weight(FontWeight::MEDIUM))
                .when(!on, |d| d.text_color(tk.muted).hover(|s| s.text_color(tk.ink)))
                .on_click({
                    let ctl = ctl.clone();
                    move |_, _, cx| ctl.update(cx, |c, cx| {
                        c.settings_tab(id);
                        cx.notify();
                    })
                })
                .child(t(key))
        }));
        div().flex().items_start().gap(px(28.)).child(nav).child(content)
    };
    let pad = if narrow { 20. } else { 32. };
    let base = div().relative().size_full().child(div().id("settings-page").size_full().overflow_y_scroll().px(px(pad)).pt(px(24.)).pb(px(48.)).child(layout));
    let d = super::recognition::recognition_dialog(ctl, c, tk, &inputs.contact).or_else(|| settings_dialog(ctl, c, tk, inputs));
    match d {
        Some(d) => base.child(d),
        None => base,
    }
}

fn loading(tk: &Tokens) -> gpui::Div {
    muted(tk, t("common.loading"))
}

// ---- profile, general, meetings ------------------------------------------------------------------

pub fn avatar(tk: &Tokens, name: &str, url: Option<&str>, size: f32) -> gpui::AnyElement {
    if let Some((format, bytes)) = url.and_then(crate::avatar::decode) {
        let format = match format {
            image::ImageFormat::Jpeg => ImageFormat::Jpeg,
            image::ImageFormat::WebP => ImageFormat::Webp,
            _ => ImageFormat::Png,
        };
        return img(Arc::new(gpui::Image::from_bytes(format, bytes))).size(px(size)).rounded_full().into_any_element();
    }
    let initial: String = name.chars().next().map(|c| c.to_uppercase().collect()).unwrap_or_default();
    div().size(px(size)).rounded_full().bg(tk.soft).flex().items_center().justify_center().text_size(px(size * 0.4)).font_weight(FontWeight::MEDIUM).child(initial).into_any_element()
}

fn profile(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs) -> gpui::Div {
    let Some(a) = &c.settings.account else { return loading(tk) };
    let u = &a.user;
    let pick = {
        let ctl = ctl.clone();
        move |_: &mut Window, cx: &mut App| {
            let ctl = ctl.clone();
            let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some(t("profile.upload").into()) });
            cx.spawn(async move |cx| {
                if let Ok(Ok(Some(mut paths))) = rx.await {
                    if let Some(p) = paths.pop() {
                        let _ = ctl.update(cx, |c, cx| {
                            c.set_avatar(p);
                            cx.notify();
                        });
                    }
                }
            })
            .detach();
        }
    };
    let pic = div()
        .flex()
        .items_center()
        .gap(px(16.))
        .child(avatar(tk, if u.name.is_empty() { &u.username } else { &u.name }, u.avatar_url.as_deref(), 64.))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(
                    div()
                        .flex()
                        .gap(px(8.))
                        .child(button("avatar-upload", if c.settings.busy { t("common.loading") } else { t("profile.upload") }, Kind::Outline, 30., tk, pick))
                        .when(u.avatar_url.is_some(), |d| d.child(button("avatar-remove", t("common.remove"), Kind::Link, 0., tk, act(ctl, |c| c.remove_avatar())))),
                )
                .child(hint(tk, t("profile.avatarHint"))),
        );
    let two = |a: gpui::Div, b: gpui::Div| div().flex().flex_wrap().gap(px(16.)).child(a.flex_1().min_w(px(220.))).child(b.flex_1().min_w(px(220.)));
    let fld = |l: String, input: &Entity<TextInput>, h: Option<String>| div().flex().flex_col().gap(px(6.)).child(label(tk, l)).child(field(tk, input.clone(), 36.)).when_some(h, |d, h| d.child(hint(tk, h)));
    let save = with_text(ctl, vec![inputs.profile_name.clone(), inputs.profile_username.clone(), inputs.profile_job.clone()], |c, v| c.save_profile(&v[0], &v[1], &v[2]));
    section(tk, t("settings.tabs.profile"), Some(t("profile.description")))
        .child(pic)
        .child(two(fld(t("settings.name"), &inputs.profile_name, None), fld(t("settings.username"), &inputs.profile_username, Some(t("settings.usernameHint")))))
        .child(two(
            fld(t("onboarding.jobTitle"), &inputs.profile_job, None),
            div().flex().flex_col().gap(px(6.)).child(label(tk, t("settings.email"))).child(div().h(px(36.)).px(px(12.)).flex().items_center().rounded(px(6.)).bg(tk.soft).text_size(px(14.)).text_color(tk.muted).child(u.email.clone())),
        ))
        .child(div().flex().child(button("profile-save", t("common.save"), Kind::Primary, 36., tk, save)))
}

fn general(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let Some(a) = &c.settings.account else { return loading(tk) };
    let u = &a.user;
    let p = &u.prefs;
    let block = |l: String, h: Option<String>, body: gpui::Div| div().flex().flex_col().gap(px(8.)).child(label(tk, l)).child(body).when_some(h, |d, h| d.child(hint(tk, h)));
    let themes = ["light", "system", "dark"].iter().map(|th| (th.to_string(), t(&format!("theme.{th}")))).collect();
    let current_theme = c.theme.to_config().unwrap_or_else(|| "system".into());
    let mut ai = vec![("auto".to_owned(), t("general.aiAuto"))];
    ai.extend(lang_options());
    let mut translate = vec![(String::new(), t("newMeeting.translateOff"))];
    translate.extend(lang_options());
    let zone = chrono_zone();
    let mut zones = vec![("auto".to_owned(), tf("general.tzAuto", &[("zone", &zone)]))];
    zones.extend(timezones(&u.timezone).into_iter().map(|z| (z.clone(), z)));
    section(tk, t("settings.tabs.general"), Some(t("general.description")))
        .child(block(t("settings.theme"), None, chips("theme", tk, themes, &current_theme, true, ctl, |c, v| c.set_theme(v))))
        .child(block(t("settings.language"), None, chips("locale", tk, lang_options(), &u.locale, true, ctl, |c, v| c.patch_me(serde_json::json!({ "locale": v }), true))))
        .child(block(t("general.aiLanguage"), Some(t("general.aiLanguageHint")), chips("ai-lang", tk, ai, &p.ai_language, true, ctl, |c, v| c.set_pref("aiLanguage", v.into()))))
        .child(block(
            t("general.translateDefault"),
            Some(t("general.translateDefaultHint")),
            chips("translate", tk, translate, p.default_translate_to.as_deref().unwrap_or(""), true, ctl, |c, v| c.set_pref("defaultTranslateTo", if v.is_empty() { serde_json::Value::Null } else { v.into() })),
        ))
        .child(block(t("settings.timezone"), None, chips("tz", tk, zones, &u.timezone, true, ctl, |c, v| c.patch_me(serde_json::json!({ "timezone": v }), true))))
}

/// This computer's time zone name, if the system says.
fn chrono_zone() -> String {
    std::env::var("TZ").ok().filter(|z| !z.is_empty()).or_else(|| std::fs::read_to_string("/etc/timezone").ok().map(|s| s.trim().to_owned())).or_else(|| std::fs::read_link("/etc/localtime").ok().and_then(|p| p.to_str().and_then(|s| s.split("zoneinfo/").nth(1)).map(str::to_owned))).unwrap_or_else(|| "UTC".into())
}

fn meetings(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let Some(a) = &c.settings.account else { return loading(tk) };
    let p = a.user.prefs.clone();
    let mic = p.default_capture == "mic";
    let capture = section(tk, t("capture.settingsTitle"), Some(t("capture.settingsBody"))).child(
        div()
            .flex()
            .flex_wrap()
            .gap(px(8.))
            .child(option("cap-both", t("capture.source_systemMic"), t("capture.sourceHint_systemMic"), !mic, tk, act(ctl, |c| c.set_pref("defaultCapture", "tab+mic".into()))))
            .child(option("cap-mic", t("capture.source_mic"), t("capture.sourceHint_mic"), mic, tk, act(ctl, |c| c.set_pref("defaultCapture", "mic".into())))),
    );
    let on = p.suggestions;
    let live = section(tk, t("meetingPrefs.liveTitle"), Some(t("meetingPrefs.liveBody")))
        .child(checkbox("suggestions", on, t("meetingPrefs.suggestions"), tk, false, act(ctl, move |c| c.set_pref("suggestions", (!on).into()))))
        .child(label(tk, t("meetingPrefs.frequency")))
        .child(div().flex().flex_wrap().gap(px(8.)).when(!on, |d| d.opacity(0.5)).children(["restrained", "moderate", "proactive"].into_iter().map(|f| {
            option(format!("freq-{f}"), t(&format!("meetingPrefs.freq_{f}")), t(&format!("meetingPrefs.freqHint_{f}")), p.suggestion_frequency == f, tk, act(ctl, move |c| if on { c.set_pref("suggestionFrequency", f.into()) }))
        })));
    let (s, r) = (p.auto_summary, p.auto_review);
    let after = section(tk, t("meetingPrefs.afterTitle"), Some(t("meetingPrefs.afterBody")))
        .child(checkbox("auto-summary", s, t("meetingPrefs.autoSummary"), tk, false, act(ctl, move |c| c.set_pref("autoSummary", (!s).into()))))
        .child(checkbox("auto-review", r, t("meetingPrefs.autoReview"), tk, false, act(ctl, move |c| c.set_pref("autoReview", (!r).into()))));
    div().flex().flex_col().gap(px(16.)).child(capture).child(live).child(after)
}

fn vocabulary(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs) -> gpui::Div {
    let editable = c.role.as_deref() != Some("viewer");
    let list = c.settings.vocabulary.clone();
    let add = with_text(ctl, vec![inputs.term.clone()], |c, v| c.add_terms(&v[0]));
    section(tk, t("settings.tabs.vocabulary"), Some(t("vocabulary.description")))
        .when(editable, |d| d.child(div().flex().gap(px(8.)).child(div().flex_1().child(field(tk, inputs.term.clone(), 36.))).child(button("term-add", t("common.add"), Kind::Primary, 36., tk, add))))
        .child(match &list {
            None => loading(tk),
            Some(l) if l.is_empty() => muted(tk, t("vocabulary.none")),
            Some(l) => div().flex().flex_wrap().gap(px(6.)).children(l.iter().enumerate().map(|(i, v)| {
                let id = v.id.clone();
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .px(px(10.))
                    .h(px(28.))
                    .rounded_full()
                    .border_1()
                    .border_color(tk.line)
                    .text_size(px(13.))
                    .child(v.term.clone())
                    .when(editable, |d| d.child(button(("term-x", i), "✕", Kind::Link, 0., tk, act(ctl, move |c| c.delete_term(&id))).text_size(px(11.)).text_color(tk.muted)))
            })),
        })
        .child(hint(tk, tf("vocabulary.count", &[("n", &list.as_ref().map_or(0, |l| l.len()).to_string())])))
}

// ---- team ----------------------------------------------------------------------------------------

fn team(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs) -> gpui::Div {
    let s = &c.settings;
    let role = c.role.as_deref();
    let me = s.user_id().to_owned();
    let mut out = div().flex().flex_col().gap(px(16.));
    if role == Some("owner") {
        let save = with_text(ctl, vec![inputs.ws_name.clone()], |c, v| c.rename_workspace(&v[0]));
        out = out.child(section(tk, t("team.workspace"), None).child(div().flex().gap(px(8.)).child(div().flex_1().child(field(tk, inputs.ws_name.clone(), 36.))).child(button("ws-save", t("common.save"), Kind::Primary, 36., tk, save))));
    }
    let members = section(tk, t("team.members"), Some(t("team.membersHint"))).child(match &s.members {
        None => loading(tk),
        Some(list) => div().flex().flex_col().children(list.iter().enumerate().map(|(i, m)| {
            let changeable = !assignable_roles(role, &me, m).is_empty() || can_remove(role, &me, m);
            let id = m.user_id.clone();
            row(i, tk)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(div().flex().gap(px(6.)).text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(if m.name.is_empty() { m.username.clone() } else { m.name.clone() }).when(m.user_id == me, |d| d.child(div().text_size(px(12.)).text_color(tk.muted).font_weight(FontWeight::NORMAL).child(format!("({})", t("common.you"))))))
                        .child(super::facts(tk, [m.email.clone(), format!("@{}", m.username)])),
                )
                .child(if m.has_voiceprint { badge(tk, t("common.hasVoiceprint"), Tone::Good) } else { badge(tk, t("common.noVoiceprint"), Tone::Neutral) })
                .child(if changeable {
                    button(("member-role", i), format!("{} ▾", t(&format!("roles.{}", m.role))), Kind::Outline, 28., tk, act(ctl, move |c| c.settings_dialog(Some(SettingsDialog::Member(id.clone()))))).into_any_element()
                } else {
                    badge(tk, t(&format!("roles.{}", m.role)), Tone::Info).into_any_element()
                })
        })),
    });
    out = out.child(members);
    if is_admin(role) {
        let invite = with_text(ctl, vec![inputs.invite_email.clone()], |c, v| c.invite(&v[0]));
        let current = if s.invite_role.is_empty() { "member".to_owned() } else { s.invite_role.clone() };
        let roles = ROLES.iter().filter(|r| **r != "owner").map(|r| (r.to_string(), t(&format!("roles.{r}")))).collect();
        out = out.child(
            section(tk, t("team.invites"), Some(t("team.invitesHint")))
                .child(div().flex().flex_wrap().items_center().gap(px(8.)).child(div().flex_1().min_w(px(220.)).child(field(tk, inputs.invite_email.clone(), 36.))).child(chips("invite-role", tk, roles, &current, true, ctl, |c, v| c.set_invite_role(v))).child(button("invite-send", t("team.invite"), Kind::Primary, 36., tk, invite)))
                .child(match &s.invites {
                    Some(l) if !l.is_empty() => div().flex().flex_col().children(l.iter().enumerate().map(|(i, inv)| {
                        let id = inv.id.clone();
                        row(i, tk).text_size(px(14.)).child(div().flex_1().child(inv.email.clone())).child(badge(tk, t(&format!("roles.{}", inv.role)), Tone::Neutral)).child(button(("invite-x", i), t("common.remove"), Kind::Link, 0., tk, act(ctl, move |c| c.delete_invite(&id))).text_color(tk.bad))
                    })),
                    _ => muted(tk, t("team.noInvites")),
                }),
        );
    }
    out.child(section(tk, t("team.rbacTitle"), None).child(div().flex().flex_col().children(ROLES.iter().enumerate().map(|(i, r)| row(i, tk).items_start().text_size(px(13.)).child(div().w(px(90.)).flex_none().font_weight(FontWeight::MEDIUM).child(t(&format!("roles.{r}")))).child(div().flex_1().text_color(tk.muted).child(t(&format!("team.rbac.{r}"))))))))
}

// ---- agents --------------------------------------------------------------------------------------

pub fn agent_name(a: &mera_client::dto::Agent) -> String {
    if a.builtin { crate::i18n::t_or(&format!("agents.builtin.{}.name", a.key), &a.name) } else { a.name.clone() }
}

fn agents(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let editable = c.role.as_deref() != Some("viewer");
    let default = c.settings.account.as_ref().and_then(|a| a.user.default_agent_id.clone());
    section(tk, t("settings.tabs.agents"), Some(t("agents.description")))
        .when(editable, |d| d.child(div().flex().child(button("agent-new", format!("+ {}", t("agents.new")), Kind::Primary, 32., tk, act(ctl, |c| c.edit_agent(None))))))
        .child(match &c.settings.agents {
            None => loading(tk),
            Some(list) => div().flex().flex_col().gap(px(10.)).children(list.iter().enumerate().map(|(i, a)| {
                let (id1, id2, id3, id4) = (a.id.clone(), a.id.clone(), a.id.clone(), a.id.clone());
                let is_default = default.as_deref() == Some(a.id.as_str());
                div()
                    .p(px(14.))
                    .rounded(px(8.))
                    .border_1()
                    .border_color(tk.line)
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(div().font_weight(FontWeight::MEDIUM).child(agent_name(a)))
                            .when(a.builtin, |d| d.child(badge(tk, t("agents.builtinBadge"), Tone::Neutral)))
                            .when(is_default, |d| d.child(badge(tk, t("agents.default"), Tone::Warn)))
                            .child(div().flex_1())
                            .when(!is_default, |d| d.child(button(("agent-default", i), t("agents.makeDefault"), Kind::Link, 0., tk, act(ctl, move |c| c.make_default_agent(&id4)))))
                            .when(a.builtin, |d| d.child(button(("agent-view", i), t("agents.viewPrompt"), Kind::Link, 0., tk, act(ctl, move |c| c.settings_dialog(Some(SettingsDialog::ViewPrompt(id1.clone())))))))
                            .when(!a.builtin && editable, |d| {
                                d.child(button(("agent-edit", i), t("common.edit"), Kind::Link, 0., tk, act(ctl, move |c| c.edit_agent(Some(&id2)))))
                                    .child(button(("agent-delete", i), t("common.delete"), Kind::Link, 0., tk, act(ctl, move |c| c.settings_dialog(Some(SettingsDialog::DeleteAgent(id3.clone()))))).text_color(tk.bad))
                            }),
                    )
                    .child(div().text_size(px(13.)).text_color(tk.muted).child(if a.builtin { crate::i18n::t_or(&format!("agents.builtin.{}.description", a.key), &a.description) } else { a.description.clone() }))
                    .child(div().flex().flex_wrap().gap(px(4.)).children(a.card_types.iter().map(|k| badge(tk, t(&format!("cards.{k}")), Tone::Neutral))))
            })),
        })
}

// ---- providers -----------------------------------------------------------------------------------

fn providers(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs) -> gpui::Div {
    let Some(data) = &c.settings.providers else { return loading(tk) };
    let admin = is_admin(c.role.as_deref());
    let s = &data.settings;
    let mut out = div().flex().flex_col().gap(px(16.)).child(
        div()
            .p(px(16.))
            .rounded(px(8.))
            .bg(tk.soft)
            .flex()
            .flex_col()
            .gap(px(4.))
            .text_size(px(13.))
            .child(div().font_weight(FontWeight::MEDIUM).child(t("providers.byokTitle")))
            .child(div().text_color(tk.muted).line_height(relative(1.5)).child(t("providers.byokBody")))
            .when(!admin, |d| d.child(div().text_color(tk.warn).child(t("providers.adminOnly")))),
    );
    for kind in PROVIDER_KINDS {
        let active = match kind {
            "asr" => s.asr.clone(),
            "voiceprint" => s.voiceprint.clone(),
            "llm" => s.llm.clone(),
            _ => s.translation.clone(),
        };
        let options = div().flex().flex_wrap().gap(px(6.)).children(provider_options(kind).iter().map(|opt| {
            let p = data.providers.iter().find(|p| p.id == *opt);
            let mark = match p {
                Some(p) if !p.fields.is_empty() && p.configured => " ✓".to_owned(),
                Some(p) if !p.fields.is_empty() => format!(" ({})", t("providers.notConfigured")),
                _ => String::new(),
            };
            let ch = chip(SharedString::from(format!("prov-{kind}-{opt}")), format!("{}{mark}", t(&format!("providers.names.{opt}"))), active == *opt, tk, act(ctl, move |c| c.choose_provider(kind, opt)));
            if admin { ch } else { ch.opacity(0.6) }
        }));
        let note = crate::i18n::t_or(&format!("providers.notes.{kind}.{active}"), "");
        let cards = div().flex().flex_col().gap(px(10.)).children(data.providers.iter().filter(|p| p.kind == kind).map(|p| provider_card(ctl, c, tk, p, active == p.id, admin)));
        let mut sec = section(tk, t(&format!("providers.kinds.{kind}.title")), Some(t(&format!("providers.kinds.{kind}.description")))).child(options).when(!note.is_empty(), |d| d.child(hint(tk, note))).child(cards);
        if kind == "voiceprint" {
            let stepper = |id: &'static str, value: String, down: Box<dyn Fn(&mut Controller)>, up: Box<dyn Fn(&mut Controller)>| {
                let (down, up) = (std::rc::Rc::new(down), std::rc::Rc::new(up));
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(button(SharedString::from(format!("{id}-down")), "−", Kind::Outline, 28., tk, act(ctl, move |c| if admin { down(c) })))
                    .child(div().w(px(48.)).text_center().text_size(px(14.)).child(value))
                    .child(button(SharedString::from(format!("{id}-up")), "+", Kind::Outline, 28., tk, act(ctl, move |c| if admin { up(c) })))
            };
            let identify = s.post_meeting_identify;
            sec = sec.child(
                div()
                    .pt(px(12.))
                    .border_t_1()
                    .border_color(tk.line)
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().flex().flex_col().gap(px(6.)).child(label(tk, tf("providers.threshold", &[("value", &format!("{:.2}", s.speaker_threshold))]))).child(stepper("threshold", format!("{:.2}", s.speaker_threshold), Box::new(|c| c.step_threshold(false)), Box::new(|c| c.step_threshold(true)))).child(hint(tk, t("providers.thresholdHint"))))
                    .child(div().flex().flex_col().gap(px(6.)).child(label(tk, t("providers.minSeconds"))).child(stepper("min-seconds", format!("{:.1}", s.speaker_min_seconds), Box::new(|c| c.step_min_seconds(false)), Box::new(|c| c.step_min_seconds(true)))).child(hint(tk, t("providers.minSecondsHint"))))
                    .child(checkbox("post-identify", identify, t("providers.postIdentify"), tk, !admin, act(ctl, |c| c.toggle_post_identify()))),
            );
        }
        if kind == "llm" {
            sec = sec.child(div().pt(px(12.)).border_t_1().border_color(tk.line).child(checkbox("live-cards", s.live_cards, t("providers.liveCards"), tk, !admin, act(ctl, |c| c.toggle_live_cards()))));
        }
        out = out.child(sec);
    }
    // none when the server has its own Google client: nothing for a workspace to enter
    let integrations: Vec<_> = data.providers.iter().filter(|p| p.kind == "integration").collect();
    let google = (!integrations.is_empty()).then(|| {
        section(tk, t("providers.kinds.integration.title"), Some(t("providers.kinds.integration.description")))
            .children(integrations.into_iter().map(|p| provider_card(ctl, c, tk, p, true, admin)))
            .child(hint(tk, tf("providers.googleRedirect", &[("url", &format!("{}/api/auth/google/callback", c.server.trim_end_matches('/')))])))
    });
    let save = with_text(ctl, vec![inputs.domains.clone()], |c, v| c.save_domains(&v[0]));
    let access = section(tk, t("providers.access"), None).child(label(tk, t("providers.allowedDomains"))).child(div().flex().gap(px(8.)).child(div().flex_1().child(field(tk, inputs.domains.clone(), 36.))).when(admin, |d| d.child(button("domains-save", t("common.save"), Kind::Primary, 36., tk, save)))).child(hint(tk, t("providers.allowedDomainsHint")));
    out.children(google).child(access)
}

fn provider_card(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, p: &mera_client::dto::ProviderStatus, active: bool, admin: bool) -> gpui::Div {
    let (id1, id2) = (p.id.clone(), p.id.clone());
    let docs = p.docs_url.clone();
    let result = c.settings.tests.get(&p.id);
    let testing = c.settings.testing.as_deref() == Some(p.id.as_str());
    div()
        .p(px(14.))
        .rounded(px(8.))
        .border_1()
        .border_color(if active { tk.warn } else { tk.line })
        .when(!active, |d| d.opacity(0.85))
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(px(8.))
                .child(div().font_weight(FontWeight::MEDIUM).child(t(&format!("providers.names.{}", p.id))))
                .when(p.configured, |d| d.child(badge(tk, t("providers.configured"), Tone::Good)))
                .when(!p.configured && !p.fields.is_empty(), |d| d.child(badge(tk, t("providers.notConfigured"), Tone::Neutral)))
                .when(active, |d| d.child(badge(tk, t("providers.active"), Tone::Warn)))
                .child(div().flex_1())
                .when(!docs.is_empty(), |d| d.child(button(SharedString::from(format!("docs-{}", p.id)), format!("{} ↗", t("providers.docs")), Kind::Link, 0., tk, move |_, _| super::super::controller::open_in_browser(&docs)).text_size(px(12.)))),
        )
        .when(p.fields.is_empty(), |d| d.child(muted(tk, t("providers.noFields"))))
        .when(!p.fields.is_empty(), |d| {
            // stored values only as the server shows them: keys masked
            d.child(div().flex().flex_col().gap(px(2.)).children(p.fields.iter().map(|f| {
                let v = p.values.get(&f.key).cloned().unwrap_or_default();
                div().flex().gap(px(8.)).text_size(px(12.)).child(div().w(px(160.)).flex_none().text_color(tk.muted).child(format!("{}{}", f.label, if f.required { " *" } else { "" }))).child(div().min_w_0().truncate().child(if v.is_empty() { "—".to_owned() } else { v }))
            })))
        })
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(px(8.))
                .when(!p.fields.is_empty() && admin, |d| d.child(button(SharedString::from(format!("edit-{}", p.id)), t("providers.editKeys"), Kind::Primary, 30., tk, act(ctl, move |c| c.settings_dialog(Some(SettingsDialog::Provider(id1.clone())))))))
                .child(button(SharedString::from(format!("test-{}", p.id)), if testing { t("common.loading") } else { t("providers.test") }, Kind::Outline, 30., tk, act(ctl, move |c| c.test_provider(&id2))))
                .when_some(result, |d, r| {
                    d.child(div().text_size(px(12.)).text_color(if r.ok { tk.good } else { tk.bad }).child(format!("{} {}{}", if r.ok { "✓" } else { "✕" }, r.message, r.latency_ms.map(|ms| format!(" ({ms} ms)")).unwrap_or_default())))
                }),
        )
}

// ---- integrations, usage, account ----------------------------------------------------------------

fn integrations(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs) -> gpui::Div {
    let s = &c.settings;
    let google = section(tk, "Google Calendar & Meet".into(), Some(t("integrations.googleDescription")))
        .child(match &s.google {
            None => loading(tk),
            Some(g) if !g.configured => div().flex().flex_wrap().items_center().gap(px(6.)).text_size(px(14.)).child(t("integrations.googleNotConfigured")).child(button("to-providers", t("settings.tabs.providers"), Kind::Link, 0., tk, act(ctl, |c| c.settings_tab("providers")))),
            Some(g) if g.connected => div().flex().items_center().gap(px(10.)).text_size(px(14.)).child(div().flex_1().child(tf("integrations.googleConnected", &[("email", g.email.as_deref().unwrap_or(""))]))).child(button("google-off", t("integrations.disconnect"), Kind::Outline, 30., tk, act(ctl, |c| c.disconnect_google()))),
            // connecting goes through Google's own pages, signed in in the browser
            Some(_) => div().flex().child(button("google-on", format!("{} ↗", t("integrations.connectGoogle")), Kind::Primary, 34., tk, act(ctl, |c| c.open_web("settings/integrations?connect=google")))),
        })
        .child(hint(tk, t("integrations.googleScopes")));
    let url = c.mcp_url();
    let url2 = url.clone();
    let create = with_text(ctl, vec![inputs.token_name.clone()], |c, v| c.create_token(&v[0]));
    let mut mcp = section(tk, t("integrations.mcpTitle"), Some(t("integrations.mcpDescription")))
        .child(label(tk, t("integrations.mcpUrl")))
        .child(div().flex().gap(px(8.)).child(div().flex_1().min_w_0().h(px(34.)).px(px(12.)).flex().items_center().rounded(px(6.)).bg(tk.soft).text_size(px(13.)).truncate().child(url)).child(button("mcp-copy", t("report.copy"), Kind::Outline, 34., tk, act(ctl, move |c| c.copy(&url2)))))
        .child(hint(tk, t("integrations.mcpHowTo")))
        .child(div().flex().gap(px(8.)).child(div().flex_1().child(field(tk, inputs.token_name.clone(), 36.))).child(button("token-new", format!("+ {}", t("integrations.createToken")), Kind::Primary, 36., tk, create)));
    if let Some(tok) = s.fresh_token.as_ref().and_then(|f| f.token.clone()) {
        let tok2 = tok.clone();
        mcp = mcp.child(
            div()
                .p(px(12.))
                .rounded(px(8.))
                .border_1()
                .border_color(tk.warn)
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).child(t("integrations.tokenOnce")))
                .child(div().flex().gap(px(8.)).child(div().flex_1().min_w_0().text_size(px(12.)).truncate().child(tok)).child(button("token-copy", t("report.copy"), Kind::Outline, 28., tk, act(ctl, move |c| c.copy(&tok2))))),
        );
    }
    mcp = mcp.child(match &s.tokens {
        None => loading(tk),
        Some(l) if l.is_empty() => muted(tk, t("integrations.noTokens")),
        Some(l) => div().flex().flex_col().children(l.iter().enumerate().map(|(i, tok)| {
            let id = tok.id.clone();
            row(i, tk)
                .text_size(px(14.))
                .child(div().flex_1().font_weight(FontWeight::MEDIUM).child(tok.name.clone()))
                .child(div().text_size(px(12.)).text_color(tk.muted).child(tf("integrations.created", &[("date", &date_time(&tok.created_at))])))
                .child(badge(tk, match &tok.last_used_at { Some(d) => tf("integrations.lastUsed", &[("date", &date_time(d))]), None => t("integrations.neverUsed") }, Tone::Neutral))
                .child(button(("token-x", i), t("integrations.revoke"), Kind::Link, 0., tk, act(ctl, move |c| c.revoke_token(&id))).text_color(tk.bad))
        })),
    });
    div().flex().flex_col().gap(px(16.)).child(google).child(mcp)
}

fn usage(c: &Controller, tk: &Tokens) -> gpui::Div {
    let Some(u) = &c.settings.usage else { return loading(tk) };
    let tiles = [("meetings", u.meetings as f64), ("minutes", u.meeting_minutes.round()), ("summaries", u.summaries as f64), ("reviews", u.reviews as f64)];
    section(tk, tf("usage.title", &[("month", &u.month)]), Some(t("usage.description"))).child(div().flex().flex_wrap().gap(px(12.)).children(tiles.into_iter().map(|(k, v)| {
        div().flex_1().min_w(px(140.)).p(px(16.)).rounded(px(8.)).border_1().border_color(tk.line).flex().flex_col().gap(px(4.)).child(label(tk, t(&format!("usage.{k}")))).child(div().text_size(px(24.)).font_weight(super::STRONG).child(format!("{v:.0}")))
    })))
}

fn account(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let s = &c.settings;
    let methods = section(tk, t("security.methods"), Some(t("security.methodsBody"))).child(match &s.methods {
        None => loading(tk),
        Some(m) => div()
            .flex()
            .flex_col()
            .child(row(0, tk).child(div().flex_1().flex().flex_col().gap(px(2.)).child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(t("security.emailCode"))).child(hint(tk, m.email.clone()))).child(badge(tk, t("security.connected"), Tone::Good)))
            .child(
                row(1, tk)
                    .child(div().flex_1().flex().flex_col().gap(px(2.)).child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child("Google")).child(hint(tk, m.google.connected_email.clone().unwrap_or_else(|| t(if m.google.available { "security.googleNotLinked" } else { "security.googleUnavailable" })))))
                    .child(if m.google.connected_email.is_some() {
                        badge(tk, t("security.connected"), Tone::Good).into_any_element()
                    } else if m.google.available {
                        button("google-link", format!("{} ↗", t("security.connect")), Kind::Outline, 28., tk, act(ctl, |c| c.open_web("settings/account"))).into_any_element()
                    } else {
                        div().into_any_element()
                    }),
            ),
    });
    let others = s.sessions.as_ref().map_or(0, |l| l.iter().filter(|x| !x.current).count());
    let sessions = section(tk, t("security.sessions"), Some(t("security.sessionsBody")))
        .when(others > 0, |d| d.child(div().flex().child(button("sessions-others", t("security.signOutOthers"), Kind::Outline, 30., tk, act(ctl, |c| c.revoke_other_sessions())))))
        .child(match &s.sessions {
            None => loading(tk),
            Some(l) => div().flex().flex_col().children(l.iter().enumerate().map(|(i, x)| {
                let id = x.id.clone();
                row(i, tk)
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(div().flex().items_center().gap(px(6.)).text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(device_name(&x.user_agent)).when(x.current, |d| d.child(badge(tk, t("security.current"), Tone::Info))))
                            .child(super::facts(tk, [x.ip.clone(), tf("security.lastSeen", &[("date", &date_time(x.last_seen_at.as_deref().unwrap_or(&x.created_at)))])])),
                    )
                    .when(!x.current, |d| d.child(button(("session-x", i), t("nav.signOut"), Kind::Link, 0., tk, act(ctl, move |c| c.revoke_session(&id)))))
            })),
        });
    let danger = section(tk, t("account.dangerTitle"), Some(t("account.dangerDescription"))).child(div().flex().child(button("account-delete", t("account.delete"), Kind::Stop, 34., tk, act(ctl, |c| c.settings_dialog(Some(SettingsDialog::DeleteAccount))))));
    div().flex().flex_col().gap(px(16.)).child(methods).child(sessions).child(danger)
}

// ---- dialogs -------------------------------------------------------------------------------------

fn actions(tk: &Tokens, cancel: impl Fn(&mut Window, &mut App) + 'static, go: gpui::Stateful<gpui::Div>) -> gpui::Div {
    div().flex().justify_end().gap(px(8.)).child(button("sd-cancel", t("common.cancel"), Kind::Outline, 36., tk, cancel)).child(go)
}

fn settings_dialog(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, inputs: &Inputs) -> Option<gpui::Stateful<gpui::Div>> {
    let s = &c.settings;
    let close = || act(ctl, |c| c.settings_dialog(None));
    let busy = s.busy;
    Some(match s.dialog.as_ref()? {
        SettingsDialog::Member(id) => {
            let m = s.members.iter().flatten().find(|m| &m.user_id == id)?.clone();
            let roles = assignable_roles(c.role.as_deref(), s.user_id(), &m);
            let removable = can_remove(c.role.as_deref(), s.user_id(), &m);
            let id2 = id.clone();
            let roles_row = chips("member-roles", tk, roles.iter().map(|r| (r.to_string(), t(&format!("roles.{r}")))).collect(), &m.role, !busy, ctl, {
                let id = id.clone();
                move |c, r| c.set_member_role(&id, r)
            });
            dialog(
                tk,
                if m.name.is_empty() { m.username.clone() } else { m.name.clone() },
                div()
                    .flex()
                    .flex_col()
                    .gap(px(14.))
                    .child(hint(tk, m.email.clone()))
                    .when(!roles.is_empty(), |d| d.child(roles_row))
                    .when(removable, |d| d.child(div().pt(px(10.)).border_t_1().border_color(tk.line).flex().flex_col().gap(px(8.)).child(hint(tk, t("team.confirmRemove"))).child(div().flex().child(button("member-remove", t("common.remove"), Kind::Stop, 32., tk, act(ctl, move |c| c.remove_member(&id2)))))))
                    .child(div().flex().justify_end().child(button("member-close", t("common.close"), Kind::Outline, 34., tk, close()))),
                420.,
                close(),
            )
        }
        SettingsDialog::ViewPrompt(id) => {
            let a = s.agents.iter().flatten().find(|a| &a.id == id)?;
            dialog(tk, agent_name(a), div().id("prompt-view").max_h(px(420.)).overflow_y_scroll().p(px(12.)).rounded(px(6.)).bg(tk.soft).text_size(px(12.)).line_height(relative(1.6)).child(a.system_prompt.clone()), 640., close())
        }
        SettingsDialog::DeleteAgent(id) => {
            let id = id.clone();
            dialog(tk, t("common.delete"), div().flex().flex_col().gap(px(16.)).child(div().text_size(px(14.)).child(t("agents.confirmDelete"))).child(actions(tk, close(), button("agent-delete-go", t("common.delete"), Kind::Stop, 36., tk, act(ctl, move |c| c.delete_agent(&id))))), 400., close())
        }
        SettingsDialog::Agent => {
            let d = &s.draft;
            let paste = {
                let ctl = ctl.clone();
                move |_: &mut Window, cx: &mut App| {
                    if let Some(text) = cx.read_from_clipboard().and_then(|i| i.text()) {
                        ctl.update(cx, |c, cx| {
                            c.set_agent_prompt(text);
                            cx.notify();
                        });
                    }
                }
            };
            let load = {
                let ctl = ctl.clone();
                move |_: &mut Window, cx: &mut App| {
                    let ctl = ctl.clone();
                    let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: None });
                    cx.spawn(async move |cx| {
                        if let Ok(Ok(Some(mut paths))) = rx.await {
                            if let Some(text) = paths.pop().and_then(|p| std::fs::read_to_string(p).ok()) {
                                let _ = ctl.update(cx, |c, cx| {
                                    c.set_agent_prompt(text);
                                    cx.notify();
                                });
                            }
                        }
                    })
                    .detach();
                }
            };
            let save = with_text(ctl, vec![inputs.agent_name.clone(), inputs.agent_desc.clone()], |c, v| c.save_agent(&v[0], &v[1]));
            let cards = div().flex().flex_wrap().gap(px(12.)).children(CARD_TYPES.iter().map(|k| checkbox(SharedString::from(format!("card-{k}")), d.cards.iter().any(|c| c == k), t(&format!("cards.{k}")), tk, false, act(ctl, move |c| c.toggle_agent_card(k)))));
            dialog(
                tk,
                if d.id.is_some() { t("agents.edit") } else { t("agents.new") },
                div()
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(label(tk, t("agents.name")))
                    .child(field(tk, inputs.agent_name.clone(), 36.))
                    .child(label(tk, t("agents.descriptionLabel")))
                    .child(field(tk, inputs.agent_desc.clone(), 36.))
                    .child(div().flex().items_center().gap(px(8.)).child(div().flex_1().child(label(tk, t("agents.systemPrompt")))).child(button("prompt-paste", t("agents.pastePrompt"), Kind::Outline, 28., tk, paste)).child(button("prompt-load", t("agents.loadPrompt"), Kind::Outline, 28., tk, load)))
                    .child(div().id("prompt-preview").max_h(px(180.)).overflow_y_scroll().p(px(10.)).rounded(px(6.)).bg(tk.soft).text_size(px(12.)).line_height(relative(1.5)).child(if d.prompt.is_empty() { t("agents.noPrompt") } else { d.prompt.clone() }))
                    .child(hint(tk, t("agents.systemPromptHint")))
                    .child(label(tk, t("agents.cardTypes")))
                    .child(cards)
                    .child(actions(tk, close(), button("agent-save", if busy { t("common.loading") } else { t("common.save") }, Kind::Primary, 36., tk, save))),
                620.,
                close(),
            )
        }
        SettingsDialog::Provider(id) => {
            let p = s.provider(id)?;
            let n = p.fields.len().min(MAX_FIELDS);
            let fields: Vec<Entity<TextInput>> = inputs.fields[..n].to_vec();
            let save = with_text(ctl, fields.clone(), |c, v| c.save_provider(v));
            dialog(
                tk,
                t(&format!("providers.names.{}", p.id)),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .children(p.fields.iter().take(n).enumerate().map(|(i, f)| {
                        // a stored key shows only masked, as the hint; typing replaces it, empty keeps it
                        let stored = p.values.get(&f.key).cloned().unwrap_or_default();
                        let h = if f.secret && !stored.is_empty() { Some(format!("{} {stored}", t("providers.configured"))) } else { f.placeholder.clone() };
                        div().flex().flex_col().gap(px(6.)).child(label(tk, format!("{}{}", f.label, if f.required { " *" } else { "" }))).child(field(tk, fields[i].clone(), 36.)).when_some(h, |d, h| d.child(hint(tk, h)))
                    }))
                    .when(p.fields.iter().any(|f| f.secret), |d| d.child(hint(tk, t("providers.secretNote"))))
                    .child(actions(tk, close(), button("provider-save", if busy { t("common.loading") } else { t("common.save") }, Kind::Primary, 36., tk, save))),
                520.,
                close(),
            )
        }
        SettingsDialog::DeleteAccount => {
            let email = s.account.as_ref().map(|a| a.user.email.clone()).unwrap_or_default();
            let go = with_text(ctl, vec![inputs.delete_email.clone()], |c, v| c.delete_account(&v[0]));
            dialog(
                tk,
                t("account.dangerTitle"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(14.)).line_height(relative(1.6)).child(t("account.dangerDescription")))
                    .child(label(tk, tf("account.typeEmail", &[("email", &email)])))
                    .child(field(tk, inputs.delete_email.clone(), 36.))
                    .child(actions(tk, close(), button("account-delete-go", if busy { t("common.loading") } else { t("account.delete") }, Kind::Stop, 36., tk, go))),
                460.,
                close(),
            )
        }
    })
}
