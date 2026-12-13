//! A meeting's report page, without any UI: what is loaded, which tab is open, the dialogs, and the
//! small rules the page follows (who said a line, where a cited line is, when to look again while
//! the report is being written).
use mera_client::dto::{Meeting, Report, ShareLink, Transcript};
use mera_protocol::Segment;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    Summary,
    Review,
    Speakers,
    Followups,
    Transcript,
    Cards,
}
pub const TABS: [Tab; 6] = [Tab::Summary, Tab::Review, Tab::Speakers, Tab::Followups, Tab::Transcript, Tab::Cards];

impl Tab {
    /// the web app's key (report.tabs.*)
    pub fn key(self) -> &'static str {
        match self {
            Tab::Summary => "summary",
            Tab::Review => "review",
            Tab::Speakers => "speakers",
            Tab::Followups => "followups",
            Tab::Transcript => "transcript",
            Tab::Cards => "cards",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Dialog {
    /// write the report again, the same way or with a focus
    Regenerate,
    Versions,
    Download,
    Share,
    Delete,
}

/// How often to look again while the report is being written.
pub const POLL: Duration = Duration::from_millis(2500);

pub struct ReportPage {
    pub id: String,
    pub meeting: Option<Meeting>,
    pub transcript: Transcript,
    pub report: Option<Report>,
    pub tab: Tab,
    /// cited lines to show marked in the transcript
    pub highlight: Vec<String>,
    /// the transcript turn to scroll to (taken by the view)
    pub scroll_to: Option<usize>,
    pub dialog: Option<Dialog>,
    /// which action is waiting for the server
    pub busy: Option<&'static str>,
    pub shares: Option<Vec<ShareLink>>,
    pub share_sections: Vec<&'static str>,
    pub share_days: Option<u32>,
    pub export_sections: Vec<&'static str>,
    pub next_poll: Option<Instant>,
    pub speakers: crate::speakers::Speakers,
}

impl ReportPage {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            meeting: None,
            transcript: Transcript::default(),
            report: None,
            tab: Tab::Summary,
            highlight: vec![],
            scroll_to: None,
            dialog: None,
            busy: None,
            shares: None,
            share_sections: vec!["summary", "review", "followups"],
            share_days: Some(30),
            export_sections: vec!["summary", "review"],
            next_poll: None,
            speakers: Default::default(),
        }
    }


    /// Everything arrived: with no summary yet, open the transcript if there is one.
    pub fn set_loaded(&mut self, meeting: Meeting, transcript: Transcript, report: Report) {
        let first = self.report.is_none();
        if first && report.summary.is_none() && report.status != "generating" && !transcript.segments.is_empty() {
            self.tab = Tab::Transcript;
        }
        self.meeting = Some(meeting);
        self.transcript = transcript;
        self.set_report(report);
    }

    /// A new copy of the report; keeps looking while it is being written.
    pub fn set_report(&mut self, report: Report) {
        let was_generating = self.generating();
        self.next_poll = (report.status == "generating").then(|| Instant::now() + POLL);
        self.report = Some(report);
        if was_generating && !self.generating() && self.tab == Tab::Transcript && self.report.as_ref().is_some_and(|r| r.summary.is_some()) {
            self.tab = Tab::Summary;
        }
    }

    pub fn generating(&self) -> bool {
        self.report.as_ref().is_some_and(|r| r.status == "generating")
    }

    /// Whether it is time to ask for the report again.
    pub fn poll_due(&mut self, now: Instant) -> bool {
        match self.next_poll {
            Some(at) if now >= at => {
                self.next_poll = None;
                true
            }
            _ => false,
        }
    }

    pub fn live(&self) -> bool {
        self.meeting.as_ref().is_some_and(|m| matches!(m.status.as_str(), "live" | "paused" | "draft"))
    }
    pub fn can_edit(&self) -> bool {
        self.meeting.as_ref().is_some_and(|m| m.can_edit)
    }

    pub fn title(&self) -> String {
        let s = self.report.as_ref().and_then(|r| r.summary.as_ref()).map(|s| s.title.clone()).filter(|t| !t.trim().is_empty());
        s.or_else(|| self.meeting.as_ref().map(|m| m.title.clone()).filter(|t| !t.trim().is_empty())).unwrap_or_default()
    }

    /// Show where a claim came from: the transcript, scrolled to the first cited line, marked.
    pub fn show_source(&mut self, segment_ids: &[String]) {
        let groups = groups(&self.transcript);
        let Some(first) = segment_ids.first() else { return };
        if let Some(i) = groups.iter().position(|g| g.segments.iter().any(|&s| self.transcript.segments[s].id == *first)) {
            self.highlight = segment_ids.to_vec();
            self.tab = Tab::Transcript;
            self.scroll_to = Some(i);
        }
    }

