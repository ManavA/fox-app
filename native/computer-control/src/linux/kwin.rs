//! Windows, displays and focus, through short KWin scripts: Wayland gives apps none of these.
use super::Bus;
use crate::model::{App, Rect, Result, Window, fail};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::Duration;
use zbus::blocking::{Connection, Proxy, connection::Builder};

const REPLY: &str = "/com/t3tools/ComputerControl";
const DEADLINE: Duration = Duration::from_secs(5);
const GUARD: &str = "t3-computer-control-guard";
/// The title Fox's desktop app gives the window with the Stop button.
const INDICATOR: &str = "Fox computer control";

struct Replies {
    kwin: String,
    answers: mpsc::Sender<(u64, String)>,
    stop: Box<dyn Fn() + Send + Sync>,
}

#[zbus::interface(name = "com.t3tools.ComputerControl")]
impl Replies {
    fn reply(
        &self,
        id: &str,
        value: &str,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> zbus::fdo::Result<()> {
        self.check_sender(&header)?;
        if let Ok(id) = id.parse() {
            let _ = self.answers.send((id, value.to_owned()));
        }
        Ok(())
    }

    fn stop(&self, #[zbus(header)] header: zbus::message::Header<'_>) -> zbus::fdo::Result<()> {
        self.check_sender(&header)?;
        (self.stop)();
        Ok(())
    }
}

impl Replies {
    fn check_sender(&self, header: &zbus::message::Header<'_>) -> zbus::fdo::Result<()> {
        if header.sender().map(|name| name.as_str()) == Some(self.kwin.as_str()) {
            return Ok(());
        }
        Err(zbus::fdo::Error::AccessDenied("Not KWin".into()))
    }
}

#[derive(Deserialize)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl From<Area> for Rect {
    fn from(area: Area) -> Self {
        Self {
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
        }
    }
}

#[derive(Deserialize)]
struct Seen {
    id: String,
    title: String,
    class: String,
    file: String,
    pid: i32,
    frame: Area,
    client: Area,
    active: bool,
    minimized: bool,
    normal: bool,
}

/// A window with the rectangle its app draws in, which excludes KWin's title bar.
#[derive(Clone)]
pub struct Placed {
    pub window: Window,
    pub client: Rect,
    /// False for panels, menus and notifications, which cover windows but are not listed.
    pub normal: bool,
}

pub struct Kwin {
    bus: Bus,
    name: String,
    directory: PathBuf,
    answers: mpsc::Receiver<(u64, String)>,
    guarded: bool,
}

static NEXT: AtomicU64 = AtomicU64::new(1);

fn unavailable(error: impl std::fmt::Display) -> crate::model::Fail {
    fail(
        "unsupported",
        format!("Computer control on Linux needs KDE Plasma on Wayland: {error}"),
    )
}

impl Kwin {
    pub fn connect(stop: impl Fn() + Send + Sync + 'static) -> Result<Self> {
        let probe = Connection::session().map_err(unavailable)?;
        let kwin = zbus::blocking::fdo::DBusProxy::new(&probe)
            .and_then(|bus| Ok(bus.get_name_owner("org.kde.KWin".try_into()?)?))
            .map_err(unavailable)?
            .to_string();
        let (send, answers) = mpsc::channel();
        let bus = Builder::session()
            .and_then(|builder| {
                builder
                    .method_timeout(DEADLINE)
                    .serve_at(
                        REPLY,
                        Replies {
                            kwin,
                            answers: send,
                            stop: Box::new(stop),
                        },
                    )?
                    .build()
            })
            .map_err(unavailable)?;
        let name = bus
            .unique_name()
            .map(ToString::to_string)
            .unwrap_or_default();
        let runtime =
            std::env::var_os("XDG_RUNTIME_DIR").map_or_else(std::env::temp_dir, Into::into);
        Ok(Self {
            bus,
            name,
            directory: runtime,
            answers,
            guarded: false,
        })
    }

    pub fn bus(&self) -> &Bus {
        &self.bus
    }

