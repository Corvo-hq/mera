//! Before a meeting: its goal, the AI agent, project, languages, what records, who is in it and
//! their roles, and background files (as the web's "New meeting"). Then, during it, what the AI
//! suggests (live cards) and what it was set up with.
use mera_client::dto::{Agent, Friend, NewFile, NewMeeting, Project, SpeakerRole, WorkspaceMember};
use mera_protocol::Card;

/// Role rows the page offers at most (each has its text fields made once).
pub const MAX_ROLES: usize = 6;
/// Cards kept on the main window during a meeting (the newest first).
pub const MAX_CARDS: usize = 30;

/// Someone who can be in the meeting: a teammate or an accepted friend.
#[derive(Debug, Clone, PartialEq)]
pub struct Person {
    pub user_id: String,
    pub name: String,
    pub has_voiceprint: bool,
    pub friend: bool,
}

/// Teammates (but you), then accepted friends not already in the team.
pub fn people(me: &str, members: &[WorkspaceMember], friends: &[Friend]) -> Vec<Person> {
    let mut out: Vec<Person> = members
        .iter()
        .filter(|m| m.user_id != me)
        .map(|m| Person { user_id: m.user_id.clone(), name: if m.name.is_empty() { m.username.clone() } else { m.name.clone() }, has_voiceprint: m.has_voiceprint, friend: false })
        .collect();
    for f in friends.iter().filter(|f| f.status == "accepted" && f.user_id != me) {
        if !out.iter().any(|p| p.user_id == f.user_id) {
            out.push(Person { user_id: f.user_id.clone(), name: if f.name.is_empty() { f.username.clone() } else { f.name.clone() }, has_voiceprint: f.has_voiceprint, friend: true });
        }
    }
    out
}

/// Who has a role: not known yet, you or someone here, or a name typed in.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Who {
    #[default]
    Unknown,
    User(String),
    Name,
}

#[derive(Default)]
pub struct Prep {
    /// opened from a project (or a project picked)
    pub project_id: Option<String>,
    pub agent_id: Option<String>,
    /// "auto" | "zh-TW" | "en"
    pub language: String,
    pub translate_to: Option<String>,
    pub mic_only: bool,
    pub participants: Vec<String>,
    /// how many role rows are shown, and who has each
    pub roles: Vec<Who>,
    pub files: Vec<NewFile>,
    pub agents: Option<Vec<Agent>>,
    pub projects: Vec<Project>,
    pub people: Vec<Person>,
    pub reading: bool,
    pub starting: bool,
    /// texts to put in the page's fields
    pub fill: Vec<(&'static str, String)>,
}

impl Prep {
    /// A blank page with your defaults (Settings → General and Meetings).
    pub fn new(project_id: Option<String>, agent_id: Option<String>, translate_to: Option<String>, mic_only: bool) -> Self {
        Self { project_id, agent_id, language: "auto".into(), translate_to, mic_only, fill: vec![("prep_objective", String::new()), ("prep_title", String::new())], ..Default::default() }
    }

    pub fn agent(&self) -> Option<&Agent> {
        let agents = self.agents.as_ref()?;
        self.agent_id.as_ref().and_then(|id| agents.iter().find(|a| &a.id == id)).or(agents.first())
    }

    pub fn toggle_participant(&mut self, user_id: &str) {
        if let Some(i) = self.participants.iter().position(|p| p == user_id) {
            self.participants.remove(i);
        } else {
            self.participants.push(user_id.to_owned());
        }
    }

    pub fn add_role(&mut self) {
        if self.roles.len() < MAX_ROLES {
            self.roles.push(Who::Unknown);
        }
    }

    /// Take a row away; the rows below move up, with what was typed in them.
    pub fn remove_role(&mut self, i: usize, texts: &[String], names: &[String]) {
        if i >= self.roles.len() {
            return;
        }
        self.roles.remove(i);
        for (j, field) in [("role_", texts), ("role_name_", names)] {
            let mut rest: Vec<String> = field.iter().take(self.roles.len() + 1).cloned().collect();
            if i < rest.len() {
                rest.remove(i);
            }
            rest.resize(MAX_ROLES, String::new());
            for (k, text) in rest.into_iter().enumerate() {
                self.fill.push((field_name(j, k), text));
            }
        }
    }

