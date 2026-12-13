//! "Who spoke" on a meeting's report: what the post-meeting analysis found, and the corrections
//! (rename, keep the AI's guess, merge two speakers, save a voice to the library). The state lives
//! in `ReportPage::speakers`; the actions are on `Controller`.
use crate::report::POLL;
use mera_client::dto::{Identity, MeetingSpeaker, SpeakerAnalysis, Transcript, VoiceTarget};
use std::time::Instant;

/// Who the rename dialog says a speaker is.
#[derive(Debug, Clone, PartialEq)]
pub enum Pick {
    /// a name typed in
    Name,
    Me,
    User(String),
    Contact(String),
}

/// Where "save to the library" puts a voice.
#[derive(Debug, Clone, PartialEq)]
pub enum Target {
    New,
    Contact(String),
    Me,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SpeakerDialog {
    Rename(String),
    Merge(String),
    SaveVoice(String),
    DeleteAudio,
}

#[derive(Default)]
pub struct Speakers {
    /// None until it loads
    pub analysis: Option<SpeakerAnalysis>,
    pub next_poll: Option<Instant>,
    pub dialog: Option<SpeakerDialog>,
    pub pick: Option<Pick>,
    pub target: Option<Target>,
    pub merge_into: Option<String>,
    pub consent: bool,
    /// teammates and friends (user id, name), and the library's contacts (id, name)
    pub people: Vec<(String, String)>,
    pub contacts: Vec<(String, String)>,
    /// text for the dialog's fields (name, role), taken by the view when the dialog opens
    pub fill: Option<(String, String)>,
    /// the clip playing: (speaker, which clip)
    pub playing: Option<(String, usize)>,
    pub busy: bool,
}

/// How a speaker came to have their name.
#[derive(Debug, Clone, PartialEq)]
pub struct Info {
    pub name: String,
    pub key: String,
    pub source: Option<String>,
    pub score: Option<f64>,
    pub is_self: bool,
    pub role: Option<String>,
}

/// The saved assignment for `label`, else what the transcript shows for it.
pub fn info(label: &str, t: &Transcript) -> Info {
    if let Some(a) = t.speakers.iter().find(|s| s.speaker_label == label) {
        let source = serde_json::to_value(&a.source).ok().and_then(|v| v.as_str().map(str::to_owned));
        return Info { name: a.display_name.clone(), key: a.speaker_key.clone(), source, score: a.score, is_self: a.is_self, role: a.role.clone() };
    }
    match t.segments.iter().find(|s| s.speaker_label.as_deref() == Some(label)) {
        Some(s) => Info { name: s.speaker_name.clone(), key: s.speaker_key.clone(), source: None, score: None, is_self: s.is_self, role: None },
        None => Info { name: label.to_owned(), key: format!("spk:{label}"), source: None, score: None, is_self: false, role: None },
    }
}

/// A placeholder name ("Unknown 2", "講者 3") is not worth offering as the contact's name.
pub fn is_placeholder(name: &str) -> bool {
    ["未知 ", "Unknown ", "講者 ", "Speaker "].iter().any(|p| name.starts_with(p))
}

/// The name to offer when saving a voice: the AI's guess, else the current name unless it is a placeholder.
pub fn suggested_name(current: &str, guess: Option<&str>) -> String {
    match guess {
        Some(g) if !g.trim().is_empty() => g.to_owned(),
        _ if is_placeholder(current) => String::new(),
        _ => current.to_owned(),
    }
}

/// What the rename dialog sends, or None while it cannot be saved (no name typed).
pub fn identity(pick: &Pick, name: &str, me: Option<&str>) -> Option<Identity> {
    match pick {
        Pick::Name => (!name.trim().is_empty()).then(|| Identity::Name(name.trim().to_owned())),
        Pick::Me => me.map(|m| Identity::User(m.to_owned())),
        Pick::User(u) => Some(Identity::User(u.clone())),
        Pick::Contact(c) => Some(Identity::Contact(c.clone())),
    }
}

/// What "save" sends, or None while it cannot (no name, or someone else's voice without their consent).
pub fn voice_target(target: &Target, name: &str, consent: bool) -> Option<VoiceTarget> {
    match target {
        Target::Me => Some(VoiceTarget::Me),
        _ if !consent => None,
        Target::New => (!name.trim().is_empty()).then(|| VoiceTarget::NewContact(name.trim().to_owned())),
        Target::Contact(c) => Some(VoiceTarget::Contact(c.clone())),
    }
}

impl Speakers {
    /// A new look at the analysis; keeps looking while it runs. True when a run just finished
    /// (the names in the transcript may have changed).
    pub fn set_analysis(&mut self, a: SpeakerAnalysis) -> bool {
        let was_running = self.analysis.as_ref().is_some_and(|a| a.running);
        self.next_poll = a.running.then(|| Instant::now() + POLL);
        let finished = was_running && !a.running;
        self.analysis = Some(a);
        finished
    }

