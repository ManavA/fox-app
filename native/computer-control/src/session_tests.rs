use super::*;
use crate::backend::{MenuBarItem, PermissionState, moves};
use crate::image::Frame;
use crate::keys::Chord;
use crate::model::{App, Permission, RawNode};
use std::cell::RefCell;
use std::rc::Rc;

const EDITOR: &str = include_str!("../fixtures/editor.json");

type Reaction = Box<dyn Fn(&mut World)>;

#[derive(Default)]
struct World {
    windows: Vec<Window>,
    menu_bar_items: Vec<(App, String, String)>,
    trees: HashMap<String, RawNode<String>>,
    log: Vec<String>,
    log_reads: Vec<String>,
    /// Apps that were asked for their windows. Each can take a second when it hangs.
    asked: Vec<String>,
    /// The app changes all the time, as with a video.
    restless: bool,
    /// A square of another shade in the picture.
    patch: Option<u8>,
    shared: bool,
    covered_by: Option<Window>,
    front: Option<i32>,
    /// Runs after the matching log entry, to play the app's reaction.
    reactions: Vec<(String, Reaction)>,
    events: usize,
    stop: Arc<AtomicBool>,
    /// Presses Stop while a window is read for the nth time from now.
    stop_on_read: Option<usize>,
    control: Option<String>,
    installed: Option<App>,
    /// Text drawn in every picture, and the shade of its pixels.
    drawn: Vec<(String, Rect)>,
    shade: u8,
    no_pictures: bool,
    /// When the user last moves the pointer, which can be after now.
    user_moved_at: Option<Instant>,
    /// Plays the app's reaction once this time has passed.
    late: Option<(Instant, Reaction)>,
}

struct Fake(Rc<RefCell<World>>);

impl Fake {
    fn did(&self, entry: String) {
        let reaction = {
            let mut world = self.0.borrow_mut();
            world.log.push(entry.clone());
            let at = world.reactions.iter().position(|(on, _)| *on == entry);
            at.map(|at| world.reactions.remove(at).1)
        };
        if let Some(reaction) = reaction {
            let mut world = self.0.borrow_mut();
            reaction(&mut world);
            world.events += 1;
        }
    }
}

fn has(node: &RawNode<String>, handle: &str) -> bool {
    node.handle == handle || node.children.iter().any(|child| has(child, handle))
}

/// Two worlds that show different text look different.
fn picture(world: &World, size: usize) -> Vec<u8> {
    let mut rgba = vec![world.shade; size];
    let drawn = format!("{:?}", world.drawn);
    rgba[..drawn.len()].copy_from_slice(drawn.as_bytes());
    if let Some(shade) = world.patch {
        for y in 600..700 {
            let start = (y * 1_600 + 800) * 4;
            rgba[start..start + 400].fill(shade);
        }
    }
    rgba
}

impl Backend for Fake {
    type Handle = String;

