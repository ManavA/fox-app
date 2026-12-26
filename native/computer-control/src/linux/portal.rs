//! Pointer and keyboard through the RemoteDesktop portal. The desktop asks the user once and
//! gives back a token, so later sessions start without a question until the user withdraws it.
use super::Bus;
use super::kwin::write_private;
use crate::backend::{Button, Pointer};
use crate::keys::{Chord, Key, Modifiers};
use crate::model::{Permission, Point, Rect, Result, fail, missing};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;
use zbus::blocking::{MessageIterator, Proxy};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const PATH: &str = "/org/freedesktop/portal/desktop";
const REMOTE: &str = "org.freedesktop.portal.RemoteDesktop";
const CAST: &str = "org.freedesktop.portal.ScreenCast";
const REQUEST: &str = "org.freedesktop.portal.Request";
const KEYBOARD_AND_POINTER: u32 = 1 | 2;
const MONITOR: u32 = 1;
const UNTIL_REVOKED: u32 = 2;
/// A session with a valid token starts at once. A longer wait means the desktop is asking.
const WITHOUT_A_QUESTION: Duration = Duration::from_secs(4);
const FOR_THE_USER: Duration = Duration::from_secs(120);
const BETWEEN: Duration = Duration::from_millis(12);

type Options<'a> = HashMap<&'a str, Value<'a>>;

struct Stream {
    node: u32,
    rect: Rect,
}

struct Open {
    session: OwnedObjectPath,
    streams: Vec<Stream>,
}

pub struct Portal {
    bus: Bus,
    open: Option<Open>,
    requests: u32,
}

fn token_path() -> PathBuf {
    let data = std::env::var_os("XDG_DATA_HOME").map_or_else(
        || PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"),
        PathBuf::from,
    );
    data.join("t3code/computer-control/remote-desktop-token")
}

fn token() -> Option<String> {
    std::fs::read_to_string(token_path())
        .ok()
        .map(|token| token.trim().to_owned())
        .filter(|token| !token.is_empty())
}

pub fn allowed() -> bool {
    token().is_some()
}

fn need() -> crate::model::Fail {
    missing(
        Permission::Input,
        "This step needs the pointer or keyboard, and the desktop has not allowed Fox to use them. Ask the user to open Fox's Settings, Computer control, and ask for permission there.",
    )
}

fn broken(error: impl std::fmt::Display) -> crate::model::Fail {
    fail(
        "failed",
        format!("The desktop's remote control failed: {error}"),
    )
}

impl Portal {
    pub fn new(bus: Bus) -> Self {
        Self {
            bus,
            open: None,
            requests: 0,
        }
    }

