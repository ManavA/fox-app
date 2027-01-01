//! The small floating card that leads through the permissions macOS keeps in System Settings.
//! The desktop app starts it, gives it `Setup`, and reads one JSON event per line.
pub mod flow;
pub mod place;

use serde::Deserialize;

/// Who can say whether a permission is granted.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Accessibility,
    Screen,
    Disk,
    /// The desktop app, which also asks the question.
    App,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowText {
    pub id: String,
    pub source: Source,
    pub name: String,
    pub purpose: String,
    /// An SF Symbol.
    pub symbol: String,
    /// Its page in System Settings.
    pub page: String,
    pub granted: bool,
    pub refused: bool,
    pub optional: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Text {
    pub title: String,
    pub grant: String,
    pub not_now: String,
    pub granted: String,
    pub drag: String,
    pub plus: String,
    pub add: String,
    pub confirm: String,
    pub answer: String,
    pub switch: String,
    pub restart: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    /// The app that goes into the lists.
    pub subject: String,
    /// A PNG in base64: the file lies in an archive that only the desktop app can read.
    pub icon: String,
    pub rows: Vec<RowText>,
    pub text: Text,
    /// The permission to start with.
    pub start: Option<String>,
    pub focus: Option<String>,
    /// Only the icon and one line, under the list. A line break in a text parts it from the hint.
    #[serde(default)]
    pub compact: bool,
}

/// The desktop app has a test with the same file.
#[cfg(test)]
#[test]
fn reads_what_the_desktop_app_writes() {
    let setup: Setup = serde_json::from_str(include_str!("setup.json")).unwrap();
    assert_eq!(setup.start.as_deref(), Some("accessibility"));
    assert!(!setup.compact);
    assert_eq!(setup.flow().rows().len(), 5);
    assert_eq!(setup.flow().next().unwrap().id, "accessibility");
}

#[cfg(test)]
#[test]
fn a_resumed_card_waits_for_grant_on_the_same_row() {
    let mut setup: Setup = serde_json::from_str(include_str!("setup.json")).unwrap();
    setup.start = None;
    setup.focus = Some("full-disk-access".into());
    let mut flow = setup.flow();
    let now = std::time::Duration::ZERO;
    assert_eq!(flow.next().unwrap().id, "full-disk-access");
    assert_eq!(flow.on(now, flow::Event::Tick), None);
    assert_eq!(
        flow.on(now, flow::Event::Grant("full-disk-access")),
        Some(flow::Do::OpenPage("full-disk-access"))
    );
}
/// What the desktop app says after `Setup`.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Message {
    /// The answer for a row whose source is `App`.
    State {
        id: String,
        granted: bool,
        refused: bool,
    },
    /// The person asked for a permission again while the card is open.
    Start {
        id: String,
    },
    Focus {
        id: String,
    },
    /// Nothing is left to do.
    Finish,
}

impl Setup {
    pub fn flow(&self) -> flow::Flow {
        let mut flow = flow::Flow::new(
            self.rows
                .iter()
                .map(|row| flow::Row {
                    id: row.id.clone(),
                    way: if row.source == Source::App {
                        flow::Way::Question
                    } else {
                        flow::Way::List
                    },
                    granted: row.granted,
                    refused: row.refused,
                    optional: row.optional,
                    tried: false,
                })
                .collect(),
        );
        flow.focus(self.focus.clone());
        if self.compact {
            flow.ends_with_settings();
        }
        flow
    }
}