    fn permissions(&mut self) -> Vec<PermissionState> {
        Vec::new()
    }
    fn request(&mut self, _: Permission) -> Result<()> {
        Ok(())
    }
    fn windows(&mut self) -> Result<Vec<Window>> {
        self.windows_where(&|_| true)
    }
    fn windows_where(&mut self, wanted: &dyn Fn(&App) -> bool) -> Result<Vec<Window>> {
        let mut windows = self.0.borrow().windows.clone();
        windows.retain(|window| wanted(&window.app));
        self.0
            .borrow_mut()
            .asked
            .extend(windows.iter().map(|window| window.app.name.clone()));
        Ok(windows)
    }
    fn app_windows(&mut self, pid: i32) -> Result<Vec<Window>> {
        self.windows_where(&|app| app.pid == pid)
    }
    fn menu_bar_items(
        &mut self,
        wanted: &dyn Fn(&App) -> bool,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Vec<MenuBarItem<String>>> {
        stopped()?;
        Ok(self
            .0
            .borrow()
            .menu_bar_items
            .iter()
            .filter(|(app, _, _)| wanted(app))
            .map(|(app, name, handle)| MenuBarItem {
                app: app.clone(),
                name: name.clone(),
                handle: handle.clone(),
            })
            .collect())
    }
    fn press_menu_bar_item(
        &mut self,
        item: &MenuBarItem<String>,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<bool> {
        stopped()?;
        self.did(format!("menu bar {}", item.handle));
        Ok(true)
    }
    fn menu_bar_contents(&mut self, item: &MenuBarItem<String>) -> Option<RawNode<String>> {
        if item.handle != "timer" {
            return None;
        }
        Some(RawNode {
            handle: "menu".into(),
            role: "menu".into(),
            name: "Timer".into(),
            children: vec![RawNode {
                handle: "start".into(),
                role: "menuitem".into(),
                name: "Start timer".into(),
                children: Vec::new(),
                ..serde_json::from_str(EDITOR).unwrap()
            }],
            ..serde_json::from_str(EDITOR).unwrap()
        })
    }
    fn displays(&mut self) -> Result<Vec<Rect>> {
        Ok(vec![rect(0.0, 0.0, 1_600.0, 900.0)])
    }
    fn window_at(&mut self, _: Point) -> Result<Option<Window>> {
        let world = self.0.borrow();
        Ok(world
            .covered_by
            .clone()
            .or_else(|| world.windows.first().cloned()))
    }
    fn tree(&mut self, window: &Window) -> Result<RawNode<String>> {
        let mut world = self.0.borrow_mut();
        match world.stop_on_read {
            Some(0) => world.stop.store(true, Ordering::SeqCst),
            Some(left) => world.stop_on_read = Some(left - 1),
            None => {}
        }
        world.log_reads.push(window.key.clone());
        Ok(world.trees[&window.key].clone())
    }
    fn capture_window(&mut self, window: &Window, _: bool) -> Result<Frame> {
        self.0
            .borrow_mut()
            .log_reads
            .push(format!("picture {}", window.key));
        if self.0.borrow().no_pictures {
            return Err(crate::model::missing(Permission::ScreenRecording, "Off."));
        }
        let (width, height) = (1_600, 1_200);
        Ok(Frame {
            width,
            height,
            rgba: picture(&self.0.borrow(), width * height * 4),
            rect: window.rect,
        })
    }
    fn capture_display(&mut self, _: usize, _: &[i32], _: bool) -> Result<Frame> {
        unimplemented!()
    }
    fn read_text(&mut self, _: &Frame) -> Vec<(String, Rect)> {
        self.0.borrow().drawn.clone()
    }
    fn element(&mut self, window: &Window, handle: &String, action: &ElementAction) -> Result<()> {
        if !has(&self.0.borrow().trees[&window.key], handle) {
            return Err(fail("stale", ""));
        }
        self.did(format!("{action:?} {handle}"));
        Ok(())
    }
    fn control_at(&mut self, window: &Window, _: Point) -> Result<Option<String>> {
        self.tree(window)?;
        Ok(self.0.borrow().control.clone())
    }
    fn menu(
        &mut self,
        window: &Window,
        path: &[String],
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<()> {
        self.tree(window)?;
        stopped()?;
        self.did(format!("menu {}", path.join(">")));
        Ok(())
    }
    fn input_is_shared(&self) -> bool {
        self.0.borrow().shared
    }
    fn pointer_idle(&mut self) -> Option<Duration> {
        self.0
            .borrow()
            .user_moved_at
            .map(|at| Instant::now().saturating_duration_since(at))
    }
    fn pointer(
        &mut self,
        _: &Window,
        event: &Pointer,
        real: bool,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Via> {
        stopped()?;
        self.did(format!("{event:?}"));
        Ok(if real || self.input_is_shared() {
            Via::Pointer
        } else {
            Via::Background
        })
    }
    fn key(&mut self, _: &Window, chord: Chord) -> Result<Via> {
        self.did(format!("key {:?}", chord.key));
        Ok(Via::Background)
    }
    fn text(&mut self, _: &Window, text: &str) -> Result<Via> {
        self.did(format!("text {text}"));
        Ok(Via::Background)
    }
    fn installed(&mut self, _: &str) -> Option<App> {
        self.0.borrow().installed.clone()
    }
    fn open(&mut self, app: &str) -> Result<()> {
        self.did(format!("open {app}"));
        Ok(())
    }
    fn front_app(&mut self) -> Option<i32> {
        self.0.borrow().front
    }
    fn give_back(&mut self, pid: i32, _: Duration) {
        self.did(format!("give back {pid}"));
    }
    fn raise(&mut self, window: &Window) -> Result<()> {
        self.did(format!("raise {}", window.key));
        Ok(())
    }
    fn watch(&mut self, _: &Window) {}
    fn wait_event(&mut self, limit: Duration) -> bool {
        let mut world = self.0.borrow_mut();
        if let Some((_, reaction)) = world.late.take_if(|(at, _)| *at <= Instant::now()) {
            reaction(&mut world);
            world.events += 1;
        }
        if world.events > 0 {
            world.events -= 1;
            return true;
        }
        let restless = world.restless;
        drop(world);
        if restless {
            std::thread::sleep(Duration::from_millis(5));
            return true;
        }
        std::thread::sleep(limit.min(Duration::from_millis(5)));
        false
    }
    fn release(&mut self) {}
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

fn window(key: &str, pid: i32, app: &str, title: &str) -> Window {
    Window {
        key: key.into(),
        app: App {
            pid,
            id: format!("com.example.{app}"),
            name: app.into(),
            active: pid == 10,
        },
        title: title.into(),
        rect: rect(0.0, 0.0, 800.0, 600.0),
        focused: true,
        minimized: false,
    }
}

fn setup(change: impl FnOnce(&mut World)) -> (Session<Fake>, Rc<RefCell<World>>) {
    let mut world = World {
        windows: vec![
            window("main", 10, "Notes", "Notes"),
            window("fox", 40, "Fox", "Fox"),
        ],
        ..World::default()
    };
    for key in ["main", "fox"] {
        world
            .trees
            .insert(key.into(), serde_json::from_str(EDITOR).unwrap());
    }
    change(&mut world);
    let world = Rc::new(RefCell::new(world));
    let own = Own {
        pids: vec![40],
        ..Own::default()
    };
    let stop = world.borrow().stop.clone();
    let session = Session::new(Fake(world.clone()), own, stop);
    (session, world)
}

fn act(session: &mut Session<Fake>, input: Value) -> Value {
    session
        .act(&serde_json::from_value(input).unwrap())
        .unwrap()
}

#[test]
fn a_batch_acts_on_elements_and_returns_only_what_changed() {
    let (mut session, world) = setup(|world| {
        world.reactions.push((
            "Press pin".into(),
            Box::new(|world| {
                world.trees.get_mut("main").unwrap().children[3]
                    .states
                    .checked = Some(true);
            }),
        ));
    });
    session.look(&LookInput::default()).unwrap();
    let out = act(
        &mut session,
        json!({"steps": [
            {"do": "set", "on": "e5", "text": "Shopping"},
            {"do": "click", "on": "Pin to top"},
        ]}),
    );
    assert_eq!(world.borrow().log, ["Set(\"Shopping\") title", "Press pin"]);
    assert_eq!(out["done"], 2);
    assert_eq!(out["changes"], "~ e7 checkbox \"Pin to top\" (on)");
    assert!(out.get("used_real_pointer").is_none());
}

#[test]
fn a_batch_stops_at_the_first_failed_step() {
    let (mut session, world) = setup(|_| {});
    let out = act(
        &mut session,
        json!({"steps": [
            {"do": "click", "on": "New note"},
            {"do": "click", "on": "Share"},
            {"do": "click", "on": "Pin to top"},
        ]}),
    );
    assert_eq!(world.borrow().log, ["Press new"]);
    assert_eq!(out["done"], 1);
    assert_eq!(out["failed"]["step"], 2);
    assert_eq!(out["failed"]["code"], "disabled");
}

#[test]
fn a_named_element_may_appear_during_the_batch() {
    let (mut session, world) = setup(|world| {
        world.reactions.push((
            "Press new".into(),
            Box::new(|world| {
                let mut dialog = world.trees["main"].clone();
                dialog.children.truncate(2);
                dialog.children[0].children[0].handle = "create".into();
                dialog.children[0].children[0].name = "Create".into();
                world.trees.insert("dialog".into(), dialog);
                world.windows[0].focused = false;
                world
                    .windows
                    .push(window("dialog", 10, "Notes", "New note"));
            }),
        ));
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}, {"do": "click", "on": "button Create"}]}),
    );
    assert_eq!(world.borrow().log, ["Press new", "Press create"]);
    assert_eq!(out["window"]["title"], "New note");
}

#[test]
fn an_unfocused_target_window_stays_the_target() {
    let (mut session, _) = setup(|world| {
        world.windows[0].focused = false;
        world
            .windows
            .push(window("other", 10, "Notes", "Other note"));
        let tree = world.trees["main"].clone();
        world.trees.insert("other".into(), tree);
    });
    let listed = session.list(&ListInput::default()).unwrap();
    assert_eq!(listed["apps"][0]["windows"][0]["id"], "w1");
    let out = act(
        &mut session,
        json!({"window": "w1", "steps": [{"do": "click", "on": "New note"}]}),
    );
    assert_eq!(out["window"]["id"], "w1");
}

#[test]
fn a_rebuilt_element_is_found_again_and_a_lost_one_is_reported() {
    let (mut session, world) = setup(|_| {});
    session.look(&LookInput::default()).unwrap();
    world.borrow_mut().trees.get_mut("main").unwrap().children[3].handle = "pin-2".into();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "e7"}]}),
    );
    assert_eq!(world.borrow().log, ["Press pin-2"]);
    assert_eq!(out["done"], 1);
    world
        .borrow_mut()
        .trees
        .get_mut("main")
        .unwrap()
        .children
        .remove(3);
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "e7"}]}),
    );
    assert_eq!(out["failed"]["code"], "not_found");
}

#[test]
fn two_elements_with_one_name_need_an_id() {
    let (mut session, world) = setup(|world| {
        let tree = world.trees.get_mut("main").unwrap();
        let mut copy = tree.children[3].clone();
        copy.handle = "pin-copy".into();
        tree.children.push(copy);
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "Pin to top"}]}),
    );
    assert_eq!(out["failed"]["code"], "ambiguous");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn coordinates_follow_the_last_screenshot() {
    let (mut session, world) = setup(|_| {});
    let click = json!({"steps": [{"do": "click", "x": 631.5, "y": 473.5}]});
    let out = act(&mut session, click.clone());
    assert_eq!(out["failed"]["code"], "invalid");
    let look = session
        .look(&LookInput {
            picture: Some("a colour".into()),
            max_edge: Some(1_280),
            ..LookInput::default()
        })
        .unwrap();
    assert_eq!(look["screenshot"]["width"], 1_263);
    assert_eq!(look["screenshot"]["height"], 947);
    let out = act(&mut session, click);
    assert_eq!(out["done"], 1);
    assert!(world.borrow().log[0].contains("at: Point { x: 400.0, y: 300.0 }"));
}

