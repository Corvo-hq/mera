//! Projects: the list, and one project with its roll-up, reference files and meetings. The state
//! lives here; the actions are on `Controller`.
use mera_client::MeetingSummary;
use mera_client::dto::{Project, ProjectDetail};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ProjectDialog {
    New,
    Edit,
    /// move other meetings into this project
    Move,
    Delete,
}

#[derive(Default)]
pub struct Projects {
    /// None until it loads
    pub list: Option<Vec<Project>>,
    pub dialog: Option<ProjectDialog>,
    /// text for the name and objective fields, taken by the view when a dialog opens
    pub fill: Option<(String, String)>,
    pub busy: bool,
}

pub struct ProjectPage {
    pub id: String,
    pub detail: Option<ProjectDetail>,
    pub dialog: Option<ProjectDialog>,
    pub fill: Option<(String, String)>,
    /// meetings that could move here (None while loading)
    pub movable: Option<Vec<MeetingSummary>>,
    pub picked: Vec<String>,
    pub summarizing: bool,
    pub uploading: bool,
    pub busy: bool,
}

impl ProjectPage {
    pub fn new(id: &str) -> Self {
        Self { id: id.to_owned(), detail: None, dialog: None, fill: None, movable: None, picked: vec![], summarizing: false, uploading: false, busy: false }
    }

    pub fn project(&self) -> Option<&Project> {
        self.detail.as_ref().map(|d| &d.project)
    }

    pub fn open(&mut self, d: Option<ProjectDialog>) {
        self.busy = false;
        match d {
            Some(ProjectDialog::Edit) => self.fill = self.project().map(|p| (p.name.clone(), p.objective.clone())),
            Some(ProjectDialog::Move) => {
                self.movable = None;
                self.picked.clear();
            }
            _ => {}
        }
        self.dialog = d;
    }

    /// The meetings that are not in this project yet.
    pub fn set_movable(&mut self, all: Vec<MeetingSummary>) {
        self.movable = Some(all.into_iter().filter(|m| m.project_id.as_deref() != Some(self.id.as_str())).collect());
    }

    pub fn toggle_pick(&mut self, meeting_id: &str) {
        match self.picked.iter().position(|m| m == meeting_id) {
            Some(i) => {
                self.picked.remove(i);
            }
            None => self.picked.push(meeting_id.to_owned()),
        }
    }
}

/// Viewers can look but not change anything.
pub fn can_edit(role: Option<&str>) -> bool {
    role != Some("viewer")
}
/// Deleting a project is for admins and owners.
pub fn can_delete(role: Option<&str>) -> bool {
    matches!(role, Some("owner" | "admin"))
}

/// A name and objective as typed, or None without a name.
pub fn form(name: &str, objective: &str) -> Option<(String, String)> {
    let name = name.trim();
    (!name.is_empty()).then(|| (name.chars().take(100).collect(), objective.trim().chars().take(2000).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meeting(id: &str, project: Option<&str>) -> MeetingSummary {
        MeetingSummary { id: id.into(), project_id: project.map(Into::into), ..Default::default() }
    }

    #[test]
    fn only_meetings_elsewhere_can_move_here() {
        let mut p = ProjectPage::new("p1");
        p.open(Some(ProjectDialog::Move));
        assert!(p.movable.is_none(), "loading");
        p.set_movable(vec![meeting("a", Some("p1")), meeting("b", None), meeting("c", Some("p2"))]);
        assert_eq!(p.movable.as_ref().unwrap().iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["b", "c"]);
        p.toggle_pick("b");
        p.toggle_pick("c");
        p.toggle_pick("b");
        assert_eq!(p.picked, ["c"]);
        // opening it again starts over
        p.open(Some(ProjectDialog::Move));
        assert!(p.picked.is_empty());
    }

    #[test]
    fn editing_starts_from_the_project_as_it_is() {
        let mut p = ProjectPage::new("p1");
        p.detail = Some(ProjectDetail { project: Project { id: "p1".into(), name: "試點".into(), objective: "兩週".into(), ..Default::default() }, ..Default::default() });
        p.open(Some(ProjectDialog::Edit));
        assert_eq!(p.fill, Some(("試點".into(), "兩週".into())));
    }

    #[test]
    fn a_project_needs_a_name() {
        assert_eq!(form("  ", "x"), None);
        assert_eq!(form(" 招募 ", " 找兩位工程師 "), Some(("招募".into(), "找兩位工程師".into())));
        assert_eq!(form(&"名".repeat(150), "").unwrap().0.chars().count(), 100, "as long as the server takes");
    }

    #[test]
    fn roles_decide_what_can_change() {
        assert!(can_edit(Some("member")) && can_edit(None));
        assert!(!can_edit(Some("viewer")));
        assert!(can_delete(Some("admin")) && can_delete(Some("owner")));
        assert!(!can_delete(Some("member")) && !can_delete(None));
    }
}
