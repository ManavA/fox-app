//! Writes down what a person does while they show Fox a task: controls and values, no pictures.
//! What the person sees comes from a `Source`; the rules about what is never kept live here.
use crate::model::{App, Result, fail};
use crate::refuse::{self, Own};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::{Duration, Instant};

/// The app needs a moment to put what it copies on the clipboard.
const COPIES_WITHIN: Duration = Duration::from_millis(150);
const LONGEST_TEXT: usize = 20_000;
/// More than anyone does in one task. A forgotten recording ends here.
const MOST: usize = 2_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Place {
    pub role: String,
    pub name: String,
}

/// The row a control is in, with what the row says.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Row {
    pub table: String,
    pub index: usize,
    pub cells: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Control {
    pub role: String,
    pub name: String,
    /// The named things around it, from the window inwards.
    pub path: Vec<Place>,
    /// Which one it is among the controls of its role next to it.
    pub nth: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<Row>,
}

/// Whether something around a control helps to find the control again.
pub fn names_a_place(role: &str, name: &str) -> bool {
    !name.is_empty()
        || matches!(
            role,
            "window"
                | "dialog"
                | "table"
                | "outline"
                | "list"
                | "row"
                | "tabs"
                | "toolbar"
                | "page"
        )
}

#[derive(Debug, Clone, PartialEq)]
pub enum Menu {
    Bar(Vec<String>),
    Choice(Control),
}

#[derive(Debug, Clone)]
pub struct Seen<H> {
    pub handle: H,
    pub app: App,
    pub window: String,
    pub control: Control,
    pub secure: bool,
    /// Enter adds a line here and does not finish the text.
    pub multiline: bool,
    pub checked: Option<bool>,
    /// What an item of a menu belongs to.
    pub menu: Option<Menu>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Raw<S> {
    Down {
        at: S,
        right: bool,
        count: u32,
    },
    Up {
        at: S,
    },
    /// `text` is what the key types, `keys` its name as an agent writes it.
    Key {
        keys: String,
        text: Option<String>,
    },
}

pub trait Source {
    type Handle: PartialEq + Clone;
    type Spot: PartialEq + Clone;

    fn start(&mut self) -> Result<()>;
    fn stop(&mut self);
    fn at(&mut self, spot: &Self::Spot) -> Option<Seen<Self::Handle>>;
    /// What has the keyboard: a field, or the window when nothing in it does.
    fn focused(&mut self) -> Option<Seen<Self::Handle>>;
    fn value(&mut self, handle: &Self::Handle) -> Option<String>;
    /// Whether some app asked the system to keep keys secret now.
    fn secure_input(&mut self) -> bool;
    /// `None` also for what an app marked as secret.
    fn clipboard(&mut self) -> Option<String>;
    fn is_drag(&self, from: &Self::Spot, to: &Self::Spot) -> bool;
}

struct Editing<H> {
    seen: Seen<H>,
    before: Option<String>,
    now: Option<String>,
    typed: String,
    secret: bool,
}

struct Pressed<H, S> {
    seen: Seen<H>,
    at: S,
    right: bool,
    count: u32,
}

pub struct Recorder<S: Source> {
    pub source: S,
    own: Own,
    started: Option<Instant>,
    paused: bool,
    pressed: Option<Pressed<S::Handle, S::Spot>>,
    editing: Option<Editing<S::Handle>>,
    copying: Option<(Seen<S::Handle>, Instant)>,
    skipped: HashSet<String>,
    count: usize,
    out: Vec<Value>,
}

/// Compared without case against an app's id and name.
const PASSWORD_APPS: &[&str] = &[
    "1password",
    "bitwarden",
    "dashlane",
    "enpass",
    "keepass",
    "keeper",
    "lastpass",
    "macpass",
    "nordpass",
    "proton pass",
    "protonpass",
    "roboform",
    "secrets",
    "strongbox",
];

/// Fields that hold a secret without saying so to the system.
const SECRET_NAMES: &[&str] = &[
    "2fa",
    "api key",
    "card number",
    "cvc",
    "cvv",
    "kartennummer",
    "kennwort",
    "mot de passe",
    "one-time",
    "otp",
    "passcode",
    "passphrase",
    "passwort",
    "password",
    "pin",
    "private key",
    "recovery key",
    "secret",
    "security code",
    "verification code",
];

fn is_secret_name(name: &str) -> bool {
    let name = name.to_lowercase();
    let words: Vec<&str> = name
        .split(|letter: char| !letter.is_alphanumeric())
        .collect();
    SECRET_NAMES.iter().any(|secret| {
        if secret.len() <= 3 {
            words.contains(secret)
        } else {
            name.contains(secret)
        }
    })
}

/// Whether Fox may write down what happens in this app. Super agent mode changes nothing here.
pub fn may_record(app: &App, own: &Own) -> bool {
    let own = Own {
        no_limits: false,
        ..own.clone()
    };
    let names = [app.id.to_lowercase(), app.name.to_lowercase()];
    refuse::check_act(app, &own).is_ok()
        && !refuse::is_remote(app)
        && !PASSWORD_APPS
            .iter()
            .any(|known| names.iter().any(|name| name.contains(known)))
}

fn is_text_key(keys: &str) -> bool {
    let last = keys.rsplit('+').next().unwrap_or(keys);
    matches!(
        last,
        "backspace" | "delete" | "left" | "right" | "up" | "down" | "home" | "end"
    )
}

fn command(keys: &str) -> Option<&str> {
    keys.strip_prefix("mod+").filter(|key| key.len() == 1)
}

impl<S: Source> Recorder<S> {
    pub fn new(source: S, own: Own) -> Self {
        Self {
            source,
            own,
            started: None,
            paused: false,
            pressed: None,
            editing: None,
            copying: None,
            skipped: HashSet::new(),
            count: 0,
            out: Vec::new(),
        }
    }