#[test]
fn refuses_foxs_own_windows_and_access_dialogs() {
    let (mut session, world) = setup(|world| {
        let mut portal = window("portal", 50, "xdg-desktop-portal-kde", "Remote control");
        portal.app.id = "xdg-desktop-portal-kde".into();
        world.windows.push(portal);
        let tree = world.trees["main"].clone();
        world.trees.insert("portal".into(), tree);
    });
    for app in ["Fox", "xdg-desktop-portal-kde"] {
        let out = act(
            &mut session,
            json!({"app": app, "steps": [{"do": "click", "on": "New note"}]}),
        );
        assert_eq!(out["failed"]["code"], "refused", "{app}");
    }
    let out = act(
        &mut session,
        json!({"steps": [{"do": "open", "app": "com.apple.systempreferences"}]}),
    );
    assert_eq!(out["failed"]["code"], "refused");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn the_real_pointer_never_lands_on_a_dialog_that_covers_the_window() {
    let (mut session, world) = setup(|world| {
        world.shared = true;
        world.covered_by = Some(window(
            "agent",
            51,
            "polkit-kde-authentication-agent-1",
            "Password",
        ));
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note", "button": "right"}]}),
    );
    assert_eq!(out["failed"]["code"], "refused");
    assert_eq!(world.borrow().log, ["raise main"]);
}

#[test]
fn says_when_the_real_pointer_was_used() {
    let (mut session, _) = setup(|_| {});
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note", "foreground": true}]}),
    );
    assert_eq!(out["used_real_pointer"], true);
}

#[test]
fn a_step_with_the_real_pointer_waits_until_the_user_rests() {
    let until = Instant::now() + Duration::from_millis(300);
    let (mut session, world) = setup(|world| world.user_moved_at = Some(until));
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note", "foreground": true}]}),
    );
    assert_eq!(out["done"], 1);
    assert!(until.elapsed() >= POINTER_REST);
    let waited = out["waited_for_user"].as_str().unwrap();
    assert!(waited.contains("moving the pointer"), "{waited}");
    assert_eq!(world.borrow().log.len(), 2);
}

#[test]
fn a_step_in_the_background_goes_on_while_the_user_moves_the_pointer() {
    let (mut session, _) = setup(|world| {
        world.user_moved_at = Some(Instant::now() + Duration::from_secs(60));
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}]}),
    );
    assert_eq!(out["done"], 1);
    assert!(out.get("waited_for_user").is_none());
}

#[test]
fn stop_ends_the_wait_for_the_user() {
    let (mut session, world) = setup(|world| {
        world.user_moved_at = Some(Instant::now() + Duration::from_secs(60));
    });
    let cancelled = session.cancelled.clone();
    let stopper = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        cancelled.store(true, Ordering::Relaxed);
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note", "foreground": true}]}),
    );
    stopper.join().unwrap();
    assert_eq!(out["failed"]["code"], "stopped");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn a_drag_passes_the_points_on_its_way() {
    let (mut session, world) = setup(|_| {});
    session
        .look(&serde_json::from_value(json!({"app": "Notes", "picture": "to draw"})).unwrap())
        .unwrap();
    let out = act(
        &mut session,
        json!({"app": "Notes", "picture": "drawing", "steps": [
            {"do": "drag", "x": 100, "y": 100, "through": [[200, 100], [200, 200]], "to": {"x": 100, "y": 200}},
        ]}),
    );
    assert_eq!(out["done"], 1, "{out}");
    let log = world.borrow().log.join("\n");
    assert_eq!(log.matches("Point {").count(), 4, "{log}");
    let outside = act(
        &mut session,
        json!({"app": "Notes", "steps": [
            {"do": "drag", "x": 100, "y": 100, "through": [[9_000, 100]], "to": {"x": 100, "y": 200}},
        ]}),
    );
    assert_eq!(outside["failed"]["code"], "invalid", "{outside}");
}

#[test]
fn a_path_keeps_its_corners_and_stays_short_enough() {
    let at = |x: f64, y: f64| Point { x, y };
    let line = moves(&[at(0.0, 0.0), at(120.0, 0.0)]);
    assert_eq!(line.len(), 12);
    let corner = moves(&[at(0.0, 0.0), at(100.0, 0.0), at(100.0, 50.0)]);
    assert!(corner.contains(&at(100.0, 0.0)));
    assert_eq!(corner.last(), Some(&at(100.0, 50.0)));
    let long: Vec<_> = (0..258)
        .map(|n| at(f64::from(n % 2) * 900.0, 0.0))
        .collect();
    assert!(moves(&long).len() <= 600);
    assert!(Pointer::Drag { path: long }.points().len() <= 12);
}

#[test]
fn stop_ends_the_batch_and_reads_nothing_more() {
    let (mut session, world) = setup(|_| {});
    session.cancelled.store(true, Ordering::Relaxed);
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}]}),
    );
    assert_eq!(out["failed"]["code"], "stopped");
    assert!(out.get("changes").is_none());
    assert!(world.borrow().log.is_empty());
}

#[test]
fn stop_ends_a_wait() {
    let (mut session, _) = setup(|_| {});
    let cancelled = session.cancelled.clone();
    let stopper = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        cancelled.store(true, Ordering::Relaxed);
    });
    let start = Instant::now();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "wait", "text": "Never", "timeout_ms": 30_000}]}),
    );
    stopper.join().unwrap();
    assert_eq!(out["failed"]["code"], "stopped");
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn a_typed_password_is_not_echoed() {
    let (mut session, _) = setup(|world| {
        world.reactions.push((
            "Set(\"hunter2\") code".into(),
            Box::new(|world| {
                world.trees.get_mut("main").unwrap().children[2].value = Some("hunter2".into());
            }),
        ));
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "set", "on": "Lock code", "text": "hunter2"}]}),
    );
    assert_eq!(out["done"], 1);
    assert_eq!(out["typed_into_a_password_field"], json!([1]));
    assert!(!out.to_string().contains("hunter2"));
}

#[test]
fn without_limits_a_sign_in_window_can_be_used_and_the_limit_comes_back() {
    let (mut session, world) = setup(|world| {
        world.windows[0] = window("main", 10, "com.apple.SecurityAgent", "Sign in");
    });
    let step = json!({"steps": [{"do": "set", "on": "Lock code", "text": "hunter2"}]});
    let input = || serde_json::from_value(step.clone()).unwrap();
    assert!(session.look(&LookInput::default()).is_err());
    session.set_no_limits(true);
    let seen = session.look(&LookInput::default()).unwrap();
    assert!(
        seen["note"]
            .as_str()
            .unwrap()
            .contains("only from a person")
    );
    let out = session.act(&input()).unwrap();
    assert_eq!(out["done"], 1);
    assert!(!out.to_string().contains("hunter2"));
    world.borrow_mut().log.clear();
    session.set_no_limits(false);
    assert_eq!(session.act(&input()).unwrap()["failed"]["code"], "refused");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn ids_from_an_earlier_agent_do_not_work() {
    let (mut session, world) = setup(|_| {});
    session.look(&LookInput::default()).unwrap();
    session.release();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "e3"}]}),
    );
    assert_eq!(out["failed"]["code"], "not_found");
    assert!(world.borrow().log.is_empty());
}

fn labelled(handle: &str, role: &str) -> RawNode<String> {
    serde_json::from_value(json!({
        "handle": handle, "role": role, "name": "Rows",
        "rect": { "x": 10.0, "y": 10.0, "width": 100.0, "height": 100.0 }
    }))
    .unwrap()
}

#[test]
fn a_scroll_step_picks_the_element_that_scrolls() {
    let (mut session, world) = setup(|world| {
        let tree = world.trees.get_mut("main").unwrap();
        tree.children.push(labelled("rows-area", "scroll"));
        tree.children.push(labelled("rows-header", "button"));
    });
    let answer = act(
        &mut session,
        json!({ "app": "Notes", "steps": [{ "do": "scroll", "on": "Rows" }] }),
    );
    assert!(answer.get("failed").is_none(), "{answer}");
    assert!(world.borrow().log[0].starts_with("Scroll"));

    let answer = act(
        &mut session,
        json!({ "app": "Notes", "steps": [{ "do": "click", "on": "Rows" }] }),
    );
    assert_eq!(answer["failed"]["code"], "ambiguous");
}

