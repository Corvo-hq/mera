//! Friends: your link (and its QR code) to share, adding someone by username, and the list
//! (requests to you first).
use super::settings::section;
use super::text_input::TextInput;
use super::theme::Tokens;
use super::{Kind, Tone, act, badge, button, dialog, field};
use crate::controller::Controller;
use crate::i18n::t;
use gpui::{Entity, FontWeight, ImageFormat, SharedString, div, img, prelude::*, px, relative};
use std::sync::Arc;

pub fn page(ctl: &Entity<Controller>, c: &Controller, tk: &Tokens, username: &Entity<TextInput>, narrow: bool) -> gpui::Div {
    let s = &c.friends;
    let link = c.my_link();
    let me = c.settings.account.as_ref().map(|a| (a.user.name.clone(), a.user.username.clone()));

    let share = section(tk, t("friends.shareTitle"), Some(t("friends.shareBody"))).child(
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(12.))
            .child(
                div()
                    .flex_1()
                    .min_w(px(200.))
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(me.as_ref().map(|m| m.0.clone()).unwrap_or_default()))
                    .child(div().text_size(px(12.)).text_color(tk.muted).truncate().child(link.clone().unwrap_or_default())),
            )
            .when_some(link.clone(), |d, l| {
                d.child(button("friend-copy", t("friends.copyLink"), Kind::Outline, 30., tk, act(ctl, move |c| c.copy(&l)))).child(button("friend-qr", t("friends.showQr"), Kind::Outline, 30., tk, act(ctl, |c| c.friend_dialog(None, true))))
            }),
    );

    let add = {
        let (ctl, input) = (ctl.clone(), username.clone());
        move |_: &mut gpui::Window, cx: &mut gpui::App| {
            let text = input.read(cx).text();
            ctl.update(cx, |c, cx| {
                c.add_friend(&text);
                cx.notify();
            });
        }
    };
    let rows = s.sorted().into_iter().enumerate().map(|(i, f)| {
        let (id1, id2, id3) = (f.user_id.clone(), f.user_id.clone(), f.user_id.clone());
        let actions = if f.status == "incoming" {
            div()
                .flex()
                .gap(px(6.))
                .child(button(("friend-accept", i), t("friends.accept"), Kind::Primary, 28., tk, act(ctl, move |c| c.accept_friend(&id1))))
                .child(button(("friend-decline", i), t("friends.decline"), Kind::Link, 0., tk, act(ctl, move |c| c.remove_friend(&id2, false))))
        } else {
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .when(f.status == "outgoing", |d| d.child(badge(tk, t("friends.pending"), Tone::Neutral)))
                .child(button(("friend-remove", i), if f.status == "outgoing" { t("common.cancel") } else { t("friends.remove") }, Kind::Link, 0., tk, act(ctl, move |c| c.remove_friend(&id3, false))).text_color(tk.muted))
        };
        div()
            .flex()
            .items_center()
            .gap(px(12.))
            .py(px(10.))
            .when(i > 0, |d| d.border_t_1().border_color(tk.line))
            .child(div().flex_1().min_w_0().flex().flex_col().gap(px(2.)).child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(if f.name.is_empty() { f.username.clone() } else { f.name.clone() })).child(div().text_size(px(12.)).text_color(tk.muted).child(format!("@{}", f.username))))
            .when(f.has_voiceprint, |d| d.child(badge(tk, t("common.hasVoiceprint"), Tone::Good)))
            .child(actions)
    });
    let list = section(tk, t("friends.addTitle"), Some(t("friends.description")))
        .child(div().flex().gap(px(8.)).child(div().flex_1().child(field(tk, username.clone(), 36.))).child(button("friend-add", if s.busy { t("common.loading") } else { t("friends.add") }, Kind::Primary, 36., tk, add)))
        .child(match &s.list {
            None => div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading")),
            Some(l) if l.is_empty() => div().text_size(px(13.)).text_color(tk.muted).child(t("friends.none")),
            Some(_) => div().flex().flex_col().children(rows),
        })
        .child(div().text_size(px(12.)).text_color(tk.muted).line_height(relative(1.5)).child(t("friends.unfriendNote")));

    let pad = if narrow { 20. } else { 32. };
    let base = div().relative().size_full().child(
        div().id("friends-page").size_full().overflow_y_scroll().px(px(pad)).pt(px(24.)).pb(px(48.)).child(
            div().max_w(px(760.)).flex().flex_col().gap(px(16.)).child(div().text_size(px(22.)).font_weight(super::STRONG).child(t("nav.friends"))).child(share).child(list),
        ),
    );
    let close = || act(ctl, |c| c.friend_dialog(None, false));
    if s.qr_open {
        if let (Some(l), Some((_, u))) = (link, me) {
            let code = crate::friends::qr_png(&l, 8).map(|png| img(Arc::new(gpui::Image::from_bytes(ImageFormat::Png, png))).size(px(240.)).rounded(px(8.)));
            return base.child(dialog(
                tk,
                t("friends.qrTitle"),
                div().flex().flex_col().items_center().gap(px(12.)).children(code).child(div().font_weight(FontWeight::MEDIUM).child(format!("@{u}"))).child(div().text_size(px(13.)).text_color(tk.muted).text_center().child(t("friends.qrHint"))),
                360.,
                close(),
            ));
        }
    }
    if let Some(id) = s.confirm_remove.clone() {
        return base.child(dialog(
            tk,
            t("friends.remove"),
            div().flex().flex_col().gap(px(16.)).child(div().text_size(px(14.)).child(t("friends.confirmRemove"))).child(
                div()
                    .flex()
                    .justify_end()
                    .gap(px(8.))
                    .child(button("friend-keep", t("common.cancel"), Kind::Outline, 36., tk, close()))
                    .child(button(SharedString::from("friend-remove-go"), t("friends.remove"), Kind::Stop, 36., tk, act(ctl, move |c| c.remove_friend(&id, true)))),
            ),
            400.,
            close(),
        ));
    }
    base
}