    /// What goes to the server; None until there is a goal.
    pub fn meeting(&self, objective: &str, title: &str, role_texts: &[String], role_names: &[String]) -> Option<NewMeeting> {
        let objective = objective.trim();
        if objective.is_empty() {
            return None;
        }
        let speaker_roles = self
            .roles
            .iter()
            .enumerate()
            .filter_map(|(i, who)| {
                let role = role_texts.get(i)?.trim();
                if role.is_empty() {
                    return None;
                }
                let (user_id, name) = match who {
                    Who::Unknown => (None, None),
                    Who::User(id) => (Some(id.clone()), None),
                    Who::Name => match role_names.get(i).map(|n| n.trim()).filter(|n| !n.is_empty()) {
                        Some(n) => (None, Some(n.to_owned())),
                        None => (None, None),
                    },
                };
                Some(SpeakerRole { role: role.to_owned(), user_id, name })
            })
            .collect();
        Some(NewMeeting {
            title: Some(title.trim().to_owned()).filter(|t| !t.is_empty()),
            objective: objective.to_owned(),
            agent_id: self.agent().map(|a| a.id.clone()),
            project_id: self.project_id.clone(),
            language: self.language.clone(),
            translate_to: self.translate_to.clone(),
            capture_source: if self.mic_only { "mic" } else { "tab+mic" }.into(),
            participant_ids: self.participants.clone(),
            speaker_roles,
        })
    }
}

/// The name of role row `i`'s field (`prefix`: "role_" or "role_name_").
pub fn field_name(prefix: &str, i: usize) -> &'static str {
    const ROLE: [&str; MAX_ROLES] = ["role_0", "role_1", "role_2", "role_3", "role_4", "role_5"];
    const NAME: [&str; MAX_ROLES] = ["role_name_0", "role_name_1", "role_name_2", "role_name_3", "role_name_4", "role_name_5"];
    if prefix == "role_" { ROLE[i] } else { NAME[i] }
}

/// The meeting being recorded: what it is for and what the AI has said so far.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Live {
    pub objective: String,
    pub agent: Option<String>,
    pub translate_to: Option<String>,
    /// newest first
    pub cards: Vec<Card>,
    /// the newest card was put away on the caption window
    pub dismissed: Option<String>,
}

impl Live {
    /// A card from the server: on top, once (the same id again replaces it).
    pub fn add(&mut self, card: Card) {
        self.cards.retain(|c| c.id != card.id);
        self.cards.insert(0, card);
        self.cards.truncate(MAX_CARDS);
    }

    /// The cards a continued meeting already had (the server sends them oldest first).
    pub fn set_cards(&mut self, mut cards: Vec<Card>) {
        cards.reverse();
        cards.truncate(MAX_CARDS);
        // anything that came in live meanwhile stays on top
        for c in cards {
            if !self.cards.iter().any(|x| x.id == c.id) {
                self.cards.push(c);
            }
        }
        self.cards.truncate(MAX_CARDS);
    }

    /// The newest card, unless it was put away.
    pub fn latest(&self) -> Option<&Card> {
        self.cards.first().filter(|c| self.dismissed.as_deref() != Some(c.id.as_str()))
    }

    pub fn dismiss(&mut self) {
        self.dismissed = self.cards.first().map(|c| c.id.clone());
    }
}