#[test]
fn a_background_click_that_changes_nothing_is_not_reported_as_done_for_sure() {
    let (mut session, _) = setup(|_| {});
    session
        .look(&serde_json::from_value(json!({ "app": "Notes", "picture": "a colour" })).unwrap())
        .unwrap();
    let answer = act(
        &mut session,
        json!({ "steps": [{ "do": "click", "x": 5, "y": 5 }] }),
    );
    assert_eq!(answer["unconfirmed"], true);
    assert!(answer["changes"].as_str().unwrap().contains("not known"));
}

#[test]
fn listing_apps_also_reads_the_window_behind_fox() {
    let (mut session, world) = setup(|world| {
        world.windows[0].app.active = false;
        world.windows[1].app.active = true;
        world.windows.reverse();
        world.windows.push(window("back", 11, "Mail", "Mail"));
    });
    let out = session.list(&ListInput::default()).unwrap();
    assert_eq!(out["front"]["app"], "Notes");
    assert!(
        out["front"]["screen_text"]
            .as_str()
            .unwrap()
            .contains("Notes")
    );

    let answer = act(
        &mut session,
        json!({ "steps": [{ "do": "menu", "path": ["File", "Save"] }] }),
    );
    assert_eq!(answer["window"]["app"], "Notes");
    assert_eq!(world.borrow().log, ["menu File>Save"]);
}

#[test]
fn listing_apps_does_not_read_fox_or_an_access_dialog() {
    let (mut session, _) = setup(|world| {
        world.windows[0].app.id = "com.apple.SecurityAgent".into();
        world.windows[0].app.active = true;
    });
    for app in [None, Some("Fox".to_owned())] {
        let out = session.list(&ListInput { app }).unwrap();
        assert!(out.get("front").is_none(), "{out}");
    }
}

#[test]
fn an_app_that_jumps_to_the_front_gives_it_back() {
    let jumps = |world: &mut World| {
        world.front = Some(77);
        world.reactions.push((
            "menu File>Print".into(),
            Box::new(|world| world.front = Some(10)),
        ));
    };
    let step = json!({ "do": "menu", "path": ["File", "Print"] });
    let (mut session, world) = setup(jumps);
    act(&mut session, json!({ "app": "Notes", "steps": [step] }));
    assert_eq!(world.borrow().log, ["menu File>Print", "give back 77"]);

    let mut asked = step;
    asked["foreground"] = json!(true);
    let (mut session, world) = setup(jumps);
    act(&mut session, json!({ "app": "Notes", "steps": [asked] }));
    assert_eq!(world.borrow().log, ["raise main", "menu File>Print"]);
}

#[test]
fn an_empty_field_counts_as_left_out() {
    let input: LookInput =
        serde_json::from_value(json!({ "app": "Notes", "window": "", "find": " ", "inside": "" }))
            .unwrap();
    assert!(input.window.is_none() && input.find.is_none() && input.inside.is_none());
    assert_eq!(input.app.as_deref(), Some("Notes"));
}

#[test]
fn setting_a_choice_picks_the_option() {
    let choice = |value: &str, open: bool| -> RawNode<String> {
        let item = |name: &str| json!({ "handle": name, "role": "menuitem", "name": name, "abilities": ["press"] });
        let options = if open {
            json!([item("Small"), item("Large")])
        } else {
            json!([])
        };
        serde_json::from_value(json!({
            "handle": "size", "role": "choice", "name": "Size", "value": value,
            "abilities": ["press"], "children": options
        }))
        .unwrap()
    };
    let shows = |node: RawNode<String>| -> Reaction {
        Box::new(move |world| {
            let children = &mut world.trees.get_mut("main").unwrap().children;
            *children.last_mut().unwrap() = node.clone();
        })
    };
    let prepare = || {
        setup(|world| {
            let tree = world.trees.get_mut("main").unwrap();
            tree.children.push(choice("Small", false));
            world
                .reactions
                .push(("Press size".into(), shows(choice("Small", true))));
            world
                .reactions
                .push(("Press Large".into(), shows(choice("Large", false))));
        })
    };
    let set = |text: &str| json!({ "app": "Notes", "steps": [{ "do": "set", "on": "Size", "text": text }] });

    let (mut session, world) = prepare();
    let answer = act(&mut session, set("large"));
    assert!(answer.get("failed").is_none(), "{answer}");
    assert_eq!(world.borrow().log, ["Press size", "Press Large"]);

    let (mut session, world) = prepare();
    let answer = act(&mut session, set("Huge"));
    let message = answer["failed"]["message"].as_str().unwrap();
    assert!(message.contains("Small, Large"), "{message}");
    assert_eq!(world.borrow().log.last().unwrap(), "key Escape");
}