    pub fn poll_due(&mut self, now: Instant) -> bool {
        match self.next_poll {
            Some(at) if now >= at => {
                self.next_poll = None;
                true
            }
            _ => false,
        }
    }

    pub fn running(&self) -> bool {
        self.analysis.as_ref().is_some_and(|a| a.running)
    }

    pub fn speaker(&self, label: &str) -> Option<&MeetingSpeaker> {
        self.analysis.as_ref()?.speakers.iter().find(|s| s.speaker_label == label)
    }

    /// The other speakers, the ones `label` can be merged into.
    pub fn others(&self, label: &str) -> Vec<String> {
        self.analysis.as_ref().map(|a| a.speakers.iter().filter(|s| s.speaker_label != label).map(|s| s.speaker_label.clone()).collect()).unwrap_or_default()
    }

    pub fn open(&mut self, d: SpeakerDialog, t: &Transcript) {
        self.consent = false;
        self.fill = None;
        match &d {
            SpeakerDialog::Rename(l) => {
                let i = info(l, t);
                self.pick = Some(Pick::Name);
                self.fill = Some((i.name, i.role.unwrap_or_default()));
            }
            SpeakerDialog::Merge(l) => self.merge_into = self.others(l).into_iter().next(),
            SpeakerDialog::SaveVoice(l) => {
                self.target = Some(Target::New);
                let guess = self.speaker(l).and_then(|s| s.guess.as_ref()).and_then(|g| g.name.clone());
                self.fill = Some((suggested_name(&info(l, t).name, guess.as_deref()), String::new()));
            }
            SpeakerDialog::DeleteAudio => {}
        }
        self.dialog = Some(d);
    }

