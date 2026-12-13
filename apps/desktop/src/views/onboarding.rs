//! The first run: a few words about you (then your voiceprint, which can wait). The look and the
//! language can be changed right here.
use super::text_input::TextInput;
use super::theme::Tokens;
use super::{Kind, act, button, chip, field};
use crate::controller::{Controller, Theme, friends_ctl::REFERRAL_SOURCES};
use crate::i18n::t;
use gpui::{App, Entity, SharedString, Window, div, prelude::*, px, relative};

/// Theme and language, in the corner of the first-run pages.
pub fn corner(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let themes = [(Theme::Light, "theme.light"), (Theme::System, "theme.system"), (Theme::Dark, "theme.dark")];
    let other = if crate::i18n::current() == "en" { ("zh-TW", "繁體中文") } else { ("en", "English") };
    div()
        .flex()
        .items_center()
        .gap(px(6.))
        .children(themes.into_iter().map(|(th, key)| {
            let name = th.to_config().unwrap_or_else(|| "system".into());
            chip(SharedString::from(format!("ob-theme-{key}")), t(key), c.theme == th, tk, act(ctl, move |c| c.set_theme(&name)))
        }))
        .child(button("ob-lang", other.1, Kind::Link, 0., tk, act(ctl, move |c| c.switch_locale(other.0))).ml(px(8.)))
}

/// The steps along the top: you, then the voiceprint's language, three passages and building it.
pub fn steps(tk: &Tokens, current: usize) -> gpui::Div {
    let labels = [t("onboarding.stepProfile"), t("vpflow.stepLanguage"), crate::i18n::tf("vpflow.passageN", &[("n", "1")]), crate::i18n::tf("vpflow.passageN", &[("n", "2")]), crate::i18n::tf("vpflow.passageN", &[("n", "3")]), t("vpflow.stepBuild")];
    div().flex().flex_wrap().gap(px(14.)).children(labels.into_iter().enumerate().map(|(i, l)| {
        div()
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(px(12.))
            .text_color(if i <= current { tk.ink } else { tk.muted })
            .child(div().size(px(18.)).rounded_full().flex().items_center().justify_center().text_size(px(10.)).when(i <= current, |d| d.bg(tk.ink).text_color(tk.surface)).when(i > current, |d| d.border_1().border_color(tk.line)).child(if i < current { "✓".to_owned() } else { (i + 1).to_string() }))
            .child(l)
    }))
}

pub fn page(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, name: &Entity<TextInput>, job: &Entity<TextInput>) -> gpui::Div {
    let Some(o) = &c.onboarding else { return div() };
    let go = {
        let (ctl, name, job) = (ctl.clone(), name.clone(), job.clone());
        move |_: &mut Window, cx: &mut App| {
            let (n, j) = (name.read(cx).text(), job.read(cx).text());
            ctl.update(cx, |c, cx| {
                c.onboarding_profile(&n, &j);
                cx.notify();
            });
        }
    };
    let label = |s: String| div().text_size(px(12.)).text_color(tk.muted).child(s);
    let form = div()
        .w_full()
        .max_w(px(440.))
        .flex()
        .flex_col()
        .gap(px(16.))
        .child(div().flex().flex_col().items_center().gap(px(6.)).child(div().text_size(px(24.)).font_weight(super::STRONG).child(t("onboarding.profileTitle"))).child(div().text_size(px(13.)).text_color(tk.muted).child(t("onboarding.changeLater"))))
        .child(div().flex().flex_col().gap(px(6.)).child(label(t("onboarding.fullName"))).child(field(tk, name.clone(), 40.)))
        .child(div().flex().flex_col().gap(px(6.)).child(label(t("onboarding.jobTitle"))).child(field(tk, job.clone(), 40.)))
        .child(
            div().flex().flex_col().gap(px(8.)).child(label(t("onboarding.referral"))).child(div().flex().flex_wrap().gap(px(6.)).children(REFERRAL_SOURCES.iter().map(|r| {
                chip(SharedString::from(format!("referral-{r}")), t(&format!("onboarding.referral_{r}")), o.referral.as_deref() == Some(*r), tk, act(ctl, move |c| c.onboarding_referral(r)))
            }))),
        )
        .child(div().flex().justify_end().child(button("onboard-continue", if o.busy { t("common.loading") } else { format!("{} →", t("common.continue")) }, Kind::Primary, 40., tk, go)));
    shell(tk, corner(ctl, c, tk), steps(tk, 0), form)
}

/// A first-run page: the steps and the corner on top, the step's content in the middle.
pub fn shell(tk: &Tokens, corner: gpui::Div, steps: gpui::Div, content: impl IntoElement) -> gpui::Div {
    div()
        .size_full()
        .flex()
        .flex_col()
        .child(div().flex_none().flex().flex_wrap().items_center().justify_between().gap(px(12.)).px(px(28.)).py(px(14.)).border_b_1().border_color(tk.line).child(div().text_size(px(17.)).font_weight(super::STRONG).child("Mera")).child(steps).child(corner))
        .child(div().id("onboarding").flex_1().min_h_0().overflow_y_scroll().px(px(24.)).py(px(40.)).line_height(relative(1.4)).child(div().flex().justify_center().child(content)))
}