#[test]
fn setting_a_button_is_refused_instead_of_typing_elsewhere() {
    let (mut session, world) = setup(|_| {});
    let answer = act(
        &mut session,
        json!({ "app": "Notes", "steps": [{ "do": "set", "on": "New note", "text": "x" }] }),
    );
    assert_eq!(answer["failed"]["code"], "unsupported");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn a_refused_window_is_neither_read_nor_pictured() {
    let (mut session, world) = setup(|world| {
        let mut dialog = window("ask", 50, "kde", "Remote control requested");
        dialog.app.id = "org.freedesktop.impl.portal.desktop.kde".into();
        world.windows.push(dialog);
        let tree = world.trees["main"].clone();
        world.trees.insert("ask".into(), tree);
    });
    for app in ["kde", "Fox"] {
        for input in [
            json!({"app": app}),
            json!({"app": app, "picture": "a colour"}),
            json!({"app": app, "find": "Share"}),
            json!({"app": app, "region": {"x": 0, "y": 0, "width": 9, "height": 9}}),
        ] {
            let error = session
                .look(&serde_json::from_value(input).unwrap())
                .unwrap_err();
            assert_eq!(error.code, "refused", "{app}");
        }
        let out = act(
            &mut session,
            json!({"app": app, "picture": "a colour", "steps": [{"do": "click", "on": "Share"}]}),
        );
        assert_eq!(out["failed"]["code"], "refused");
        assert!(out.get("changes").is_none() && out.get("screenshot").is_none());
    }
    assert!(world.borrow().log_reads.is_empty());
    assert!(world.borrow().log.is_empty());
}

fn with_settings_in_front(world: &mut World) {
    let mut settings = window("settings", 50, "System Settings", "Privacy & Security");
    settings.app.id = "com.apple.systempreferences".into();
    world.windows[0].focused = false;
    world.windows[0].app.active = false;
    settings.app.active = true;
    settings.focused = true;
    world.windows.insert(0, settings);
    let tree = world.trees["main"].clone();
    world.trees.insert("settings".into(), tree);
}

#[test]
fn a_look_without_a_name_passes_over_an_app_only_the_user_may_use() {
    let (mut session, world) = setup(with_settings_in_front);
    let open = LookInput::default();
    let out = session.look(&open).unwrap();
    assert_eq!(out["window"]["app"], "Notes");
    let left_out = out["left_out"].as_str().unwrap();
    assert!(left_out.contains("System Settings") && left_out.contains("`app`"));
    assert!(!left_out.contains('\n'));

    let named: LookInput = serde_json::from_value(json!({"app": "System Settings"})).unwrap();
    assert_eq!(session.look(&named).unwrap_err().code, "refused");
    assert_eq!(session.look(&open).unwrap()["window"]["app"], "Notes");
    assert!(
        world
            .borrow()
            .log_reads
            .iter()
            .all(|read| !read.contains("settings"))
    );
}

#[test]
fn a_look_with_only_a_protected_app_open_says_how_to_go_on() {
    let (mut session, world) = setup(|world| {
        with_settings_in_front(world);
        world.windows.retain(|window| window.key != "main");
    });
    let error = session.look(&LookInput::default()).unwrap_err();
    assert_eq!(error.code, "not_found");
    assert!(error.message.contains("System Settings") && error.message.contains("open step"));
    assert!(world.borrow().log_reads.is_empty());
}

#[test]
fn a_terminal_can_be_looked_at_but_not_used_or_opened() {
    let (mut session, world) = setup(|world| {
        world.windows[0].app.id = "org.kde.konsole".into();
    });
    let input = serde_json::from_value(json!({"app": "Notes"})).unwrap();
    assert!(session.look(&input).unwrap()["screen_text"].is_string());
    for step in [
        json!({"do": "type", "text": "y"}),
        json!({"do": "key", "keys": "enter"}),
        json!({"do": "click", "on": "New note"}),
        json!({"do": "focus"}),
        json!({"do": "open", "app": "Notes"}),
        json!({"do": "open", "app": "konsole"}),
    ] {
        let out = act(&mut session, json!({"steps": [step]}));
        assert_eq!(out["failed"]["code"], "refused");
    }
    world.borrow_mut().installed = Some(App {
        pid: -1,
        id: "org.kde.konsole".into(),
        name: "Konsole".into(),
        active: false,
    });
    let out = act(
        &mut session,
        json!({"steps": [{"do": "open", "app": "kons"}]}),
    );
    assert_eq!(out["failed"]["code"], "refused");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn stop_during_a_lookup_prevents_the_action_it_was_for() {
    for step in [
        json!({"do": "click", "on": "New note"}),
        json!({"do": "click", "x": 5, "y": 5}),
        json!({"do": "menu", "path": ["File", "Save"]}),
        json!({"do": "set", "on": "Title", "text": "x"}),
        json!({"do": "focus", "on": "Title"}),
        json!({"do": "scroll", "on": "New note"}),
        json!({"do": "type", "on": "Title", "text": "x"}),
    ] {
        let (mut session, world) = setup(|world| world.control = Some("new".into()));
        let shot = serde_json::from_value(json!({"picture": "a colour"})).unwrap();
        session.look(&shot).unwrap();
        world.borrow_mut().stop_on_read = Some(0);
        let out = act(&mut session, json!({"steps": [step]}));
        assert_eq!(out["failed"]["code"], "stopped", "{step}");
        assert!(world.borrow().log.is_empty(), "{step}");
    }
}

#[test]
fn stop_while_a_lost_element_is_found_again_prevents_the_press() {
    let (mut session, world) = setup(|_| {});
    session.look(&LookInput::default()).unwrap();
    {
        let mut world = world.borrow_mut();
        world.trees.get_mut("main").unwrap().children[3].handle = "pin-2".into();
        world.stop_on_read = Some(0);
    }
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "e7"}]}),
    );
    assert_eq!(out["failed"]["code"], "stopped");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn nothing_is_read_after_stop() {
    let (mut session, world) = setup(|world| {
        world.reactions.push((
            "Press new".into(),
            Box::new(|world| world.stop.store(true, Ordering::SeqCst)),
        ));
    });
    session.look(&LookInput::default()).unwrap();
    world.borrow_mut().log_reads.clear();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}, {"do": "click", "on": "e7"}]}),
    );
    assert!(out.get("changes").is_none());
    let reads = world.borrow().log_reads.len();
    assert!(session.look(&LookInput::default()).is_err());
    assert!(session.list(&ListInput::default()).is_err());
    assert_eq!(world.borrow().log_reads.len(), reads);
}

/// A window that draws everything itself, such as a Flutter app or a remote desktop.
fn canvas(change: impl FnOnce(&mut World)) -> (Session<Fake>, Rc<RefCell<World>>) {
    setup(|world| {
        world.windows[0] = window("main", 10, "RustDesk", "Other computer");
        let root = world.trees.get_mut("main").unwrap();
        root.children.truncate(1);
        root.children.push(RawNode {
            role: "group".into(),
            name: String::new(),
            rect: Some(rect(0.0, 40.0, 800.0, 560.0)),
            children: Vec::new(),
            ..labelled("view", "group")
        });
        change(world);
    })
}

#[test]
fn a_window_that_says_little_brings_its_picture_and_the_text_in_it() {
    let (mut session, world) = canvas(|world| {
        world.drawn = vec![("Connect".into(), rect(100.0, 300.0, 80.0, 20.0))];
    });
    let list = session.list(&ListInput::default()).unwrap();
    assert_eq!(list["screenshot"]["width"], 1_263);
    assert_eq!(list["front"]["remote"], true);
    let text = list["front"]["screen_text"].as_str().unwrap();
    assert!(text.ends_with("t1 seen \"Connect\""), "{text}");
    let note = list["note"].as_str().unwrap();
    assert!(note.contains("another computer") && note.contains("text read"));
    let blind = session
        .look(&serde_json::from_value(json!({ "picture": "none" })).unwrap())
        .unwrap();
    assert!(blind.get("screenshot").is_none());
    assert!(blind["screen_text"].as_str().unwrap().contains("t1 seen"));

    for on in ["t1", "connect", "seen \"Connect\""] {
        world.borrow_mut().log.clear();
        act(&mut session, json!({"steps": [{"do": "click", "on": on}]}));
        let log = world.borrow().log.join("");
        assert!(log.contains("Point { x: 140.0, y: 310.0 }"), "{on}: {log}");
    }
}

#[test]
fn a_window_without_readable_text_says_so() {
    let (mut session, _) = canvas(|_| {});
    let look = session.look(&LookInput::default()).unwrap();
    assert!(
        look["note"]
            .as_str()
            .unwrap()
            .contains("cannot read this window")
    );
    assert_eq!(look["screenshot"]["height"], 947);
}

#[test]
fn a_background_click_without_effect_is_remembered_for_the_window() {
    let (mut session, world) = canvas(|_| {});
    session.look(&LookInput::default()).unwrap();
    let click = json!({"steps": [{"do": "click", "x": 10, "y": 200}]});
    let out = act(&mut session, click.clone());
    assert_eq!(out["unconfirmed"], true);
    assert!(out.get("screenshot").is_none());
    assert_eq!(out["window"]["background_clicks"], "ignored");
    assert!(out["changes"].as_str().unwrap().contains("foreground"));

    let real = json!({"steps": [{"do": "click", "x": 10, "y": 200, "foreground": true}]});
    world.borrow_mut().shade = 200;
    let out = act(&mut session, real);
    assert_eq!(out["screenshot"]["width"], 1_263);
    assert_eq!(out["window"]["background_clicks"], "ignored");

    world.borrow_mut().shade = 100;
    let out = act(&mut session, click);
    assert!(out["window"].get("background_clicks").is_none());
    let quiet = json!({"picture": "none", "steps": [{"do": "click", "x": 10, "y": 200}]});
    world.borrow_mut().shade = 50;
    assert!(act(&mut session, quiet).get("screenshot").is_none());
}

#[test]
fn waiting_finds_text_that_is_only_drawn() {
    let (mut session, _) = canvas(|world| {
        world.reactions.push((
            "text go".into(),
            Box::new(|world| {
                world.shade = 90;
                world.drawn = vec![("Connected to office".into(), rect(0.0, 90.0, 90.0, 20.0))]
            }),
        ));
    });
    session.look(&LookInput::default()).unwrap();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "type", "text": "go"}, {"do": "wait", "text": "connected"}]}),
    );
    assert_eq!(out["done"], 2);
    assert!(
        out["changes"]
            .as_str()
            .unwrap()
            .contains("seen \"Connected to office\"")
    );
}

#[test]
fn an_ordinary_window_brings_no_picture() {
    let (mut session, world) = setup(|_| {});
    let list = session.list(&ListInput::default()).unwrap();
    assert!(list.get("screenshot").is_none() && list.get("note").is_none());
    act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}]}),
    );
    assert!(
        !world
            .borrow()
            .log_reads
            .iter()
            .any(|read| read.starts_with("picture"))
    );
}