    pub fn close(&mut self) {
        self.dialog = None;
        self.busy = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mera_client::dto::Guess;
    use mera_protocol::{Segment, SpeakerAssignment, SpeakerSource};

    fn transcript() -> Transcript {
        Transcript {
            segments: vec![
                Segment { id: "s1".into(), speaker_label: Some("1".into()), speaker_name: "講者 1".into(), speaker_key: "spk:1".into(), ..Default::default() },
                Segment { id: "s2".into(), speaker_label: Some("2".into()), speaker_name: "講者 2".into(), speaker_key: "spk:2".into(), ..Default::default() },
            ],
            speakers: vec![SpeakerAssignment {
                speaker_label: "2".into(),
                speaker_key: "contact:c1".into(),
                display_name: "林思妤".into(),
                user_id: None,
                contact_id: Some("c1".into()),
                is_self: false,
                role: Some("PM".into()),
                source: SpeakerSource::AiGuess,
                score: Some(0.7),
            }],
            cards: vec![],
        }
    }

    fn analysis(running: bool) -> SpeakerAnalysis {
        let sp = |l: &str, guess: Option<&str>| MeetingSpeaker { speaker_label: l.into(), guess: guess.map(|g| Guess { name: Some(g.into()), confidence: 0.8, ..Default::default() }), has_embedding: true, ..Default::default() };
        SpeakerAnalysis { speakers: vec![sp("1", Some("王大明")), sp("2", None), sp("3", None)], running }
    }

    #[test]
    fn a_speaker_reads_as_assigned_else_as_the_transcript_shows() {
        let t = transcript();
        let two = info("2", &t);
        assert_eq!((two.name.as_str(), two.source.as_deref(), two.role.as_deref()), ("林思妤", Some("ai-guess"), Some("PM")));
        assert_eq!(info("1", &t).name, "講者 1");
        assert_eq!(info("1", &t).source, None);
        assert_eq!(info("9", &t).key, "spk:9");
    }

    #[test]
    fn saving_a_voice_offers_the_guess_and_never_a_placeholder() {
        assert_eq!(suggested_name("講者 3", Some("王大明")), "王大明");
        assert_eq!(suggested_name("Unknown 2", None), "");
        assert_eq!(suggested_name("林思妤", None), "林思妤");
        assert_eq!(suggested_name("林思妤", Some("  ")), "林思妤");
        // and the dialog opens with it
        let mut s = Speakers::default();
        s.set_analysis(analysis(false));
        s.open(SpeakerDialog::SaveVoice("1".into()), &transcript());
        assert_eq!(s.fill.as_ref().unwrap().0, "王大明");
        assert_eq!(s.target, Some(Target::New));
        assert!(!s.consent, "consent starts unticked every time");
    }

    #[test]
    fn someone_elses_voice_needs_their_consent_and_a_name() {
        assert_eq!(voice_target(&Target::New, "王大明", false), None);
        assert_eq!(voice_target(&Target::New, "  ", true), None);
        assert_eq!(voice_target(&Target::New, " 王大明 ", true), Some(VoiceTarget::NewContact("王大明".into())));
        assert_eq!(voice_target(&Target::Contact("c1".into()), "", true), Some(VoiceTarget::Contact("c1".into())));
        assert_eq!(voice_target(&Target::Contact("c1".into()), "", false), None);
        // your own voice needs no consent
        assert_eq!(voice_target(&Target::Me, "", false), Some(VoiceTarget::Me));
    }

    #[test]
    fn renaming_sends_a_name_a_person_or_a_contact() {
        assert_eq!(identity(&Pick::Name, " 阿明 ", None), Some(Identity::Name("阿明".into())));
        assert_eq!(identity(&Pick::Name, "", None), None);
        assert_eq!(identity(&Pick::Me, "", Some("u1")), Some(Identity::User("u1".into())));
        assert_eq!(identity(&Pick::Me, "", None), None, "not until we know who you are");
        assert_eq!(identity(&Pick::Contact("c1".into()), "", None), Some(Identity::Contact("c1".into())));
        let mut s = Speakers::default();
        s.open(SpeakerDialog::Rename("2".into()), &transcript());
        assert_eq!(s.fill, Some(("林思妤".into(), "PM".into())));
        assert_eq!(s.pick, Some(Pick::Name));
    }

    #[test]
    fn merge_offers_the_other_speakers() {
        let mut s = Speakers::default();
        s.set_analysis(analysis(false));
        assert_eq!(s.others("2"), vec!["1".to_owned(), "3".to_owned()]);
        s.open(SpeakerDialog::Merge("1".into()), &transcript());
        assert_eq!(s.merge_into.as_deref(), Some("2"));
    }

    #[test]
    fn the_analysis_is_watched_until_it_finishes() {
        let mut s = Speakers::default();
        assert!(!s.set_analysis(analysis(true)));
        assert!(s.next_poll.is_some());
        assert!(!s.poll_due(Instant::now()), "not yet");
        assert!(s.poll_due(Instant::now() + POLL));
        assert!(s.next_poll.is_none(), "one look at a time");
        assert!(s.set_analysis(analysis(false)), "finishing says so, to reload the names");
        assert!(s.next_poll.is_none());
        assert!(!s.set_analysis(analysis(false)));
    }
}