/// The objective, shown only when it says more than the title.
pub fn goal_shown<'a>(objective: &'a str, title: &str) -> Option<&'a str> {
    let o = objective.trim();
    (!o.is_empty() && o != title.trim()).then_some(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(id: &str, name: &str, vp: bool) -> WorkspaceMember {
        WorkspaceMember { user_id: id.into(), name: name.into(), username: format!("u_{id}"), has_voiceprint: vp, ..Default::default() }
    }
    fn friend(id: &str, status: &str) -> Friend {
        Friend { user_id: id.into(), name: String::new(), username: format!("f_{id}"), has_voiceprint: false, status: status.into() }
    }
    fn card(id: &str) -> Card {
        Card { id: id.into(), kind: "question".into(), title: id.into(), body: String::new(), trigger_segment_id: None, created_at: String::new() }
    }

    #[test]
    fn people_are_the_team_then_friends_without_you_or_twice() {
        let p = people("me", &[member("me", "Me", true), member("a", "", true)], &[friend("a", "accepted"), friend("b", "accepted"), friend("c", "pending")]);
        let ids: Vec<_> = p.iter().map(|p| (p.user_id.as_str(), p.name.as_str(), p.friend)).collect();
        assert_eq!(ids, [("a", "u_a", false), ("b", "f_b", true)]);
    }

    #[test]
    fn no_meeting_without_a_goal() {
        let p = Prep::new(None, None, None, false);
        assert!(p.meeting("   ", "Title", &[], &[]).is_none());
    }

    #[test]
    fn the_meeting_sent_has_what_was_picked() {
        let mut p = Prep::new(Some("prj".into()), None, Some("en".into()), true);
        p.agents = Some(vec![Agent { id: "agent_general".into(), ..Default::default() }, Agent { id: "agent_sales".into(), ..Default::default() }]);
        // no agent picked: the first one (the server's default comes first)
        assert_eq!(p.meeting("Agree the price", "", &[], &[]).unwrap().agent_id.as_deref(), Some("agent_general"));
        p.agent_id = Some("agent_sales".into());
        p.toggle_participant("bob");
        p.toggle_participant("ann");
        p.toggle_participant("bob");
        p.add_role();
        p.add_role();
        p.add_role();
        p.add_role();
        p.roles[0] = Who::User("ann".into());
        p.roles[1] = Who::Name;
        p.roles[2] = Who::Name;
        let texts = ["Customer".to_owned(), "Lawyer".into(), "Note taker".into(), "   ".into()];
        let names = [String::new(), "Mr Lin".into(), "  ".into(), String::new()];
        let m = p.meeting(" Agree the price ", "  ", &texts, &names).unwrap();
        assert_eq!((m.objective.as_str(), m.title.as_ref()), ("Agree the price", None), "no title: the server names it");
        assert_eq!((m.agent_id.as_deref(), m.project_id.as_deref(), m.translate_to.as_deref(), m.capture_source.as_str()), (Some("agent_sales"), Some("prj"), Some("en"), "mic"));
        assert_eq!(m.participant_ids, ["ann"]);
        assert_eq!(
            m.speaker_roles,
            [
                SpeakerRole { role: "Customer".into(), user_id: Some("ann".into()), name: None },
                SpeakerRole { role: "Lawyer".into(), user_id: None, name: Some("Mr Lin".into()) },
                // a name left empty: not known yet; an empty role: not sent
                SpeakerRole { role: "Note taker".into(), user_id: None, name: None },
            ]
        );
        let json = serde_json::to_value(&m).unwrap();
        assert_eq!(json["captureSource"], "mic");
        assert!(json.get("title").is_none());
    }

    #[test]
    fn roles_stop_at_the_fields_there_are_and_close_up_when_one_goes() {
        let mut p = Prep::new(None, None, None, false);
        for _ in 0..10 {
            p.add_role();
        }
        assert_eq!(p.roles.len(), MAX_ROLES);
        p.roles[1] = Who::Name;
        let texts: Vec<String> = (0..MAX_ROLES).map(|i| format!("r{i}")).collect();
        let names: Vec<String> = (0..MAX_ROLES).map(|i| format!("n{i}")).collect();
        p.fill.clear();
        p.remove_role(0, &texts, &names);
        assert_eq!(p.roles.len(), MAX_ROLES - 1);
        assert_eq!(p.roles[0], Who::Name, "the row below moved up with its choice");
        assert!(p.fill.contains(&("role_0", "r1".into())) && p.fill.contains(&("role_name_0", "n1".into())));
        assert!(p.fill.contains(&("role_5", String::new())), "the last row is emptied");
    }

    #[test]
    fn cards_come_newest_first_once_and_the_latest_can_be_put_away() {
        let mut l = Live::default();
        l.add(card("a"));
        l.add(card("b"));
        l.add(card("a"));
        assert_eq!(l.cards.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        l.dismiss();
        assert!(l.latest().is_none());
        l.add(card("c"));
        assert_eq!(l.latest().unwrap().id, "c", "a new card shows again");
        // a continued meeting's earlier cards go under the live ones
        l.set_cards(vec![card("old1"), card("b"), card("old2")]);
        assert_eq!(l.cards.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["c", "a", "b", "old2", "old1"]);
        for i in 0..50 {
            l.add(card(&i.to_string()));
        }
        assert_eq!(l.cards.len(), MAX_CARDS);
    }

    #[test]
    fn the_goal_shows_only_when_it_says_more_than_the_title() {
        assert_eq!(goal_shown("Weekly", "Weekly"), None);
        assert_eq!(goal_shown("  ", "Weekly"), None);
        assert_eq!(goal_shown("Agree Q3 goals", "Weekly"), Some("Agree Q3 goals"));
    }
}