#[test]
fn without_pictures_it_does_not_claim_to_have_seen_a_change() {
    let (mut session, _) = setup(|world| {
        world.no_pictures = true;
        world.trees.get_mut("main").unwrap().children.clear();
    });
    session.look(&LookInput::default()).unwrap();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "key", "keys": "space"}]}),
    );
    assert_eq!(out["screenshot_failed"], "Off.");
    let changes = out["changes"].as_str().unwrap();
    assert!(changes.contains("cannot tell"), "{changes}");
}

#[test]
fn a_button_that_acts_a_moment_later_is_not_reported_as_unchanged() {
    let (mut session, _) = setup(|world| {
        world.reactions.push((
            "Press pin".into(),
            Box::new(|world| {
                let check: Reaction = Box::new(|world| {
                    world.trees.get_mut("main").unwrap().children[3]
                        .states
                        .checked = Some(true);
                });
                world.late = Some((Instant::now() + Duration::from_millis(300), check));
            }),
        ));
    });
    session.look(&LookInput::default()).unwrap();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "Pin to top"}]}),
    );
    let changes = out["changes"].as_str().unwrap();
    assert!(changes.contains("Pin to top"), "{changes}");
}

fn drawn(words: &str, y: f64) -> (String, Rect) {
    (words.into(), rect(100.0, y, 80.0, 20.0))
}

fn click_on(session: &mut Session<Fake>, on: &str) -> Value {
    act(session, json!({"steps": [{"do": "click", "on": on}]}))
}

#[test]
fn a_click_on_read_text_goes_where_the_text_is_now() {
    let (mut session, world) = canvas(|world| world.drawn = vec![drawn("Save", 300.0)]);
    session.look(&LookInput::default()).unwrap();
    world.borrow_mut().drawn = vec![drawn("Delete", 300.0), drawn("Save", 400.0)];
    click_on(&mut session, "Save");
    let log = world.borrow().log.join("");
    assert!(
        log.contains("y: 410.0") && !log.contains("y: 310.0"),
        "{log}"
    );
}

#[test]
fn an_id_of_text_that_is_gone_clicks_nothing_and_lists_the_new_text() {
    let (mut session, world) = canvas(|world| world.drawn = vec![drawn("Save", 300.0)]);
    session.look(&LookInput::default()).unwrap();
    world.borrow_mut().drawn = vec![drawn("Delete", 300.0)];
    let out = click_on(&mut session, "t1");
    assert_eq!(out["failed"]["code"], "stale");
    let message = out["failed"]["message"].as_str().unwrap();
    assert!(message.contains("t2 seen \"Delete\""), "{message}");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn text_that_appears_twice_is_clicked_by_id_only_while_nothing_moved() {
    let (mut session, world) = canvas(|world| {
        world.drawn = vec![drawn("Open", 100.0), drawn("Open", 200.0)];
    });
    session.look(&LookInput::default()).unwrap();
    assert_eq!(
        click_on(&mut session, "Open")["failed"]["code"],
        "ambiguous"
    );
    assert!(world.borrow().log.is_empty());
    // Read again, text is found a few points off.
    world.borrow_mut().drawn = vec![drawn("Open", 103.0), drawn("Open", 197.0)];
    assert_eq!(click_on(&mut session, "t2")["done"], 1);
    world.borrow_mut().log.clear();
    world.borrow_mut().drawn = vec![drawn("Open", 200.0), drawn("Open", 300.0)];
    assert_eq!(click_on(&mut session, "t2")["failed"]["code"], "stale");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn text_that_appears_twice_keeps_its_id_while_a_clock_changes() {
    let (mut session, world) = canvas(|world| {
        world.drawn = vec![
            drawn("12:00:00 PM", 70.0),
            drawn("Open", 100.0),
            drawn("Open", 200.0),
            drawn("3 of 9 sent", 400.0),
        ];
    });
    session.look(&LookInput::default()).unwrap();
    for second in 1..4 {
        world.borrow_mut().log.clear();
        world.borrow_mut().drawn = vec![
            drawn(&format!("12:00:0{second} PM"), 70.0),
            drawn("Open", 101.0),
            drawn("Open", 199.0),
            drawn(&format!("{} of 9 sent", second + 3), 400.0),
        ];
        assert_eq!(click_on(&mut session, "t3")["done"], 1);
        let log = world.borrow().log.join("");
        assert!(log.contains("y: 209.0"), "{log}");
    }
}

#[test]
fn a_repeated_button_whose_row_is_another_one_is_not_clicked_by_its_old_id() {
    let rows = |names: [&str; 2]| {
        vec![
            drawn(names[0], 100.0),
            (String::from("Delete"), rect(300.0, 100.0, 80.0, 20.0)),
            drawn(names[1], 200.0),
            (String::from("Delete"), rect(300.0, 200.0, 80.0, 20.0)),
        ]
    };
    // Scrolled by one row, sorted the other way, turned to the next page, and rows named by times.
    for (before, after) in [
        (["Alice", "Bob"], ["Bob", "Carol"]),
        (["Alice", "Bob"], ["Bob", "Alice"]),
        (["Alice", "Bob"], ["Carol", "Dave"]),
        (["10:00", "11:00"], ["14:00", "15:00"]),
        (["", ""], ["Alice", "Bob"]),
    ] {
        let (mut session, world) = canvas(|world| {
            world.drawn = rows(before);
            world.drawn.retain(|(words, _)| !words.is_empty());
        });
        session.look(&LookInput::default()).unwrap();
        world.borrow_mut().drawn = rows(after);
        let last = if before[0].is_empty() { "t2" } else { "t4" };
        assert_eq!(click_on(&mut session, last)["failed"]["code"], "stale");
        assert!(world.borrow().log.is_empty());
    }
}

#[test]
fn each_step_of_a_list_reads_the_text_again() {
    let (mut session, world) = canvas(|world| {
        world.drawn = vec![drawn("Next", 100.0), drawn("Save", 300.0)];
    });
    session.look(&LookInput::default()).unwrap();
    session.look(&LookInput::default()).unwrap();
    let first = {
        click_on(&mut session, "Next");
        world.borrow().log[0].clone()
    };
    world.borrow_mut().log.clear();
    world.borrow_mut().reactions.push((
        first,
        Box::new(|world| world.drawn = vec![drawn("Delete", 300.0), drawn("Save", 400.0)]),
    ));
    act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "Next"}, {"do": "click", "on": "Save"}]}),
    );
    let last = world.borrow().log.last().unwrap().clone();
    assert!(last.contains("y: 410.0"), "{last}");
}

#[test]
fn a_real_element_wins_over_text_read_from_a_picture() {
    let (mut session, world) = canvas(|world| world.drawn = vec![drawn("Pin to top", 300.0)]);
    session.look(&LookInput::default()).unwrap();
    let real: RawNode<String> = serde_json::from_str(EDITOR).unwrap();
    world.borrow_mut().trees.insert("main".into(), real);
    click_on(&mut session, "Pin to top");
    assert_eq!(world.borrow().log, ["Press pin"]);
}

#[test]
fn words_that_are_gone_bring_the_text_that_is_there_now() {
    let (mut session, world) = canvas(|world| world.drawn = vec![drawn("Save", 300.0)]);
    session.look(&LookInput::default()).unwrap();
    world.borrow_mut().drawn = vec![drawn("Delete", 300.0)];
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "Save", "timeout_ms": 50}]}),
    );
    let message = out["failed"]["message"].as_str().unwrap();
    assert!(message.contains("seen \"Delete\""), "{message}");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn reads_only_the_title_of_foxs_own_test_window() {
    let (mut session, world) = setup(|world| {
        world
            .windows
            .push(window("fake", 10, "Notes", "Fox test 1111"));
    });
    assert_eq!(session.test_title().unwrap(), None);
    world
        .borrow_mut()
        .windows
        .push(window("test", 40, "Fox", "Fox test 4821"));
    assert_eq!(
        session.test_title().unwrap().as_deref(),
        Some("Fox test 4821")
    );
    assert!(world.borrow().log.is_empty());
    assert!(world.borrow().log_reads.is_empty());
}