    fn scripting(&self) -> zbus::Result<Proxy<'_>> {
        Proxy::new(
            &self.bus,
            "org.kde.KWin",
            "/Scripting",
            "org.kde.kwin.Scripting",
        )
    }

    fn start(&self, name: &str, source: &str) -> zbus::Result<()> {
        let path = self.directory.join(format!("{name}.js"));
        write_private(&path, source).map_err(|error| zbus::Error::InputOutput(error.into()))?;
        let id: zbus::Result<i32> = self
            .scripting()?
            .call("loadScript", &(path.to_string_lossy(), name));
        let result = id.and_then(|id| {
            let script = Proxy::new(
                &self.bus,
                "org.kde.KWin",
                format!("/Scripting/Script{id}"),
                "org.kde.kwin.Script",
            )?;
            script.call::<_, _, ()>("run", &())
        });
        let _ = std::fs::remove_file(path);
        result
    }

    fn unload(&self, name: &str) {
        let _ = self
            .scripting()
            .and_then(|scripting| scripting.call::<_, _, bool>("unloadScript", &(name,)));
    }

    fn ask<T: DeserializeOwned>(&self, body: &str) -> Result<T> {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let name = format!("t3-computer-control-{}-{id}", std::process::id());
        let source = format!(
            "function reply(value) {{ callDBus('{}', '{REPLY}', 'com.t3tools.ComputerControl', 'Reply', '{id}', JSON.stringify(value)); }}\n{body}",
            self.name
        );
        let started = self.start(&name, &source);
        let answer = started.map_err(unavailable).and_then(|()| {
            loop {
                match self.answers.recv_timeout(DEADLINE) {
                    Ok((from, value)) if from == id => {
                        return serde_json::from_str(&value).map_err(unavailable);
                    }
                    Ok(_) => {}
                    Err(_) => return Err(unavailable("KWin did not answer")),
                }
            }
        });
        self.unload(&name);
        answer
    }

    /// Keeps the Stop button above other windows and binds the stop shortcut, until `release`.
    pub fn guard(&mut self, own_pids: &[i32]) {
        if self.guarded {
            return;
        }
        self.unload(GUARD);
        let source = format!(
            "const own = {own_pids:?};
             function lift(w) {{ if (w && own.includes(w.pid) && w.caption === '{INDICATOR}') {{ w.keepAbove = true; w.onAllDesktops = true; }} }}
             workspace.windowList().forEach(lift);
             workspace.windowAdded.connect((w) => {{ lift(w); w.captionChanged.connect(() => lift(w)); }});
             registerShortcut('Fox: stop computer control', 'Fox: stop computer control', 'Ctrl+Shift+Esc', () => callDBus('{}', '{REPLY}', 'com.t3tools.ComputerControl', 'Stop'));",
            self.name
        );
        self.guarded = self.start(GUARD, &source).is_ok();
    }

    pub fn release(&mut self) {
        if std::mem::take(&mut self.guarded) {
            self.unload(GUARD);
        }
    }

    /// Front to back.
    pub fn windows(&self) -> Result<Vec<Placed>> {
        let seen: Vec<Seen> = self.ask(
            "const area = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
             reply(workspace.stackingOrder.filter((w) => !w.desktopWindow && !w.deleted).reverse().map((w) => ({
               id: String(w.internalId), title: w.caption, class: String(w.resourceClass), file: String(w.desktopFileName),
               pid: w.pid, frame: area(w.frameGeometry), client: area(w.clientGeometry),
               active: w === workspace.activeWindow, minimized: w.minimized, normal: w.normalWindow || w.dialog,
             })));",
        )?;
        Ok(seen
            .into_iter()
            .map(|seen| {
                let id = if seen.file.is_empty() {
                    seen.class
                } else {
                    seen.file
                };
                Placed {
                    window: Window {
                        key: seen.id,
                        app: App {
                            pid: seen.pid,
                            name: super::apps::name(&id),
                            id,
                            active: seen.active,
                        },
                        title: seen.title,
                        rect: seen.frame.into(),
                        focused: seen.active,
                        minimized: seen.minimized,
                    },
                    client: seen.client.into(),
                    normal: seen.normal,
                }
            })
            .collect())
    }

    pub fn screens(&self) -> Result<Vec<(String, Rect)>> {
        #[derive(Deserialize)]
        struct Screen {
            name: String,
            area: Area,
        }
        let screens: Vec<Screen> = self.ask(
            "reply(workspace.screens.map((s) => ({ name: s.name, area: { x: s.geometry.x, y: s.geometry.y, width: s.geometry.width, height: s.geometry.height } })));",
        )?;
        Ok(screens
            .into_iter()
            .map(|screen| (screen.name, screen.area.into()))
            .collect())
    }

    pub fn raise(&self, key: &str) -> Result<()> {
        let key = serde_json::to_string(key).map_err(unavailable)?;
        let found: bool = self.ask(&format!(
            "const w = workspace.windowList().find((w) => String(w.internalId) === {key});
             if (w) {{ w.minimized = false; workspace.activeWindow = w; }} reply(Boolean(w));"
        ))?;
        if found {
            return Ok(());
        }
        Err(fail("not_found", "This window has closed."))
    }
}

pub fn write_private(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::remove_file(path);
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?
        .write_all(text.as_bytes())
}