    fn proxy(&self, interface: &'static str) -> zbus::Result<Proxy<'_>> {
        Proxy::new(&self.bus, PORTAL, PATH, interface)
    }

    /// Makes a portal request and waits for its answer, which comes as a signal.
    fn request<B>(
        &mut self,
        limit: Duration,
        make: impl FnOnce(&Self, String) -> zbus::Result<B>,
    ) -> Result<HashMap<String, OwnedValue>>
    where
        B: Into<OwnedObjectPath>,
    {
        self.requests += 1;
        let token = format!("fox{}_{}", std::process::id(), self.requests);
        let sender = self
            .bus
            .unique_name()
            .map(|name| name.trim_start_matches(':').replace('.', "_"))
            .unwrap_or_default();
        let path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
        let rule = zbus::MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .interface(REQUEST)
            .and_then(|rule| rule.member("Response"))
            .and_then(|rule| rule.path(path.clone()))
            .map_err(broken)?
            .build();
        // Listens before asking, so a quick answer is not lost.
        let mut answers =
            MessageIterator::for_match_rule(rule, &self.bus, Some(4)).map_err(broken)?;
        make(self, token).map_err(broken)?;
        let (send, answer) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = send.send(answers.next());
        });
        let Ok(message) = answer.recv_timeout(limit) else {
            // Takes the desktop's question away again.
            let _ = self
                .bus
                .call_method(Some(PORTAL), path.as_str(), Some(REQUEST), "Close", &());
            return Err(need());
        };
        let message = message
            .ok_or_else(|| broken("no answer"))?
            .map_err(broken)?;
        let (code, results): (u32, HashMap<String, OwnedValue>) =
            message.body().deserialize().map_err(broken)?;
        if code == 0 { Ok(results) } else { Err(need()) }
    }

    fn start(&mut self, limit: Duration) -> Result<()> {
        if self.open.is_some() {
            return Ok(());
        }
        let quick = WITHOUT_A_QUESTION;
        let created = self.request(quick, |portal, token| {
            let options = Options::from([
                ("handle_token", token.clone().into()),
                ("session_handle_token", token.into()),
            ]);
            portal
                .proxy(REMOTE)?
                .call::<_, _, OwnedObjectPath>("CreateSession", &(options,))
        })?;
        let session: String = created
            .get("session_handle")
            .and_then(|value| <&str>::try_from(value).ok())
            .map(str::to_owned)
            .ok_or_else(|| broken("no session"))?;
        let session = OwnedObjectPath::try_from(session).map_err(broken)?;
        let result = self.configure(&session, limit);
        match result {
            Ok(streams) => {
                self.open = Some(Open { session, streams });
                Ok(())
            }
            Err(error) => {
                self.close(&session);
                Err(error)
            }
        }
    }

    fn configure(&mut self, session: &OwnedObjectPath, limit: Duration) -> Result<Vec<Stream>> {
        let quick = WITHOUT_A_QUESTION;
        self.request(quick, |portal, handle| {
            let mut options = Options::from([
                ("handle_token", handle.into()),
                ("types", KEYBOARD_AND_POINTER.into()),
                ("persist_mode", UNTIL_REVOKED.into()),
            ]);
            if let Some(token) = token() {
                options.insert("restore_token", token.into());
            }
            portal
                .proxy(REMOTE)?
                .call::<_, _, OwnedObjectPath>("SelectDevices", &(session, options))
        })?;
        // Absolute positions are relative to a shared screen, so the session shares every screen.
        self.request(quick, |portal, handle| {
            let options = Options::from([
                ("handle_token", handle.into()),
                ("types", MONITOR.into()),
                ("multiple", true.into()),
            ]);
            portal
                .proxy(CAST)?
                .call::<_, _, OwnedObjectPath>("SelectSources", &(session, options))
        })?;
        let mut started = self.request(limit, |portal, handle| {
            portal.proxy(REMOTE)?.call::<_, _, OwnedObjectPath>(
                "Start",
                &(
                    session,
                    "",
                    Options::from([("handle_token", handle.into())]),
                ),
            )
        })?;
        if let Some(token) = started
            .get("restore_token")
            .and_then(|value| <&str>::try_from(value).ok())
        {
            let path = token_path();
            let _ = path.parent().map(std::fs::create_dir_all);
            write_private(&path, token).map_err(broken)?;
        }
        let streams: Vec<(u32, HashMap<String, OwnedValue>)> = started
            .remove("streams")
            .and_then(|value| value.try_into().ok())
            .unwrap_or_default();
        let pair = |properties: &HashMap<String, OwnedValue>, name: &str| {
            properties
                .get(name)
                .and_then(|value| <(i32, i32)>::try_from(value.try_clone().ok()?).ok())
        };
        Ok(streams
            .into_iter()
            .filter_map(|(node, properties)| {
                let (width, height) = pair(&properties, "size")?;
                let (x, y) = pair(&properties, "position").unwrap_or_default();
                Some(Stream {
                    node,
                    rect: Rect {
                        x: x.into(),
                        y: y.into(),
                        width: width.into(),
                        height: height.into(),
                    },
                })
            })
            .collect())
    }

    /// Lets the desktop ask the user. Only the button in Fox's Settings leads here.
    pub fn ask(&mut self) -> Result<()> {
        self.release();
        self.start(FOR_THE_USER)?;
        self.release();
        Ok(())
    }

    fn opened(&mut self) -> Result<()> {
        if self.open.is_none() && !allowed() {
            return Err(need());
        }
        self.start(WITHOUT_A_QUESTION)
    }

    fn notify<B>(&self, method: &str, body: &B) -> Result<()>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
    {
        self.proxy(REMOTE)
            .and_then(|portal| portal.call::<_, _, ()>(method, body))
            .map_err(broken)
    }

    fn move_to(&self, at: Point) -> Result<()> {
        let open = self.open.as_ref().ok_or_else(need)?;
        let stream = open
            .streams
            .iter()
            .find(|stream| stream.rect.contains(at))
            .ok_or_else(|| {
                fail(
                    "failed",
                    "This position is on a screen that the user did not share. Ask them to ask for permission again in Fox's Settings, Computer control, and pick every screen.",
                )
            })?;
        self.notify(
            "NotifyPointerMotionAbsolute",
            &(
                &open.session,
                Options::new(),
                stream.node,
                at.x - stream.rect.x,
                at.y - stream.rect.y,
            ),
        )
    }

    fn session(&self) -> Result<&OwnedObjectPath> {
        self.open
            .as_ref()
            .map(|open| &open.session)
            .ok_or_else(need)
    }

    fn button(&self, button: Button, down: bool) -> Result<()> {
        // Codes from linux/input-event-codes.h.
        let code: i32 = match button {
            Button::Left => 0x110,
            Button::Right => 0x111,
            Button::Middle => 0x112,
        };
        self.notify(
            "NotifyPointerButton",
            &(self.session()?, Options::new(), code, u32::from(down)),
        )
    }

    fn symbol(&self, symbol: i32, down: bool) -> Result<()> {
        self.notify(
            "NotifyKeyboardKeysym",
            &(self.session()?, Options::new(), symbol, u32::from(down)),
        )
    }

    /// Always lets the modifiers go again, or the user's next key would be a shortcut.
    fn holding(&self, modifiers: Modifiers, act: impl FnOnce() -> Result<()>) -> Result<()> {
        let held = modifier_symbols(modifiers);
        let pressed = held
            .iter()
            .try_for_each(|symbol| self.symbol(*symbol, true));
        let result = pressed.and_then(|()| act());
        for symbol in held.iter().rev() {
            let _ = self.symbol(*symbol, false);
        }
        result
    }

    pub fn pointer(&mut self, event: &Pointer) -> Result<()> {
        self.opened()?;
        match event {
            Pointer::Click {
                at,
                button,
                count,
                modifiers,
            } => {
                self.move_to(*at)?;
                std::thread::sleep(BETWEEN);
                self.holding(*modifiers, || {
                    for _ in 0..*count {
                        self.button(*button, true)?;
                        std::thread::sleep(BETWEEN);
                        self.button(*button, false)?;
                        std::thread::sleep(BETWEEN);
                    }
                    Ok(())
                })
            }
            Pointer::Scroll { at, right, down } => {
                self.move_to(*at)?;
                for (axis, steps) in [(0_u32, *down), (1, *right)] {
                    if steps != 0 {
                        self.notify(
                            "NotifyPointerAxisDiscrete",
                            &(self.session()?, Options::new(), axis, steps),
                        )?;
                    }
                }
                Ok(())
            }
            Pointer::Drag { from, to } => {
                const STEPS: i32 = 12;
                self.move_to(*from)?;
                std::thread::sleep(BETWEEN);
                self.button(Button::Left, true)?;
                let moved = (1..=STEPS).try_for_each(|step| {
                    std::thread::sleep(BETWEEN);
                    let part = f64::from(step) / f64::from(STEPS);
                    self.move_to(Point {
                        x: from.x + (to.x - from.x) * part,
                        y: from.y + (to.y - from.y) * part,
                    })
                });
                std::thread::sleep(BETWEEN);
                self.button(Button::Left, false).and(moved)
            }
        }
    }

    pub fn key(&mut self, chord: Chord) -> Result<()> {
        self.opened()?;
        let symbol = symbol(chord.key);
        self.holding(chord.modifiers, || {
            self.symbol(symbol, true)?;
            self.symbol(symbol, false)
        })
    }

    pub fn text(&mut self, text: &str) -> Result<()> {
        self.opened()?;
        for character in text.chars() {
            let symbol = match character {
                '\n' => symbol(Key::Enter),
                '\t' => symbol(Key::Tab),
                character => character_symbol(character),
            };
            self.symbol(symbol, true)?;
            self.symbol(symbol, false)?;
        }
        Ok(())
    }

    fn close(&self, session: &OwnedObjectPath) {
        let _ = self.bus.call_method(
            Some(PORTAL),
            session,
            Some("org.freedesktop.portal.Session"),
            "Close",
            &(),
        );
    }

    pub fn release(&mut self) {
        if let Some(open) = self.open.take() {
            self.close(&open.session);
        }
    }
}

