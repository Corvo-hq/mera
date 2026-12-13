//! "Who spoke" on the report's speakers tab, and its dialogs: who is this, merge, save to the
//! voiceprint library (with the consent box), delete the recording.
use super::report::{Inputs, date_time};
use super::theme::{Tokens, fmt_duration};
use super::{Kind, Tone, act, badge, button, checkbox, chip, dialog, field, heading};
use crate::controller::Controller;
use crate::i18n::{t, tf};
use crate::report::ReportPage;
use crate::speakers::{Pick, SpeakerDialog, Target, info};
use gpui::{Entity, FontWeight, SharedString, div, prelude::*, px, relative};

/// How a speaker got their name, as a badge (none for "Unknown n": the name says it).
fn source_badge(tk: &Tokens, source: Option<&str>, score: Option<f64>, is_self: bool) -> Option<gpui::Div> {
    let pct = || ((score.unwrap_or(0.0) * 100.0).round() as i64).to_string();
    Some(match source {
        _ if is_self && source != Some("ai-guess") => badge(tk, t("common.me"), Tone::Good),
        Some("voiceprint") => badge(tk, tf("speakerPanel.byVoice", &[("pct", &pct())]), Tone::Good),
        Some("ai-guess") => badge(tk, tf("speakerPanel.byAi", &[("pct", &pct())]), Tone::Warn),
        Some("manual") => badge(tk, t("speakerPanel.byYou"), Tone::Info),
        _ => return None,
    })
}

pub fn panel(ctl: &Entity<Controller>, p: &ReportPage, tk: &Tokens) -> Option<gpui::Div> {
    let m = p.meeting.as_ref()?;
    let s = &p.speakers;
    let list = s.analysis.as_ref().map(|a| a.speakers.clone());
    if m.analysis.status == "none" && list.as_ref().is_none_or(|l| l.is_empty()) {
        return Some(div().p(px(14.)).rounded(px(8.)).bg(tk.soft).text_size(px(13.)).text_color(tk.muted).child(t("speakerPanel.none")));
    }
    let can_edit = m.can_edit;
    let has_audio = matches!(m.audio.state.as_str(), "kept" | "recording");
    let running = s.running() || m.analysis.status == "running";
    let audio_note = match m.audio.state.as_str() {
        "kept" => Some(match &m.audio.expires_at {
            Some(e) => tf("speakerPanel.audioUntil", &[("date", &date_time(e))]),
            None => t("speakerPanel.audioKept"),
        }),
        "deleted" => Some(t("speakerPanel.audioDeletedState")),
        _ => None,
    };
    let head = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(10.))
        .child(heading(tk, t("speakerPanel.title")))
        .when(running, |d| d.child(badge(tk, t("speakerPanel.running"), Tone::Warn)))
        .when(!running && m.analysis.status == "failed", |d| {
            let key = if m.analysis.error.as_deref() == Some("NO_AUDIO") { "speakerPanel.failed.noAudio" } else { "speakerPanel.failed.other" };
            d.child(badge(tk, t(key), Tone::Bad))
        })
        .child(div().flex_1())
        .children(audio_note.map(|n| div().text_size(px(12.)).text_color(tk.muted).child(n)))
        .when(can_edit && has_audio, |d| {
            d.child(button("reanalyze", t("speakerPanel.reanalyze"), Kind::Link, 0., tk, act(ctl, move |c| if !running { c.reanalyze() })).when(running, |b| b.opacity(0.5)))
                .child(button("delete-audio", t("speakerPanel.deleteAudio"), Kind::Link, 0., tk, act(ctl, |c| c.speaker_dialog(Some(SpeakerDialog::DeleteAudio)))).text_color(tk.bad))
        });

    let Some(list) = list else {
        return Some(div().flex().flex_col().gap(px(12.)).child(head).child(div().text_size(px(13.)).text_color(tk.muted).child(t("common.loading"))));
    };
    let several = list.len() > 1;
    let cards = list.into_iter().enumerate().map(|(i, sp)| {
        let who = info(&sp.speaker_label, &p.transcript);
        let label = sp.speaker_label.clone();
        let mut card = div()
            .id(("speaker-card", i))
            .w(px(340.))
            .flex_grow(1.)
            .p(px(14.))
            .rounded(px(8.))
            .border_1()
            .border_color(tk.line)
            .flex()
            .flex_col()
            .gap(px(10.))
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(div().mt(px(5.)).size(px(10.)).rounded_full().flex_none().bg(if who.is_self { tk.ink } else { tk.speaker(&who.key).into() }))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(div().flex().flex_wrap().items_center().gap(px(6.)).child(div().font_weight(FontWeight::MEDIUM).child(who.name.clone())).children(source_badge(tk, who.source.as_deref(), who.score, who.is_self)))
                            .child(div().text_size(px(12.)).text_color(tk.muted).child(format!("{} · {}", fmt_duration(sp.talk_ms), tf("speakerPanel.turns", &[("n", &sp.turns.to_string())])))),
                    )
                    .when(can_edit, |d| {
                        let l = label.clone();
                        d.child(button(("rename", i), t("speakerPanel.rename"), Kind::Link, 0., tk, act(ctl, move |c| c.speaker_dialog(Some(SpeakerDialog::Rename(l.clone()))))))
                    }),
            );
        if has_audio && !sp.clips.is_empty() {
            card = card.child(div().flex().flex_wrap().gap(px(6.)).children(sp.clips.iter().enumerate().map(|(j, clip)| {
                let playing = s.playing.as_ref().is_some_and(|(l, k)| *l == label && *k == j);
                let l = label.clone();
                chip(SharedString::from(format!("clip-{i}-{j}")), format!("{} {}", if playing { "■" } else { "▶" }, fmt_duration(clip.start_ms)), playing, tk, act(ctl, move |c| c.play_clip(&l, j)))
            })));
        }
        let shows_guess = !matches!(who.source.as_deref(), Some("manual") | Some("voiceprint"));
        if let (Some(g), true) = (&sp.guess, shows_guess) {
            let title = match &g.name {
                Some(n) => tf("speakerPanel.guess", &[("name", n), ("pct", &((g.confidence * 100.0).round() as i64).to_string())]),
                None => t("speakerPanel.noGuess"),
            };
            card = card.child(
                div()
                    .p(px(10.))
                    .rounded(px(6.))
                    .bg(tk.soft)
                    .text_size(px(12.))
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .child(div().font_weight(FontWeight::MEDIUM).child(format!("✦ {title}")))
                    .children(g.evidence.iter().map(|e| div().text_color(tk.muted).line_height(relative(1.5)).child(format!("{} 「{}」", fmt_duration(e.at_ms), e.quote)))),
            );
        }
        if can_edit {
            let (l1, l2, l3) = (label.clone(), label.clone(), label.clone());
            let can_save = sp.has_embedding;
            card = card.child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(px(6.))
                    .when(who.source.as_deref() == Some("ai-guess"), |d| d.child(button(("confirm", i), t("speakerPanel.confirm"), Kind::Outline, 30., tk, act(ctl, move |c| c.confirm_guess(&l1)))))
                    .when(m.is_owner, |d| {
                        d.child(
                            button(("save-voice", i), if can_save { t("speakerPanel.saveVoice") } else { format!("{} · {}", t("speakerPanel.saveVoice"), t("speakerPanel.tooLittle")) }, Kind::Outline, 30., tk, act(ctl, move |c| if can_save { c.speaker_dialog(Some(SpeakerDialog::SaveVoice(l2.clone()))) }))
                                .when(!can_save, |b| b.opacity(0.5)),
                        )
                    })
                    .when(several, |d| d.child(button(("merge", i), t("speakerPanel.merge"), Kind::Link, 30., tk, act(ctl, move |c| c.speaker_dialog(Some(SpeakerDialog::Merge(l3.clone()))))))),
            );
        }
        card
    });
    Some(div().flex().flex_col().gap(px(12.)).max_w(px(760.)).child(head).child(div().flex().flex_wrap().gap(px(12.)).children(cards)))
}

