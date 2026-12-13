//! What the caption window shows: the last lines with who said them. Same rules as the web app's
//! floating captions (apps/web/src/components/livePip.ts): voices nobody has matched yet are
//! "Unknown N", numbered by when they first spoke, and keep their number when another voice is named.
use mera_protocol::{Segment, SpeakerAssignment, SpeakerSource};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct CaptionLine {
    pub id: String,
    /// the live session's label for the voice (what naming it needs)
    pub label: String,
    /// stable key for the speaker's colour
    pub key: String,
    pub name: String,
    pub unknown: bool,
    pub is_self: bool,
    pub text: String,
    pub translation: Option<String>,
    pub is_final: bool,
}

/// Keeps the meeting's lines (interim lines are replaced by their final version) and speakers.
#[derive(Debug, Default, Clone)]
pub struct Captions {
    segments: Vec<Segment>,
    speakers: Vec<SpeakerAssignment>,
}

impl Captions {
    pub fn upsert(&mut self, seg: Segment) {
        match self.segments.iter_mut().find(|s| s.id == seg.id) {
            Some(s) => *s = seg,
            None => self.segments.push(seg),
        }
    }
    pub fn set_translation(&mut self, segment_id: &str, translation: String) {
        if let Some(s) = self.segments.iter_mut().find(|s| s.id == segment_id) {
            s.translation = Some(translation);
        }
    }
    pub fn set_speakers(&mut self, speakers: Vec<SpeakerAssignment>) {
        self.speakers = speakers;
    }
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// The last `max` lines, oldest first. `unknown` makes the "Unknown N" label.
    pub fn view(&self, max: usize, unknown: impl Fn(usize) -> String) -> Vec<CaptionLine> {
        let by_label: HashMap<&str, &SpeakerAssignment> = self.speakers.iter().map(|s| (s.speaker_label.as_str(), s)).collect();
        let mut order: HashMap<String, usize> = HashMap::new();
        let mut segs: Vec<&Segment> = self.segments.iter().filter(|s| !s.text.trim().is_empty()).collect();
        segs.sort_by(|a, b| a.start_ms.total_cmp(&b.start_ms).then(a.seq.cmp(&b.seq)));
        let lines: Vec<CaptionLine> = segs
            .into_iter()
            .map(|s| {
                let label = s.speaker_label.clone().unwrap_or_else(|| "?".into());
                let a = by_label.get(label.as_str()).copied();
                let is_self = a.map_or(s.is_self, |a| a.is_self);
                if !is_self && !order.contains_key(&label) {
                    let n = order.len() + 1;
                    order.insert(label.clone(), n);
                }
                let known = match a {
                    Some(a) => a.is_self || a.user_id.is_some() || a.contact_id.is_some() || matches!(a.source, SpeakerSource::Manual | SpeakerSource::Voiceprint),
                    None => is_self,
                };
                let (key, name) = if known {
                    (a.map_or(s.speaker_key.clone(), |a| a.speaker_key.clone()), a.map_or(s.speaker_name.clone(), |a| a.display_name.clone()))
                } else {
                    (format!("spk:{label}"), unknown(order[&label]))
                };
                CaptionLine { id: s.id.clone(), label, key, name, unknown: !known, is_self, text: s.text.clone(), translation: s.translation.clone(), is_final: s.is_final }
            })
            .collect();
        let skip = lines.len().saturating_sub(max);
        lines.into_iter().skip(skip).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(id: &str, label: &str, text: &str, start: f64) -> Segment {
        Segment {
            id: id.into(),
            seq: start as i64,
            speaker_label: Some(label.into()),
            speaker_key: format!("spk:{label}"),
            speaker_name: format!("講者 {label}"),
            is_self: false,
            text: text.into(),
            lang: None,
            translation: None,
            start_ms: start,
            end_ms: start + 1000.0,
            is_final: true,
        }
    }
    fn me() -> SpeakerAssignment {
        SpeakerAssignment { speaker_label: "2".into(), speaker_key: "user:me".into(), display_name: "Yuan".into(), user_id: Some("me".into()), contact_id: None, is_self: true, role: None, source: SpeakerSource::Voiceprint, score: Some(0.8) }
    }
    fn unk(n: usize) -> String {
        format!("未知 {n}")
    }
    fn names(c: &Captions) -> Vec<String> {
        c.view(10, unk).into_iter().map(|l| l.name).collect()
    }

    #[test]
    fn names_known_voices_and_numbers_the_rest_by_first_speech() {
        let mut c = Captions::default();
        for s in [seg("a", "3", "大家好", 0.0), seg("b", "2", "早安", 1000.0), seg("c", "1", "開始", 2000.0), seg("d", "3", "報告", 3000.0)] {
            c.upsert(s);
        }
        c.set_speakers(vec![me()]);
        assert_eq!(names(&c), ["未知 1", "Yuan", "未知 2", "未知 1"]);
    }

    #[test]
    fn naming_one_voice_does_not_renumber_the_others() {
        let mut c = Captions::default();
        c.upsert(seg("a", "1", "hi", 0.0));
        c.upsert(seg("b", "3", "hello", 1000.0));
        assert_eq!(names(&c), ["未知 1", "未知 2"]);
        c.set_speakers(vec![SpeakerAssignment { speaker_label: "1".into(), speaker_key: "spk:1".into(), display_name: "陳志明".into(), user_id: None, contact_id: None, is_self: false, role: None, source: SpeakerSource::Manual, score: None }]);
        assert_eq!(names(&c), ["陳志明", "未知 2"]);
    }

    #[test]
    fn an_interim_line_is_replaced_by_its_final_version_and_translations_attach() {
        let mut c = Captions::default();
        let mut s = seg("a", "1", "大家", 0.0);
        s.is_final = false;
        c.upsert(s);
        c.upsert(seg("a", "1", "大家好", 0.0));
        c.set_translation("a", "Hello everyone".into());
        let v = c.view(10, unk);
        assert_eq!(v.len(), 1);
        assert!(v[0].is_final);
        assert_eq!((v[0].text.as_str(), v[0].translation.as_deref()), ("大家好", Some("Hello everyone")));
    }

    #[test]
    fn keeps_the_last_lines_in_time_order() {
        let mut c = Captions::default();
        c.upsert(seg("late", "1", "second", 2000.0));
        c.upsert(seg("early", "1", "first", 1000.0));
        c.upsert(seg("x", "1", "third", 3000.0));
        let v: Vec<String> = c.view(2, unk).into_iter().map(|l| l.text).collect();
        assert_eq!(v, ["second", "third"]);
    }
}