/// Three rows of a list that keeps only what it shows.
fn page(first: usize) -> RawNode<String> {
    let rows: Vec<Value> = (first..first + 3)
        .map(|row| {
            json!({ "handle": format!("row{row}"), "role": "row", "name": format!("Song {row}"),
                "rect": { "x": 0, "y": 100 + 50 * (row - first), "width": 800, "height": 40 } })
        })
        .collect();
    let next = json!({ "handle": "next", "role": "button", "name": "Next", "abilities": ["press"],
        "rect": { "x": 0, "y": 500, "width": 80, "height": 40 } });
    serde_json::from_value(json!({
        "handle": "window", "role": "window", "name": "Songs",
        "rect": { "x": 0, "y": 0, "width": 800, "height": 600 },
        "children": rows.into_iter().chain([next]).collect::<Vec<_>>(),
    }))
    .unwrap()
}

/// Each press of Next shows the next three songs, up to the twelfth.
fn songs() -> (Session<Fake>, Rc<RefCell<World>>) {
    let (mut session, world) = setup(|world| {
        world.trees.insert("main".into(), page(1));
        for first in [4, 7, 10] {
            world.reactions.push((
                "Press next".into(),
                Box::new(move |world| {
                    world.trees.insert("main".into(), page(first));
                }),
            ));
        }
    });
    session.look(&LookInput::default()).unwrap();
    (session, world)
}

#[test]
fn a_repeated_step_runs_to_the_end_and_returns_every_new_row_once() {
    let (mut session, world) = songs();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "Next", "repeat": 20}]}),
    );
    assert_eq!(out["repeated"][0]["ended"], "end");
    assert_eq!(out["repeated"][0]["times"], 4);
    assert_eq!(world.borrow().log.len(), 4);
    let changes = out["changes"].as_str().unwrap();
    assert!(
        changes.starts_with("Came by on the way:\nrow \"Song 4\"\n"),
        "{changes}"
    );
    for song in 4..=12 {
        assert_eq!(
            changes.matches(&format!("Song {song}\"")).count(),
            1,
            "{changes}"
        );
    }
}

#[test]
fn a_repeated_step_stops_at_its_text_and_the_batch_goes_on() {
    let (mut session, world) = songs();
    let out = act(
        &mut session,
        json!({"steps": [
            {"do": "click", "on": "Next", "until": "song 8"},
            {"do": "click", "on": "Song 8"},
        ]}),
    );
    assert_eq!(out["done"], 2);
    assert_eq!(
        out["repeated"][0],
        json!({"step": 1, "times": 2, "ended": "text"})
    );
    assert_eq!(world.borrow().log[..2], ["Press next", "Press next"]);

    let already = json!({"steps": [{"do": "click", "on": "Next", "until": "Song 8"}]});
    assert_eq!(act(&mut session, already)["repeated"][0]["times"], 0);
}

#[test]
fn a_repeated_step_fails_when_its_text_never_comes() {
    let (mut session, _) = songs();
    let step = |repeat: u32| {
        json!({"steps": [
            {"do": "click", "on": "Next", "until": "Song 99", "repeat": repeat},
            {"do": "click", "on": "Song 1"},
        ]})
    };
    let out = act(&mut session, step(2));
    assert_eq!(out["done"], 0);
    assert_eq!(out["failed"]["code"], "not_reached");
    assert_eq!(out["repeated"][0]["ended"], "times");
    assert!(out["changes"].as_str().unwrap().contains("Song 5"));
    assert_eq!(act(&mut session, step(9))["repeated"][0]["ended"], "end");
}

#[test]
fn a_repeated_step_stops_when_its_button_becomes_another() {
    let (mut session, world) = songs();
    world.borrow_mut().reactions.truncate(1);
    world.borrow_mut().reactions.push((
        "Press next".into(),
        Box::new(|world| {
            let mut tree = page(7);
            tree.children[3].name = "Buy all".into();
            world.trees.insert("main".into(), tree);
        }),
    ));
    let id = session
        .known
        .iter()
        .find(|(_, (_, known))| known.name == "Next");
    let id = id.unwrap().0.clone();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": id, "repeat": 20}]}),
    );
    assert_eq!(world.borrow().log, ["Press next", "Press next"]);
    assert_eq!(out["failed"]["code"], "changed");
    assert!(out["changes"].as_str().unwrap().contains("Buy all"));
}

#[test]
fn a_repeated_step_stops_with_the_users_stop() {
    let (mut session, world) = songs();
    world.borrow_mut().stop_on_read = Some(5);
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "Next", "repeat": 20}]}),
    );
    assert_eq!(out["failed"]["code"], "stopped");
    assert!(world.borrow().log.len() < 4);
    assert!(out.get("changes").is_none());
}

#[test]
fn only_steps_that_can_be_done_again_repeat() {
    let (mut session, world) = songs();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "type", "text": "x", "repeat": 3}]}),
    );
    assert_eq!(out["failed"]["code"], "invalid");
    assert!(world.borrow().log.is_empty());
}

#[test]
fn scrolling_a_picture_reads_what_comes_by() {
    let words = |row: usize| (format!("Mail {row}"), rect(10.0, 100.0, 200.0, 20.0));
    let (mut session, world) = setup(|world| {
        world.trees.insert(
            "main".into(),
            serde_json::from_value(
                json!({ "handle": "window", "role": "window", "name": "Remote",
                "rect": { "x": 0, "y": 0, "width": 800, "height": 600 } }),
            )
            .unwrap(),
        );
        world.drawn = vec![words(1)];
    });
    session.look(&LookInput::default()).unwrap();
    let step = json!({"steps": [{"do": "scroll", "repeat": 9, "count": 10}]});
    let log = {
        act(&mut session, json!({"steps": [{"do": "scroll"}]}));
        world.borrow().log[0].clone()
    };
    for row in [2, 3, 4] {
        world.borrow_mut().reactions.push((
            log.clone(),
            Box::new(move |world| {
                world.drawn = vec![(format!("Mail {row}"), rect(10.0, 100.0, 200.0, 20.0))];
                world.shade += 40;
            }),
        ));
    }
    let out = act(&mut session, step);
    assert_eq!(out["repeated"][0]["ended"], "end");
    let changes = out["changes"].as_str().unwrap();
    assert!(
        changes
            .starts_with("Came by on the way:\nseen \"Mail 2\"\nseen \"Mail 3\"\nThe window now:"),
        "{changes}"
    );
    assert!(changes.contains("seen \"Mail 4\""), "{changes}");
    // Each page had other mail than the one before, so some may lie between them.
    assert!(out["rows_skipped"].is_string());
}

#[test]
fn a_repeated_scroll_keeps_part_of_the_page_in_view() {
    let rows = |first: usize| {
        let mut page = page(first);
        page.children.push(labelled("rows-area", "scroll"));
        page
    };
    let (mut session, world) = setup(|world| {
        world.trees.insert("main".into(), rows(1));
    });
    session.look(&LookInput::default()).unwrap();
    for first in [3, 5] {
        world.borrow_mut().reactions.push((
            "Scroll { at: Point { x: 60.0, y: 60.0 }, right: 0, down: 2 }".into(),
            Box::new(move |world| {
                world.trees.insert("main".into(), rows(first));
            }),
        ));
    }
    let out = act(
        &mut session,
        json!({"steps": [{"do": "scroll", "on": "scroll \"Rows\"", "repeat": 9}]}),
    );
    assert_eq!(out["repeated"][0]["times"], 3, "{:?}", world.borrow().log);
    assert!(out.get("rows_skipped").is_none());
}