/// A choice in a dialog's list: one at a time, like a radio button.
fn options(items: Vec<gpui::Stateful<gpui::Div>>) -> gpui::Div {
    div().flex().flex_wrap().gap(px(6.)).children(items)
}

fn label(tk: &Tokens, text: String) -> gpui::Div {
    div().text_size(px(12.)).text_color(tk.muted).child(text)
}

fn actions(ctl: &Entity<Controller>, tk: &Tokens, busy: bool, save_label: String, kind: Kind, enabled: bool, on_save: impl Fn(&mut gpui::Window, &mut gpui::App) + 'static) -> gpui::Div {
    div()
        .flex()
        .justify_end()
        .gap(px(8.))
        .pt(px(4.))
        .child(button("spk-cancel", t("common.cancel"), Kind::Outline, 36., tk, act(ctl, |c| c.speaker_dialog(None))))
        .child(button("spk-save", if busy { t("common.loading") } else { save_label }, kind, 36., tk, on_save).when(!enabled || busy, |b| b.opacity(0.5)))
}

pub fn dialogs(ctl: &Entity<Controller>, p: &ReportPage, tk: &Tokens, inputs: &Inputs) -> Option<gpui::Stateful<gpui::Div>> {
    let s = &p.speakers;
    let close = act(ctl, |c| c.speaker_dialog(None));
    Some(match s.dialog.clone()? {
        SpeakerDialog::Rename(_) => {
            let pick = s.pick.clone().unwrap_or(Pick::Name);
            let mut choices = vec![
                chip("who-name", t("speakers.typeName"), pick == Pick::Name, tk, act(ctl, |c| c.speaker_pick(Pick::Name))),
                chip("who-me", t("common.me"), pick == Pick::Me, tk, act(ctl, |c| c.speaker_pick(Pick::Me))),
            ];
            for (i, (id, name)) in s.people.iter().enumerate() {
                let id2 = id.clone();
                choices.push(chip(("who-user", i), name.clone(), pick == Pick::User(id.clone()), tk, act(ctl, move |c| c.speaker_pick(Pick::User(id2.clone())))));
            }
            let contacts: Vec<_> = s
                .contacts
                .iter()
                .enumerate()
                .map(|(i, (id, name))| {
                    let id2 = id.clone();
                    chip(("who-contact", i), name.clone(), pick == Pick::Contact(id.clone()), tk, act(ctl, move |c| c.speaker_pick(Pick::Contact(id2.clone()))))
                })
                .collect();
            let (ctl2, name_in, role_in) = (ctl.clone(), inputs.name.clone(), inputs.role.clone());
            dialog(
                tk,
                t("speakers.relabelTitle"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(12.)).text_color(tk.muted).child(t("speakers.relabelHint")))
                    .child(label(tk, t("speakers.who")))
                    .child(options(choices))
                    .when(!contacts.is_empty(), |d| d.child(label(tk, t("library.contacts"))).child(options(contacts)))
                    .when(pick == Pick::Name, |d| d.child(label(tk, t("speakers.name"))).child(field(tk, inputs.name.clone(), 36.)))
                    .child(label(tk, t("speakers.role")))
                    .child(field(tk, inputs.role.clone(), 36.))
                    .child(actions(ctl, tk, s.busy, t("common.save"), Kind::Primary, true, move |_, cx| {
                        let (n, r) = (name_in.read(cx).text(), role_in.read(cx).text());
                        ctl2.update(cx, |c, cx| {
                            c.rename_speaker(&n, &r);
                            cx.notify();
                        });
                    })),
                460.,
                close,
            )
        }
        SpeakerDialog::Merge(from) => {
            let into = s.merge_into.clone();
            let from_name = info(&from, &p.transcript).name;
            let choices = s
                .others(&from)
                .into_iter()
                .enumerate()
                .map(|(i, l)| {
                    let l2 = l.clone();
                    chip(("merge-into", i), info(&l, &p.transcript).name, into.as_deref() == Some(&l), tk, act(ctl, move |c| c.merge_into(&l2)))
                })
                .collect();
            dialog(
                tk,
                tf("speakerPanel.mergeTitle", &[("name", &from_name)]),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(12.)).text_color(tk.muted).line_height(relative(1.5)).child(t("speakerPanel.mergeHint")))
                    .child(label(tk, t("speakerPanel.mergeInto")))
                    .child(options(choices))
                    .child(actions(ctl, tk, s.busy, t("speakerPanel.merge"), Kind::Primary, into.is_some(), act(ctl, |c| c.merge_speakers()))),
                420.,
                close,
            )
        }
        SpeakerDialog::SaveVoice(_) => {
            let target = s.target.clone().unwrap_or(Target::New);
            let mut choices = vec![chip("save-new", t("speakerPanel.newContact"), target == Target::New, tk, act(ctl, |c| c.voice_target(Target::New)))];
            for (i, (id, name)) in s.contacts.iter().enumerate() {
                let id2 = id.clone();
                choices.push(chip(("save-contact", i), tf("speakerPanel.addTo", &[("name", name)]), target == Target::Contact(id.clone()), tk, act(ctl, move |c| c.voice_target(Target::Contact(id2.clone())))));
            }
            choices.push(chip("save-me", t("speakerPanel.asMe"), target == Target::Me, tk, act(ctl, |c| c.voice_target(Target::Me))));
            let is_me = target == Target::Me;
            let (ctl2, name_in) = (ctl.clone(), inputs.name.clone());
            dialog(
                tk,
                t("speakerPanel.saveTitle"),
                div()
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(div().text_size(px(12.)).text_color(tk.muted).line_height(relative(1.5)).child(t("speakerPanel.saveHint")))
                    .child(label(tk, t("speakerPanel.saveAs")))
                    .child(options(choices))
                    .when(target == Target::New, |d| d.child(label(tk, t("speakers.name"))).child(field(tk, inputs.name.clone(), 36.)))
                    .when(!is_me, |d| d.child(checkbox("consent", s.consent, t("speakerPanel.consent"), tk, false, act(ctl, |c| c.toggle_consent()))))
                    .child(actions(ctl, tk, s.busy, t("speakerPanel.save"), Kind::Primary, is_me || s.consent, move |_, cx| {
                        let n = name_in.read(cx).text();
                        ctl2.update(cx, |c, cx| {
                            c.save_voice(&n);
                            cx.notify();
                        });
                    })),
                460.,
                close,
            )
        }
        SpeakerDialog::DeleteAudio => dialog(
            tk,
            t("speakerPanel.deleteAudio"),
            div()
                .flex()
                .flex_col()
                .gap(px(16.))
                .child(div().text_size(px(14.)).line_height(relative(1.6)).child(t("speakerPanel.deleteAudioConfirm")))
                .child(actions(ctl, tk, false, t("speakerPanel.deleteAudio"), Kind::Stop, true, act(ctl, |c| c.delete_audio()))),
            420.,
            close,
        ),
    })
}