fn modifier_symbols(modifiers: Modifiers) -> Vec<i32> {
    [
        (modifiers.control, 0xffe3),
        (modifiers.alt, 0xffe9),
        (modifiers.shift, 0xffe1),
        (modifiers.command, 0xffeb),
    ]
    .into_iter()
    .filter_map(|(held, symbol)| held.then_some(symbol))
    .collect()
}

/// X11 keysyms: Latin-1 is itself, everything else has a Unicode range.
fn character_symbol(character: char) -> i32 {
    match character as u32 {
        code @ (0x20..=0x7e | 0xa0..=0xff) => code as i32,
        code => (0x0100_0000 | code) as i32,
    }
}

fn symbol(key: Key) -> i32 {
    match key {
        Key::Char(character) => character_symbol(character),
        Key::Function(number) => 0xffbd + i32::from(number),
        Key::Enter => 0xff0d,
        Key::Tab => 0xff09,
        Key::Space => 0x20,
        Key::Backspace => 0xff08,
        Key::Delete => 0xffff,
        Key::Escape => 0xff1b,
        Key::Up => 0xff52,
        Key::Down => 0xff54,
        Key::Left => 0xff51,
        Key::Right => 0xff53,
        Key::Home => 0xff50,
        Key::End => 0xff57,
        Key::PageUp => 0xff55,
        Key::PageDown => 0xff56,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_become_keysyms() {
        assert_eq!(symbol(Key::Function(1)), 0xffbe);
        assert_eq!(symbol(Key::Char('s')), 0x73);
        assert_eq!(character_symbol('é'), 0xe9);
        assert_eq!(character_symbol('€'), 0x0100_20ac);
        let all = Modifiers {
            control: true,
            shift: true,
            ..Modifiers::default()
        };
        assert_eq!(modifier_symbols(all), [0xffe3, 0xffe1]);
    }
}