    /// Show the line being said at `ms` (a key moment's time).
    pub fn show_time(&mut self, ms: f64) {
        let segs = &self.transcript.segments;
        if let Some(s) = segs.iter().find(|s| s.end_ms >= ms).or(segs.last()) {
            let id = s.id.clone();
            self.show_source(&[id]);
        }
    }

    /// Tick a follow-up on or off here at once (the server is told separately); returns its new state.
    pub fn toggle_followup(&mut self, id: &str) -> Option<bool> {
        let f = self.report.as_mut()?.followups.iter_mut().find(|f| f.id == id)?;
        f.done = !f.done;
        Some(f.done)
    }

    pub fn toggle<T: PartialEq + Copy>(list: &mut Vec<T>, v: T) {
        if let Some(i) = list.iter().position(|x| *x == v) {
            list.remove(i);
        } else {
            list.push(v);
        }
    }
}

/// Why a report could not be written, in words (the server sends a code).
pub fn error_text(error: Option<&str>) -> String {
    use crate::i18n::tf;
    let e = error.unwrap_or("");
    match e {
        "NO_TRANSCRIPT_NOT_STARTED" => crate::i18n::t("reportError.notStarted"),
        "NO_TRANSCRIPT_SILENT" => crate::i18n::t("reportError.silent"),
        _ => match e.strip_prefix("LLM_ERROR:") {
            Some(rest) => tf("reportError.llm", &[("error", rest.trim())]),
            None => tf("report.failed", &[("error", e)]),
        },
    }
}

/// Who said a line: the meeting's speaker list wins over what the line was saved with.
pub struct Who {
    pub name: String,
    pub is_self: bool,
    pub key: String,
    pub role: Option<String>,
}

pub fn who(seg: &Segment, t: &Transcript) -> Who {
    let a = seg.speaker_label.as_ref().and_then(|l| t.speakers.iter().find(|s| &s.speaker_label == l));
    Who {
        name: a.map_or_else(|| seg.speaker_name.clone(), |a| a.display_name.clone()),
        is_self: a.map_or(seg.is_self, |a| a.is_self),
        key: a.map_or_else(|| seg.speaker_key.clone(), |a| a.speaker_key.clone()),
        role: a.and_then(|a| a.role.clone()),
    }
}

/// Consecutive lines by one speaker, as one turn.
pub struct Group {
    pub key: String,
    /// indexes into the transcript's segments
    pub segments: Vec<usize>,
}

pub fn groups(t: &Transcript) -> Vec<Group> {
    let mut out: Vec<Group> = vec![];
    for (i, s) in t.segments.iter().enumerate() {
        let key = who(s, t).key;
        match out.last_mut() {
            Some(g) if g.key == key => g.segments.push(i),
            _ => out.push(Group { key, segments: vec![i] }),
        }
    }
    out
}

/// A file name for an export: the title without characters file systems refuse, never empty.
pub fn file_name(title: &str, ext: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean: String = clean.chars().take(80).collect();
    format!("{}.{ext}", if clean.is_empty() { "meeting".to_owned() } else { clean })
}

/// `name` in `dir`, numbered when a file of that name is already there ("a (2).md").
pub fn free_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let p = dir.join(name);
    if !p.exists() {
        return p;
    }
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    (2..).map(|n| dir.join(format!("{stem} ({n}).{ext}"))).find(|p| !p.exists()).unwrap()
}