#[test]
fn an_element_that_says_something_else_now_is_not_used() {
    let (mut session, world) = setup(|_| {});
    session.look(&LookInput::default()).unwrap();
    let pin = json!({"steps": [{"do": "click", "on": "e7"}]});
    act(&mut session, pin.clone());
    assert_eq!(world.borrow().log, ["Press pin"]);

    world.borrow_mut().trees.get_mut("main").unwrap().children[3].name = "Delete all".into();
    let out = act(&mut session, pin.clone());
    assert_eq!(out["failed"]["code"], "changed");
    assert!(out["changes"].as_str().unwrap().contains("Delete all"));
    assert_eq!(world.borrow().log, ["Press pin"]);
    // Now the agent knows.
    act(&mut session, pin);
    assert_eq!(world.borrow().log, ["Press pin", "Press pin"]);
}

#[test]
fn a_step_does_not_press_what_an_earlier_step_of_the_batch_turned_its_element_into() {
    let (mut session, world) = setup(|world| {
        world.reactions.push((
            "Press pin".into(),
            Box::new(|world| {
                world.trees.get_mut("main").unwrap().children[3].name = "Delete all".into();
            }),
        ));
    });
    session.look(&LookInput::default()).unwrap();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "e7"}, {"do": "click", "on": "e7"}]}),
    );
    assert_eq!(out["failed"]["code"], "changed");
    assert_eq!(world.borrow().log, ["Press pin"]);
}

#[test]
fn an_open_step_starts_the_app_that_the_call_names() {
    let (mut session, world) = setup(|_| {});
    let closed: Vec<_> = {
        let mut world = world.borrow_mut();
        std::mem::take(&mut world.windows)
    };
    let out = session.act(
        &serde_json::from_value(
            json!({"app": "Notes", "steps": [{"do": "open", "app": "Notes"}, {"do": "wait", "text": "x", "timeout_ms": 1}]}),
        )
        .unwrap(),
    );
    assert!(!closed.is_empty());
    assert!(
        world.borrow().log.contains(&"open Notes".to_owned()),
        "{out:?}"
    );
    let refused = session.act(
        &serde_json::from_value(
            json!({"app": "Notes", "steps": [{"do": "click", "on": "New note"}]}),
        )
        .unwrap(),
    );
    assert!(refused.is_err());
}

#[test]
fn a_step_asks_no_other_app_for_its_windows() {
    let (mut session, world) = setup(|_| {});
    let list = session.list(&ListInput::default()).unwrap();
    let id = list["front"]["window"]["id"].clone();
    world.borrow_mut().asked.clear();
    act(
        &mut session,
        json!({"window": id, "steps": [{"do": "click", "on": "New note"}]}),
    );
    act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}]}),
    );
    act(
        &mut session,
        json!({"app": "Notes", "steps": [{"do": "open", "app": "Notes"}]}),
    );
    let asked = &world.borrow().asked;
    assert!(asked.iter().all(|app| app == "Notes"), "{asked:?}");
}

#[test]
fn an_app_that_never_rests_is_waited_for_only_once() {
    let (mut session, world) = setup(|world| world.restless = true);
    session.look(&LookInput::default()).unwrap();
    let click = json!({"steps": [{"do": "click", "on": "New note"}]});
    let out = act(&mut session, click.clone());
    assert_eq!(out["still_changing"], true);
    let start = Instant::now();
    act(&mut session, click.clone());
    let again = start.elapsed();
    assert!(again < SETTLE_LIMIT, "{again:?}");
    world.borrow_mut().restless = false;
    let out = act(&mut session, click);
    assert!(out.get("still_changing").is_none());
}

#[test]
fn a_readable_window_says_why_it_has_no_picture_and_sends_one_for_a_reason() {
    let (mut session, world) = setup(|_| {});
    let look = session.look(&LookInput::default()).unwrap();
    assert!(look.get("screenshot").is_none());
    assert!(look["no_picture"].as_str().unwrap().contains("`picture`"));
    let look = session.look(&LookInput::default()).unwrap();
    assert!(look.get("no_picture").is_none());

    world.borrow_mut().reactions.push((
        "Press new".into(),
        Box::new(|world| world.patch = Some(200)),
    ));
    let click = json!({"picture": "is it red", "steps": [{"do": "click", "on": "New note"}]});
    let out = act(&mut session, click.clone());
    let (width, height) = (
        out["screenshot"]["width"].as_u64().unwrap(),
        out["screenshot"]["height"].as_u64().unwrap(),
    );
    assert!(width < 300 && height < 300, "{width}x{height}");
    let middle = json!({"steps": [{"do": "click", "x": width / 2, "y": height / 2}]});
    act(&mut session, middle);
    let log = world.borrow().log.join("\n");
    assert!(log.contains("x: 42") && log.contains("y: 32"), "{log}");

    let out = act(&mut session, click);
    assert!(out.get("screenshot").is_none());
    assert!(out["no_picture"].as_str().unwrap().contains("same"));
}

#[test]
fn a_control_that_stays_as_it_was_is_named_with_its_state() {
    let (mut session, _) = setup(|_| {});
    session.look(&LookInput::default()).unwrap();
    let out = act(
        &mut session,
        json!({"steps": [{"do": "click", "on": "New note"}]}),
    );
    let changes = out["changes"].as_str().unwrap();
    assert!(changes.contains("button \"New note\""), "{changes}");
}

#[test]
fn menu_bar_lists_allowed_owners_and_reads_the_menu_after_a_named_click() {
    let (mut session, world) = setup(|_| {});
    let clock = window("clock", 12, "Clock", "").app;
    let settings = App {
        name: "System Settings".into(),
        ..window("settings", 13, "Settings", "").app
    };
    world.borrow_mut().menu_bar_items = vec![
        (clock, "Timer".into(), "timer".into()),
        (settings, "Privacy".into(), "privacy".into()),
    ];
    let listed = session
        .look(&LookInput {
            app: Some("menu bar".into()),
            ..Default::default()
        })
        .unwrap();
    assert!(
        listed["screen_text"]
            .as_str()
            .unwrap()
            .contains("Timer — Clock")
    );
    assert!(!listed["screen_text"].as_str().unwrap().contains("Privacy"));

    let click = |name: &str| {
        serde_json::from_value::<ActInput>(json!({
            "app": "menu bar",
            "steps": [{"do": "click", "on": name}]
        }))
        .unwrap()
    };
    assert_eq!(
        session.act(&click("Privacy")).unwrap_err().code,
        "not_found"
    );
    let answer = session.act(&click("Timer")).unwrap();
    assert!(
        answer["screen_text"]
            .as_str()
            .unwrap()
            .contains("Start timer")
    );
    assert_eq!(world.borrow().log, ["menu bar timer"]);
}

#[test]
fn a_menu_bar_icon_can_open_a_readable_window() {
    let (mut session, world) = setup(|world| {
        let popup = window("preferences", 12, "Clock", "Clock preferences");
        world
            .menu_bar_items
            .push((popup.app.clone(), "Clock".into(), "clock".into()));
        world.reactions.push((
            "menu bar clock".into(),
            Box::new(move |world| {
                world
                    .trees
                    .insert(popup.key.clone(), serde_json::from_str(EDITOR).unwrap());
                world.windows.push(popup.clone());
            }),
        ));
    });
    let answer = act(
        &mut session,
        json!({
            "app": "menu bar", "steps": [{"do": "click", "on": "Clock — Clock"}],
        }),
    );
    assert_eq!(answer["window"]["title"], "Clock preferences");
    assert!(!answer["screen_text"].as_str().unwrap().is_empty());
    assert_eq!(world.borrow().log, ["menu bar clock"]);
}
