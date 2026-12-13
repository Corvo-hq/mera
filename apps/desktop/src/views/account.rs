//! The account corner of the side bar (as on the web): your picture, name and email; a click opens
//! a menu with who you are, your profile and settings, the look and the language, and signing out.
use super::theme::Tokens;
use super::{Tap, act, settings::avatar};
use crate::controller::{Controller, Route, Theme};
use crate::i18n::t;
use gpui::{Entity, FontWeight, Hsla, SharedString, div, prelude::*, px, svg};

/// A Lucide icon (assets/icons), drawn in `color`.
pub fn icon(name: &str, size: f32, color: impl Into<Hsla>) -> gpui::Svg {
    svg().path(SharedString::from(format!("icons/{name}.svg"))).size(px(size)).flex_none().text_color(color)
}

/// The row at the bottom of the side bar that opens the menu.
pub fn trigger(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Stateful<gpui::Div> {
    let (name, email, pic) = match &c.settings.account {
        Some(a) => (if a.user.name.is_empty() { a.user.username.clone() } else { a.user.name.clone() }, a.user.email.clone(), a.user.avatar_url.clone()),
        None => (c.user_name.clone().unwrap_or_default(), String::new(), None),
    };
    div()
        .id("account")
        .flex()
        .items_center()
        .gap(px(10.))
        .px(px(8.))
        .py(px(6.))
        .rounded(px(8.))
        .cursor_pointer()
        .when(c.account_menu, |d| d.bg(tk.soft))
        .hover(|s| s.bg(tk.soft))
        .on_tap(act(ctl, |c| c.account_menu = !c.account_menu))
        .child(avatar(tk, &name, pic.as_deref(), 30.))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).truncate().child(name))
                .when(!email.is_empty(), |d| d.child(div().text_size(px(11.)).text_color(tk.muted).truncate().child(email))),
        )
        .child(icon("chevrons-up-down", 16., tk.muted))
}

fn item(ctl: &Entity<Controller>, tk: &Tokens, id: &'static str, glyph: &str, label: String, f: impl Fn(&mut Controller) + 'static) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(px(10.))
        .px(px(10.))
        .py(px(7.))
        .rounded(px(6.))
        .text_size(px(13.))
        .cursor_pointer()
        .hover(|s| s.bg(tk.soft))
        .on_tap(act(ctl, move |c| {
            c.account_menu = false;
            f(c);
        }))
        .child(icon(glyph, 16., tk.ink))
        .child(label)
}

fn divider(tk: &Tokens) -> gpui::Div {
    div().h(px(1.)).mx(px(-6.)).my(px(4.)).bg(tk.line)
}

/// The menu itself (placed by the side bar, above the trigger).
pub fn menu(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Stateful<gpui::Div> {
    let who = c.settings.account.as_ref().map(|a| {
        let name = if a.user.name.is_empty() { a.user.username.clone() } else { a.user.name.clone() };
        div()
            .flex()
            .flex_col()
            .gap(px(2.))
            .px(px(10.))
            .py(px(6.))
            .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).truncate().child(name))
            .child(div().text_size(px(12.)).text_color(tk.muted).truncate().child(format!("@{}", a.user.username)))
            .child(div().flex().gap(px(8.)).text_size(px(12.)).child(div().truncate().child(a.workspace.name.clone())).child(div().flex_none().text_color(tk.muted).child(t(&format!("roles.{}", a.workspace.role)))))
    });
    let looks = div().flex().items_center().px(px(4.)).py(px(2.)).child(theme_switch(ctl, c, tk)).child(div().flex_1()).child(lang_switch(ctl, tk));
    div()
        .id("account-menu")
        .occlude()
        .w(px(240.))
        .p(px(6.))
        .flex()
        .flex_col()
        .rounded(px(10.))
        .border_1()
        .border_color(tk.line)
        .bg(tk.surface)
        .shadow_lg()
        .children(who)
        .child(divider(tk))
        .child(item(ctl, tk, "menu-profile", "user-round", t("settings.tabs.profile"), |c| c.go(Route::Settings("profile".into()))))
        .child(item(ctl, tk, "menu-settings", "settings", t("nav.settings"), |c| c.go(Route::Settings("profile".into()))))
        .child(divider(tk))
        .child(looks)
        .child(divider(tk))
        .child(item(ctl, tk, "menu-signout", "log-out", t("nav.signOut"), |c| c.sign_out()))
}

/// Light, the system's, dark: three icons, the one in use marked. Signed in, the account keeps it.
pub fn theme_switch(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens) -> gpui::Div {
    let themes = [(Theme::Light, "sun", "light"), (Theme::System, "monitor", "system"), (Theme::Dark, "moon", "dark")];
    div().flex().items_center().gap(px(2.)).children(themes.into_iter().map(|(th, glyph, name)| {
        let on = c.theme == th;
        div()
            .id(SharedString::from(format!("theme-{name}")))
            .p(px(6.))
            .rounded(px(6.))
            .cursor_pointer()
            .when(on, |d| d.bg(tk.soft))
            .when(!on, |d| d.opacity(0.55).hover(|s| s.opacity(1.)))
            .on_tap(act(ctl, move |c| c.set_theme(name)))
            .child(icon(glyph, 16., tk.ink))
    }))
}

/// The other language, one click away (文A EN / 繁中).
pub fn lang_switch(ctl: &Entity<Controller>, tk: &Tokens) -> gpui::Stateful<gpui::Div> {
    let (other, other_label) = if crate::i18n::current() == "en" { ("zh-TW", "繁中") } else { ("en", "EN") };
            div()
                .id("menu-lang")
                .flex()
                .items_center()
                .gap(px(6.))
                .px(px(6.))
                .py(px(4.))
                .rounded(px(6.))
                .text_size(px(12.))
                .opacity(0.7)
                .cursor_pointer()
                .hover(|s| s.opacity(1.))
                .on_tap(act(ctl, move |c| c.switch_locale(other)))
                .child(icon("languages", 16., tk.ink))
                .child(other_label)
}

/// Behind the open menu: a click anywhere else closes it.
pub fn scrim(ctl: &Entity<Controller>) -> gpui::Stateful<gpui::Div> {
    div().id("account-scrim").absolute().inset_0().occlude().on_tap(act(ctl, |c| c.account_menu = false))
}
