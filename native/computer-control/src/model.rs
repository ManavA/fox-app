use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// Screen points, not pixels: a Retina display has two pixels to a point.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn center(&self) -> Point {
        Point {
            x: self.x + self.width / 2.0,
            y: self.y + self.height / 2.0,
        }
    }

    pub fn contains(&self, point: Point) -> bool {
        point.x >= self.x
            && point.y >= self.y
            && point.x < self.x + self.width
            && point.y < self.y + self.height
    }

    pub fn intersect(&self, other: &Rect) -> Option<Rect> {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        let width = (self.x + self.width).min(other.x + other.width) - x;
        let height = (self.y + self.height).min(other.y + other.height) - y;
        (width > 0.0 && height > 0.0).then_some(Rect {
            x,
            y,
            width,
            height,
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct States {
    pub disabled: bool,
    pub focused: bool,
    pub selected: bool,
    pub checked: Option<bool>,
    pub expanded: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Ability {
    Press,
    Set,
    Focus,
    Menu,
}

/// An element as the system reports it. `handle` is the system's own identity for it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawNode<H> {
    pub handle: H,
    pub role: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub value: Option<String>,
    /// A password field. Backends set this and leave `value` empty.
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub states: States,
    #[serde(default)]
    pub abilities: Vec<Ability>,
    #[serde(default)]
    pub rect: Option<Rect>,
    #[serde(default = "Vec::new")]
    pub children: Vec<RawNode<H>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct App {
    pub pid: i32,
    /// Bundle id on macOS, desktop file id or accessible name on Linux.
    pub id: String,
    pub name: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub key: String,
    pub app: App,
    pub title: String,
    pub rect: Rect,
    pub focused: bool,
    pub minimized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    Accessibility,
    ScreenRecording,
    Input,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Fail {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<Permission>,
}

pub type Result<T> = std::result::Result<T, Fail>;

pub fn fail(code: &'static str, message: impl Into<String>) -> Fail {
    Fail {
        code,
        message: message.into(),
        missing: Vec::new(),
    }
}

pub fn missing(permission: Permission, message: impl Into<String>) -> Fail {
    Fail {
        code: "permission_missing",
        message: message.into(),
        missing: vec![permission],
    }
}

/// How a step reached the app. `Pointer` and `Keyboard` are the ones the user shares.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    Element,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Background,
    Pointer,
    #[cfg_attr(target_os = "macos", expect(dead_code))]
    Keyboard,
}