    pub fn is_on(&self) -> bool {
        self.started.is_some()
    }

    /// The part of the protocol that teaching adds. `None` for every other method.
    pub fn answer(&mut self, method: &str) -> Option<Result<Value>> {
        Some(match method {
            "record_start" => self.start().map(|()| json!({})),
            "record_pause" => self.pause(true),
            "record_resume" => self.pause(false),
            "record_stop" => {
                self.finish();
                Ok(json!({ "items": self.take() }))
            }
            _ => return None,
        })
    }

    fn start(&mut self) -> Result<()> {
        if self.is_on() {
            return Err(fail("busy", "Fox is recording already."));
        }
        self.source.start()?;
        self.started = Some(Instant::now());
        self.paused = false;
        self.count = 0;
        self.skipped.clear();
        self.out.clear();
        Ok(())
    }

    fn pause(&mut self, paused: bool) -> Result<Value> {
        if !self.is_on() {
            return Err(fail("not_recording", "Fox is not recording."));
        }
        if paused {
            self.commit();
            self.pressed = None;
            self.copying = None;
        }
        self.paused = paused;
        Ok(json!({ "items": self.take() }))
    }

    pub fn finish(&mut self) {
        if !self.is_on() {
            return;
        }
        if !self.paused {
            self.copied(true);
            self.commit();
        }
        self.source.stop();
        self.started = None;
        self.pressed = None;
        self.editing = None;
        self.copying = None;
    }

    pub fn take(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.out)
    }

    /// Keeps the text of a field current, because a window can close with it.
    pub fn tick(&mut self) {
        if !self.is_on() || self.paused {
            return;
        }
        self.refresh();
        self.copied(false);
    }

    pub fn on(&mut self, raw: Raw<S::Spot>) {
        if !self.is_on() || self.paused {
            return;
        }
        self.refresh();
        self.copied(true);
        match raw {
            Raw::Down { at, right, count } => self.down(at, right, count),
            Raw::Up { at } => self.up(&at),
            Raw::Key { keys, text } => self.key(&keys, text),
        }
    }

    fn allowed(&mut self, app: &App) -> bool {
        if may_record(app, &self.own) {
            return true;
        }
        if !refuse::is_own(app, &self.own) && self.skipped.insert(app.id.clone()) {
            let name = app.name.clone();
            self.push("skipped", None, json!({ "text": name }));
        }
        false
    }

    fn push(&mut self, action: &str, seen: Option<&Seen<S::Handle>>, more: Value) {
        self.count += 1;
        if self.count > MOST {
            if self.count == MOST + 1 {
                self.out.push(json!({ "at": 0, "do": "full" }));
            }
            return;
        }
        let at = self
            .started
            .map_or(0, |start| start.elapsed().as_millis() as u64);
        let mut item = json!({ "at": at, "do": action });
        if let Some(seen) = seen {
            item["app"] = json!({ "id": seen.app.id, "name": seen.app.name });
            item["window"] = json!(seen.window);
            item["control"] = json!(seen.control);
        }
        if let (Some(item), Value::Object(more)) = (item.as_object_mut(), more) {
            item.extend(more);
        }
        self.out.push(item);
    }

    fn down(&mut self, at: S::Spot, right: bool, count: u32) {
        let seen = self.source.at(&at);
        let same = matches!((&self.editing, &seen), (Some(editing), Some(seen)) if editing.seen.handle == seen.handle);
        if !same {
            self.commit();
        }
        self.pressed = None;
        let Some(seen) = seen else { return };
        if !self.allowed(&seen.app) {
            return;
        }
        self.pressed = Some(Pressed {
            seen,
            at,
            right,
            count,
        });
    }

