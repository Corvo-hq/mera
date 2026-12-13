//! Recognition: your voiceprints, the voiceprint library, the post-meeting analysis settings, and the
//! flow that records your voiceprint (pick a language, read three passages with the reading guide,
//! build). The state lives here; the actions are on `Controller`.
use mera_client::dto::{AnalysisSettings, LibraryEntry, Voiceprints};
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Voiced seconds a passage needs before it counts.
pub const MIN_SECONDS: f64 = 5.0;
/// "Keep going" shows after this much quiet while recording.
pub const QUIET: Duration = Duration::from_millis(3500);
/// A frame this loud counts as speech.
pub const VOICED: f32 = 0.02;
/// Once the whole passage is heard, move on after this.
pub const SETTLE: Duration = Duration::from_millis(700);
pub const LEVELS: usize = 48;

#[derive(Debug, Clone, PartialEq)]
pub enum RecognitionDialog {
    DeleteVoiceprint(String),
    RenameContact(String),
    DeleteContact(String),
    DeleteSample(String),
}

#[derive(Default)]
pub struct Recognition {
    pub voiceprints: Option<Voiceprints>,
    pub library: Option<Vec<LibraryEntry>>,
    pub analysis: Option<AnalysisSettings>,
    pub dialog: Option<RecognitionDialog>,
    /// text for the contact name field, taken by the view when the dialog opens
    pub fill: Option<String>,
    pub busy: bool,
}