/// Where downloads go: the user's Downloads folder (XDG_DOWNLOAD_DIR on Linux), else home.
pub fn downloads_dir() -> std::path::PathBuf {
    if let Some(d) = std::env::var_os("MERA_DOWNLOAD_DIR") {
        return d.into();
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
    #[cfg(target_os = "linux")]
    if let Ok(s) = std::fs::read_to_string(home.join(".config/user-dirs.dirs")) {
        for line in s.lines() {
            if let Some(v) = line.strip_prefix("XDG_DOWNLOAD_DIR=") {
                let p = std::path::PathBuf::from(v.trim_matches('"').replace("$HOME", &home.to_string_lossy()));
                if p.is_dir() {
                    return p;
                }
            }
        }
    }
    let d = home.join("Downloads");
    if d.is_dir() { d } else { home }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mera_client::dto::Followup;
    use mera_protocol::{SpeakerAssignment, SpeakerSource};

    fn seg(id: &str, label: &str, start: f64) -> Segment {
        Segment { id: id.into(), seq: start as i64, speaker_label: Some(label.into()), speaker_key: format!("spk:{label}"), speaker_name: format!("講者 {label}"), is_self: false, text: id.into(), lang: None, translation: None, start_ms: start, end_ms: start + 900.0, is_final: true }
    }
    fn transcript() -> Transcript {
        Transcript { segments: vec![seg("a", "1", 0.0), seg("b", "1", 1000.0), seg("c", "2", 2000.0), seg("d", "3", 3000.0), seg("e", "1", 4000.0)], ..Default::default() }
    }
    fn report(status: &str, summary: bool) -> Report {
        Report { status: status.into(), summary: summary.then(Default::default), followups: vec![Followup { id: "f1".into(), text: "寄報價".into(), ..Default::default() }], ..Default::default() }
    }

    #[test]
    fn a_turn_is_one_speakers_consecutive_lines_and_naming_merges_turns() {
        let mut t = transcript();
        assert_eq!(groups(&t).iter().map(|g| g.segments.clone()).collect::<Vec<_>>(), vec![vec![0, 1], vec![2], vec![3], vec![4]]);
        // voices 2 and 3 turn out to be the same person: one turn
        let sp = |label: &str| SpeakerAssignment { speaker_label: label.into(), speaker_key: "contact:x".into(), display_name: "林思妤".into(), user_id: None, contact_id: None, is_self: false, role: None, source: SpeakerSource::Manual, score: None };
        t.speakers = vec![sp("2"), sp("3")];
        let g = groups(&t);
        assert_eq!(g.len(), 3);
        assert_eq!(who(&t.segments[2], &t).name, "林思妤");
        assert_eq!(who(&t.segments[0], &t).name, "講者 1");
    }

    #[test]
    fn a_receipt_opens_the_transcript_at_the_cited_turn() {
        let mut p = ReportPage::new("m");
        p.transcript = transcript();
        p.show_source(&["d".into(), "e".into()]);
        assert_eq!((p.tab, p.scroll_to, p.highlight.clone()), (Tab::Transcript, Some(2), vec!["d".to_string(), "e".to_string()]));
        // a line that is not in the transcript (an older version) changes nothing
        let mut q = ReportPage::new("m");
        q.transcript = transcript();
        q.show_source(&["zz".into()]);
        assert_eq!((q.tab, q.scroll_to), (Tab::Summary, None));
    }

    #[test]
    fn a_key_moment_jumps_to_the_line_said_then() {
        let mut p = ReportPage::new("m");
        p.transcript = transcript();
        p.show_time(2500.0);
        assert_eq!((p.scroll_to, p.highlight.clone()), (Some(1), vec!["c".to_string()]));
        p.show_time(99_000.0);
        assert_eq!(p.scroll_to, Some(3), "past the end: the last line");
    }

    #[test]
    fn without_a_summary_the_page_opens_on_the_transcript_and_returns_when_it_is_written() {
        let mut p = ReportPage::new("m");
        p.set_loaded(Meeting::default(), transcript(), report("none", false));
        assert_eq!(p.tab, Tab::Transcript);
        assert!(p.next_poll.is_none());
        p.set_report(report("generating", false));
        assert!(p.generating() && p.next_poll.is_some());
        assert!(!p.poll_due(Instant::now()), "not before the interval");
        assert!(p.poll_due(Instant::now() + POLL));
        assert!(p.next_poll.is_none(), "one request at a time");
        p.set_report(report("ready", true));
        assert_eq!(p.tab, Tab::Summary);
        assert!(p.next_poll.is_none());
    }

    #[test]
    fn a_summary_opens_on_the_summary_and_reloading_keeps_the_tab() {
        let mut p = ReportPage::new("m");
        p.set_loaded(Meeting::default(), transcript(), report("ready", true));
        assert_eq!(p.tab, Tab::Summary);
        p.tab = Tab::Cards;
        p.set_loaded(Meeting::default(), transcript(), report("ready", true));
        assert_eq!(p.tab, Tab::Cards);
    }

    #[test]
    fn ticking_a_followup_flips_only_that_one() {
        let mut p = ReportPage::new("m");
        p.report = Some(report("ready", true));
        assert_eq!(p.toggle_followup("f1"), Some(true));
        assert_eq!(p.toggle_followup("f1"), Some(false));
        assert_eq!(p.toggle_followup("nope"), None);
    }

    #[test]
    fn report_errors_are_explained_from_their_codes() {
        assert_eq!(error_text(Some("NO_TRANSCRIPT_SILENT")), crate::i18n::t("reportError.silent"));
        assert!(error_text(Some("LLM_ERROR: usage limit")).contains("usage limit"));
        assert!(error_text(Some("boom")).contains("boom"));
    }

    #[test]
    fn export_file_names_are_safe_and_never_overwrite() {
        assert_eq!(file_name("Q4: 預算/時程?", "md"), "Q4 預算 時程.md");
        assert_eq!(file_name("  ", "docx"), "meeting.docx");
        let d = tempfile::tempdir().unwrap();
        let a = free_path(d.path(), "週會.md");
        std::fs::write(&a, "x").unwrap();
        assert_eq!(free_path(d.path(), "週會.md"), d.path().join("週會 (2).md"));
    }
}