    fn up(&mut self, at: &S::Spot) {
        let Some(pressed) = self.pressed.take() else {
            return;
        };
        let moved = self.source.is_drag(&pressed.at, at);
        // A menu that was opened by holding the button is chosen from by letting go.
        let end = if moved { self.source.at(at) } else { None };
        let chosen = end
            .as_ref()
            .filter(|end| end.menu.is_some())
            .unwrap_or(&pressed.seen);
        match chosen.menu.clone() {
            Some(Menu::Bar(path)) if path.len() > 1 => {
                let chosen = chosen.clone();
                return self.push("menu", Some(&chosen), json!({ "path": path }));
            }
            Some(Menu::Bar(_)) => return,
            Some(Menu::Choice(choice)) => {
                let text = chosen.control.name.clone();
                let chosen = Seen {
                    control: choice,
                    ..chosen.clone()
                };
                return self.push("set", Some(&chosen), json!({ "text": text }));
            }
            None => {}
        }
        let seen = pressed.seen;
        let role = seen.control.role.as_str();
        if role == "slider" {
            let value = self.source.value(&seen.handle);
            return self.push("set", Some(&seen), json!({ "text": value }));
        }
        if let Some(end) = end.filter(|end| end.handle != seen.handle) {
            // Marking text is a drag too, and says nothing about the task.
            if matches!(role, "field" | "text" | "window" | "scrollbar" | "page") {
                return;
            }
            if self.allowed(&end.app) {
                self.push("drag", Some(&seen), json!({ "to": end.control }));
            }
            return;
        }
        if matches!(role, "window" | "group" | "scroll" | "page") && seen.control.name.is_empty() {
            return;
        }
        let mut more = json!({ "count": pressed.count });
        if pressed.right {
            more["button"] = json!("right");
        }
        match role {
            "checkbox" | "switch" => more["checked"] = json!(seen.checked.map(|on| !on)),
            "radio" => more["checked"] = json!(true),
            _ => {}
        }
        self.push("click", Some(&seen), more);
    }

    fn key(&mut self, keys: &str, text: Option<String>) {
        let Some(seen) = self.source.focused() else {
            return self.commit();
        };
        if !self.allowed(&seen.app) {
            return self.commit();
        }
        let field = seen.control.role == "field";
        let secret = seen.secure
            || (field && is_secret_name(&seen.control.name))
            || self.source.secure_input();
        let text = text.or_else(|| (keys == "enter" && seen.multiline).then(|| "\n".to_owned()));
        if let Some(text) = text {
            self.edit(&seen, secret);
            if !secret && let Some(editing) = &mut self.editing {
                editing.typed.push_str(&text);
            }
            return;
        }
        if secret {
            if is_text_key(keys) || command(keys).is_some() {
                return self.edit(&seen, true);
            }
        } else if command(keys) == Some("c") {
            self.commit();
            self.copying = Some((seen, Instant::now()));
            return;
        } else if field
            && (is_text_key(keys) || matches!(command(keys), Some("a" | "v" | "x" | "z")))
        {
            return self.edit(&seen, false);
        }
        self.commit();
        self.push("key", Some(&seen), json!({ "keys": keys }));
    }

    fn edit(&mut self, seen: &Seen<S::Handle>, secret: bool) {
        if let Some(editing) = &mut self.editing
            && editing.seen.handle == seen.handle
        {
            editing.secret |= secret;
            return;
        }
        self.commit();
        let before = if secret || seen.control.role != "field" {
            None
        } else {
            self.source.value(&seen.handle)
        };
        self.editing = Some(Editing {
            seen: seen.clone(),
            now: before.clone(),
            before,
            typed: String::new(),
            secret,
        });
    }

    fn refresh(&mut self) {
        if let Some(editing) = &mut self.editing
            && !editing.secret
            && editing.seen.control.role == "field"
            && let Some(now) = self.source.value(&editing.seen.handle)
        {
            editing.now = Some(now);
        }
    }

    fn commit(&mut self) {
        self.refresh();
        let Some(editing) = self.editing.take() else {
            return;
        };
        if editing.secret {
            return self.push("secret", Some(&editing.seen), json!({}));
        }
        let (action, text) = match editing.now {
            Some(now) if Some(&now) == editing.before.as_ref() => return,
            Some(now) => ("set", now),
            None if editing.typed.is_empty() => return,
            None => ("type", editing.typed),
        };
        let more = if text.chars().count() > LONGEST_TEXT {
            json!({ "too_long": true })
        } else {
            json!({ "text": text })
        };
        self.push(action, Some(&editing.seen), more);
    }

    pub(crate) fn copied(&mut self, now: bool) {
        let ready =
            |(_, since): &mut (Seen<S::Handle>, Instant)| now || since.elapsed() >= COPIES_WITHIN;
        let Some((seen, _)) = self.copying.take_if(ready) else {
            return;
        };
        let Some(text) = self.source.clipboard() else {
            return self.push("secret", Some(&seen), json!({}));
        };
        let value = self.source.value(&seen.handle);
        let value = value.filter(|value| value.chars().count() <= LONGEST_TEXT);
        if !text.is_empty() && text.chars().count() <= LONGEST_TEXT {
            self.push("copy", Some(&seen), json!({ "text": text, "value": value }));
        }
    }
}

#[cfg(test)]
#[path = "recorder_tests.rs"]
mod tests;