impl Recognition {
    pub fn contacts(&self) -> Vec<&LibraryEntry> {
        self.library.iter().flatten().filter(|e| e.kind == "contact").collect()
    }
    pub fn contact(&self, id: &str) -> Option<&LibraryEntry> {
        self.contacts().into_iter().find(|c| c.id == id)
    }
    /// Another voiceprint can be added (the server keeps at most `max`).
    pub fn can_add(&self) -> bool {
        self.voiceprints.as_ref().is_some_and(|v| (v.voiceprints.len() as u32) < v.max.max(1))
    }
    pub fn open(&mut self, d: Option<RecognitionDialog>) {
        self.busy = false;
        if let Some(RecognitionDialog::RenameContact(id)) = &d {
            self.fill = self.contact(id).map(|c| c.name.clone());
        }
        self.dialog = d;
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Step {
    Language,
    Passage(usize),
    Build,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mic {
    Idle,
    Recording,
    Paused,
}

/// One passage, read.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Take {
    pub samples: Vec<i16>,
    /// how many of them were speech
    pub voiced_samples: usize,
}

impl Take {
    /// Seconds of speech.
    pub fn voiced(&self) -> f64 {
        self.voiced_samples as f64 / 16000.0
    }
    pub fn seconds(&self) -> f64 {
        self.samples.len() as f64 / 16000.0
    }
}

/// Recording your voiceprint.
pub struct Enroll {
    pub step: Step,
    pub language: Option<String>,
    /// replace this voiceprint (re-recording one)
    pub replace: Option<String>,
    /// the three passages of the chosen language
    pub passages: Vec<String>,
    pub all_passages: Option<mera_client::dto::Passages>,
    pub takes: [Option<Take>; 3],
    pub mic: Mic,
    /// the passage being read
    pub current: Take,
    /// tokens of the passage lit so far
    pub pointer: usize,
    pub levels: VecDeque<f32>,
    pub last_voice: Option<Instant>,
    /// the whole passage was heard at this moment (moves on after SETTLE)
    pub heard_all: Option<Instant>,
    pub error: Option<String>,
    pub before_open: bool,
    pub building: bool,
    /// the guide follows speaking time rather than recognition
    pub simulated: bool,
}

impl Enroll {
    pub fn new(language: Option<String>, replace: Option<String>) -> Self {
        Self {
            step: Step::Language,
            language,
            replace,
            passages: vec![],
            all_passages: None,
            takes: [None, None, None],
            mic: Mic::Idle,
            current: Take::default(),
            pointer: 0,
            levels: VecDeque::from(vec![0.0; LEVELS]),
            last_voice: None,
            heard_all: None,
            error: None,
            before_open: false,
            building: false,
            simulated: true,
        }
    }

    pub fn index(&self) -> Option<usize> {
        match self.step {
            Step::Passage(i) => Some(i),
            _ => None,
        }
    }
    pub fn tokens(&self) -> Vec<Token> {
        let lang = self.language.as_deref().unwrap_or("zh-TW");
        self.index().and_then(|i| self.passages.get(i)).map(|p| tokenize(p, lang)).unwrap_or_default()
    }
    /// The index of the passage's last token that has to be heard.
    pub fn last_match(&self) -> usize {
        self.tokens().iter().rposition(|t| !t.matches.is_empty()).unwrap_or(0)
    }
    /// 0–1: how much of the passage has been read.
    pub fn progress(&self) -> f32 {
        (self.pointer as f32 / (self.last_match() + 1) as f32).min(1.0)
    }

    /// Show a passage: one already read starts lit, ready to move on.
    pub fn show(&mut self, step: Step) {
        self.step = step;
        self.mic = Mic::Idle;
        self.error = None;
        self.heard_all = None;
        self.current = Take::default();
        self.levels = VecDeque::from(vec![0.0; LEVELS]);
        self.pointer = match step {
            Step::Passage(i) if self.takes[i].is_some() => self.tokens().len(),
            _ => 0,
        };
    }

    /// The step before this one.
    pub fn back(&self) -> Option<Step> {
        match self.step {
            Step::Passage(0) => Some(Step::Language),
            Step::Passage(i) => Some(Step::Passage(i - 1)),
            Step::Build => Some(Step::Passage(2)),
            _ => None,
        }
    }

    /// Start reading (from the top) or carry on after a pause.
    pub fn begin(&mut self) {
        if self.mic == Mic::Idle {
            self.current = Take::default();
            self.pointer = 0;
            self.heard_all = None;
        }
        self.error = None;
        self.last_voice = Some(Instant::now());
        self.mic = Mic::Recording;
    }

    /// A captured frame while reading.
    pub fn frame(&mut self, frame: &[i16], now: Instant) {
        if self.mic != Mic::Recording {
            return;
        }
        let level = mera_audio::rms(frame);
        self.levels.pop_front();
        self.levels.push_back(level);
        if level > VOICED {
            self.current.voiced_samples += frame.len();
            self.last_voice = Some(now);
        }
        self.current.samples.extend_from_slice(frame);
    }

    /// What the guide has heard: the highlight only moves forward.
    pub fn heard(&mut self, text: &str, now: Instant) {
        if self.mic != Mic::Recording {
            return;
        }
        let lang = self.language.as_deref().unwrap_or("zh-TW").to_owned();
        let p = advance_pointer(&self.tokens(), text, &lang);
        self.pointer = self.pointer.max(p);
        if self.pointer > self.last_match() && self.heard_all.is_none() {
            self.heard_all = Some(now);
        }
    }

    /// Nothing heard for a while: say "keep going (or say you're done)".
    pub fn quiet(&self, now: Instant) -> bool {
        self.mic == Mic::Recording && self.pointer <= self.last_match() && self.last_voice.is_some_and(|t| now.duration_since(t) >= QUIET)
    }

    /// The passage was heard through and enough speech came: time to move on by itself.
    pub fn should_finish(&self, now: Instant) -> bool {
        self.mic == Mic::Recording && self.current.voiced() >= MIN_SECONDS && self.heard_all.is_some_and(|t| now.duration_since(t) >= SETTLE)
    }

    /// Keep this passage and go to the next step; refused (with why) when there was too little speech.
    pub fn finish(&mut self) -> bool {
        let Some(i) = self.index() else { return false };
        if self.current.voiced() < MIN_SECONDS {
            self.error = Some(crate::i18n::tf("vpflow.tooShort", &[("seconds", &(MIN_SECONDS as u32).to_string())]));
            return false;
        }
        self.takes[i] = Some(std::mem::take(&mut self.current));
        self.show(if i < 2 { Step::Passage(i + 1) } else { Step::Build });
        true
    }

    pub fn ready_to_build(&self) -> bool {
        self.takes.iter().all(|t| t.is_some())
    }
}

/// A piece of a passage that lights up: a character (Chinese) or a word (English). `matches` is what
/// it is compared with; punctuation and spaces have none and light up with their neighbours.
#[derive(Debug, Clone, PartialEq)]
pub struct Token {
    pub text: String,
    pub matches: String,
}

fn word(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

pub fn tokenize(text: &str, language: &str) -> Vec<Token> {
    if language == "en" {
        let mut out = vec![];
        let mut cur = String::new();
        for c in text.chars() {
            if c.is_whitespace() != cur.chars().last().is_some_and(|l| l.is_whitespace()) && !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            cur.push(c);
        }
        if !cur.is_empty() {
            out.push(cur);
        }
        out.into_iter().map(|w| Token { matches: word(&w), text: w }).collect()
    } else {
        text.chars().map(|c| Token { text: c.to_string(), matches: if c.is_alphanumeric() { c.to_string() } else { String::new() } }).collect()
    }
}

/// How many tokens the recognised text covers. A few tokens are looked ahead so a skipped or
/// misheard word does not stall the highlight.
pub fn advance_pointer(tokens: &[Token], heard: &str, language: &str) -> usize {
    let heard: Vec<String> = if language == "en" {
        heard.split_whitespace().map(word).filter(|w| !w.is_empty()).collect()
    } else {
        heard.chars().filter(|c| c.is_alphanumeric()).map(|c| c.to_string()).collect()
    };
    let mut ptr = 0;
    for h in heard {
        let mut seen = 0;
        for (look, t) in tokens.iter().enumerate().skip(ptr) {
            if t.matches.is_empty() {
                continue;
            }
            seen += 1;
            if seen > 6 {
                break;
            }
            if t.matches == h {
                ptr = look + 1;
                break;
            }
        }
    }
    ptr
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chinese_lights_per_character_and_english_per_word() {
        let zh = tokenize("早安，你好", "zh-TW");
        assert_eq!(zh.len(), 5);
        assert_eq!(zh[2], Token { text: "，".into(), matches: "".into() });
        let en = tokenize("Good morning, Mera.", "en");
        assert_eq!(en.iter().map(|t| t.text.as_str()).collect::<String>(), "Good morning, Mera.", "nothing is lost");
        assert_eq!(en.iter().map(|t| t.matches.as_str()).filter(|m| !m.is_empty()).collect::<Vec<_>>(), ["good", "morning", "mera"]);
    }

    #[test]
    fn the_highlight_follows_what_was_heard_and_skips_a_missed_word() {
        let t = tokenize("I am recording my own voice today.", "en");
        assert_eq!(advance_pointer(&t, "", "en"), 0);
        let after = |n: &str| t.iter().position(|x| x.matches == n).unwrap() + 1;
        assert_eq!(advance_pointer(&t, "I am recording", "en"), after("recording"));
        // "my" misheard: the next words still move it on
        assert_eq!(advance_pointer(&t, "I am recording mine own voice", "en"), after("voice"));
        // a word from much later is not a match (too far ahead)
        let long = tokenize("one two three four five six seven eight nine", "en");
        assert_eq!(advance_pointer(&long, "nine", "en"), 0);
        let zh = tokenize("早安，今天天氣不錯", "zh-TW");
        assert_eq!(advance_pointer(&zh, "早安今天", "zh-TW"), 5, "punctuation is passed over");
    }

    fn loud(n: usize) -> Vec<i16> {
        (0..n).map(|i| if i % 2 == 0 { 8000 } else { -8000 }).collect()
    }

    fn reading() -> Enroll {
        let mut e = Enroll::new(Some("zh-TW".into()), None);
        e.passages = vec!["早安。".into(), "你好。".into(), "再見。".into()];
        e.show(Step::Passage(0));
        e.begin();
        e
    }

    #[test]
    fn a_passage_moves_on_only_once_heard_through_with_enough_speech() {
        let t0 = Instant::now();
        let mut e = reading();
        e.heard("早安", t0);
        assert!(e.heard_all.is_some());
        assert!(!e.should_finish(t0 + SETTLE), "not enough speech yet");
        for _ in 0..50 {
            e.frame(&loud(1600), t0);
        }
        assert_eq!(e.current.voiced(), 5.0);
        assert!(!e.should_finish(t0), "waits a moment after the last word");
        assert!(e.should_finish(t0 + SETTLE));
        assert!(e.finish());
        assert_eq!(e.step, Step::Passage(1));
        assert_eq!(e.takes[0].as_ref().unwrap().seconds(), 5.0);
        assert_eq!((e.mic, e.pointer), (Mic::Idle, 0));
    }

    #[test]
    fn too_little_speech_is_refused_and_quiet_frames_do_not_count() {
        let mut e = reading();
        let t0 = Instant::now();
        for _ in 0..80 {
            e.frame(&[0i16; 1600], t0);
        }
        assert_eq!(e.current.voiced(), 0.0);
        assert_eq!(e.current.seconds(), 8.0, "the audio is kept as it is");
        assert!(!e.finish());
        assert!(e.error.is_some());
        assert_eq!(e.step, Step::Passage(0));
        assert!(!e.quiet(t0), "not straight away");
        assert!(e.quiet(t0 + QUIET + Duration::from_millis(50)), "says to keep going");
    }

    #[test]
    fn pausing_keeps_the_take_and_starting_again_clears_it() {
        let t0 = Instant::now();
        let mut e = reading();
        e.frame(&loud(1600), t0);
        e.mic = Mic::Paused;
        e.frame(&loud(1600), t0);
        assert_eq!(e.current.samples.len(), 1600, "nothing while paused");
        e.begin();
        assert_eq!(e.current.samples.len(), 1600, "carries on");
        e.mic = Mic::Idle;
        e.begin();
        assert!(e.current.samples.is_empty(), "from the top");
    }

    #[test]
    fn a_passage_read_before_shows_lit_and_back_walks_the_steps() {
        let mut e = reading();
        e.takes[0] = Some(Take { samples: loud(16000), voiced_samples: 16000 });
        e.show(Step::Passage(0));
        assert_eq!(e.progress(), 1.0);
        assert_eq!(e.back(), Some(Step::Language));
        e.show(Step::Build);
        assert_eq!(e.back(), Some(Step::Passage(2)));
        assert!(!e.ready_to_build());
    }

    #[test]
    fn a_full_set_of_voiceprints_cannot_take_another() {
        use mera_client::dto::{Voiceprint, Voiceprints};
        let mut r = Recognition::default();
        assert!(!r.can_add(), "not before it loads");
        r.voiceprints = Some(Voiceprints { voiceprints: vec![Voiceprint::default()], max: 2 });
        assert!(r.can_add());
        r.voiceprints = Some(Voiceprints { voiceprints: vec![Voiceprint::default(); 2], max: 2 });
        assert!(!r.can_add());
    }
}
