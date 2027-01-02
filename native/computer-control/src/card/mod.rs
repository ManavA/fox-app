//! The small floating card that leads through the permissions macOS keeps in System Settings.
//! The desktop app starts it, gives it `Setup`, and reads one JSON event per line.
pub mod flow;
pub mod page;
pub mod place;
pub mod sheet;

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
    #[serde(default)]
    pub listed: bool,
    /// What System Settings calls the page, in the languages it may have.
    #[serde(default)]
    pub titles: Vec<String>,
    /// The way to the page in words.
    #[serde(default)]
    pub path: String,
    /// Where this list needs other words than the rest.
    #[serde(default)]
    pub text: Steps,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Steps {
    /// Present where the address opens only the overview.
    pub choose: Option<String>,
    pub drag: Option<String>,
    pub plus: Option<String>,
    /// Present where a sheet asks whether the app may pass the protections of the system.
    pub bypass: Option<String>,
    pub confirm: Option<String>,
    pub switch: Option<String>,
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
    pub part: String,
    pub missing: String,
    pub restart: String,
    #[serde(default)]
    pub open_again: String,
}

impl Setup {
    pub fn words(&self, line: flow::Line, row: Option<&str>) -> &str {
        use flow::Line;
        let steps = row
            .and_then(|id| self.rows.iter().find(|row| row.id == id))
            .map(|row| &row.text);
        let own = steps.and_then(|steps| match line {
            Line::Choose => steps.choose.as_ref(),
            Line::Drag => steps.drag.as_ref(),
            Line::Plus => steps.plus.as_ref(),
            Line::Bypass => steps.bypass.as_ref(),
            Line::Confirm => steps.confirm.as_ref(),
            Line::Switch => steps.switch.as_ref(),
            _ => None,
        });
        own.unwrap_or(match line {
            Line::Choose | Line::Drag => &self.text.drag,
            Line::Plus => &self.text.plus,
            Line::Add => &self.text.add,
            Line::Confirm | Line::Bypass => &self.text.confirm,
            Line::Answer => &self.text.answer,
            Line::Switch => &self.text.switch,
            Line::Part => &self.text.part,
            Line::Missing => &self.text.missing,
        })
    }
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
#[cfg(test)]
#[test]
fn a_row_has_its_own_words_where_its_list_works_differently() {
    let mut setup: Setup = serde_json::from_str(include_str!("setup.json")).unwrap();
    setup.rows[0].text.plus = Some("own".into());
    let words = |line, row| setup.words(line, row).to_owned();
    assert_eq!(words(flow::Line::Plus, Some("accessibility")), "own");
    assert_eq!(
        words(flow::Line::Plus, Some("full-disk-access")),
        setup.text.plus
    );
    assert_eq!(
        words(flow::Line::Drag, Some("accessibility")),
        setup.text.drag
    );
    assert_eq!(words(flow::Line::Missing, None), setup.text.missing);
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
        /// The person agreed that System Settings may quit for this.
        #[serde(default)]
        anew: bool,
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
                    listed: row.listed,
                    part: false,
                    chooses: row.text.choose.is_some(),
                    guarded: row.text.bypass.is_some(),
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
