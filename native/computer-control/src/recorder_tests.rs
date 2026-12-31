use super::*;
use std::collections::HashMap;

#[derive(Default)]
struct Fake {
    controls: HashMap<&'static str, Seen<&'static str>>,
    values: HashMap<&'static str, String>,
    focus: Option<&'static str>,
    secure_input: bool,
    clipboard: Option<String>,
}

impl Source for Fake {
    type Handle = &'static str;
    type Spot = &'static str;

    fn start(&mut self) -> Result<()> {
        Ok(())
    }
    fn stop(&mut self) {}
    fn at(&mut self, spot: &&'static str) -> Option<Seen<&'static str>> {
        self.controls.get(spot).cloned()
    }
    fn focused(&mut self) -> Option<Seen<&'static str>> {
        self.controls.get(self.focus?).cloned()
    }
    fn value(&mut self, handle: &&'static str) -> Option<String> {
        self.values.get(handle).cloned()
    }
    fn secure_input(&mut self) -> bool {
        self.secure_input
    }
    fn clipboard(&mut self) -> Option<String> {
        self.clipboard.clone()
    }
    fn is_drag(&self, from: &&'static str, to: &&'static str) -> bool {
        from != to
    }
}

fn control(
    id: &'static str,
    role: &str,
    name: &str,
    app: &str,
) -> (&'static str, Seen<&'static str>) {
    let seen = Seen {
        handle: id,
        app: App {
            pid: 7,
            id: format!("com.example.{app}"),
            name: app.into(),
            active: true,
        },
        window: "Orders".into(),
        control: Control {
            role: role.into(),
            name: name.into(),
            ..Control::default()
        },
        secure: false,
        multiline: false,
        checked: None,
        menu: None,
    };
    (id, seen)
}

fn recorder(controls: Vec<(&'static str, Seen<&'static str>)>) -> Recorder<Fake> {
    let source = Fake {
        controls: controls.into_iter().collect(),
        ..Fake::default()
    };
    let mut recorder = Recorder::new(source, Own::default());
    recorder.answer("record_start").unwrap().unwrap();
    recorder
}

impl Recorder<Fake> {
    fn click(&mut self, id: &'static str) {
        self.drag(id, id);
    }
    fn drag(&mut self, from: &'static str, to: &'static str) {
        self.on(Raw::Down {
            at: from,
            right: false,
            count: 1,
        });
        self.on(Raw::Up { at: to });
    }
    /// The app shows a key only after the recorder heard of it.
    fn types(&mut self, id: &'static str, text: &str) {
        self.source.focus = Some(id);
        for letter in text.chars() {
            self.on(Raw::Key {
                keys: letter.to_string(),
                text: Some(letter.to_string()),
            });
            let value = self.source.values.entry(id).or_default();
            value.push(letter);
        }
    }
    fn press(&mut self, keys: &str) {
        self.on(Raw::Key {
            keys: keys.into(),
            text: None,
        });
    }
    fn stop(&mut self) -> Vec<Value> {
        let mut items = self.answer("record_stop").unwrap().unwrap()["items"].take();
        items.as_array_mut().unwrap().drain(..).collect()
    }
}

fn brief(items: &[Value]) -> Vec<String> {
    items
        .iter()
        .map(|item| {
            let what = item["text"]
                .as_str()
                .or(item["keys"].as_str())
                .unwrap_or_default();
            let name = item["control"]["name"].as_str().unwrap_or_default();
            format!("{} {name} {what}", item["do"].as_str().unwrap())
                .trim()
                .to_owned()
        })
        .collect()
}

#[test]
fn keeps_the_text_of_a_field_once_it_is_left() {
    let mut recorder = recorder(vec![
        control("f", "field", "Name", "Forms"),
        control("b", "button", "Save", "Forms"),
    ]);
    recorder.source.values.insert("f", "A".into());
    recorder.types("f", "da");
    recorder.press("left");
    recorder.click("b");
    assert_eq!(brief(&recorder.stop()), ["set Name Ada", "click Save"]);
}

#[test]
fn a_text_that_is_put_back_is_no_step() {
    let mut recorder = recorder(vec![control("f", "field", "Name", "Forms")]);
    recorder.source.values.insert("f", "A".into());
    recorder.types("f", "b");
    recorder.source.values.insert("f", "A".into());
    recorder.press("backspace");
    assert!(recorder.stop().is_empty());
}

#[test]
fn never_keeps_a_secret() {
    let (id, mut hidden) = control("p", "field", "Word", "Forms");
    hidden.secure = true;
    let mut recorder = recorder(vec![
        (id, hidden),
        control("n", "field", "Your PIN", "Forms"),
        control("s", "field", "Notes", "Forms"),
        control("shop", "field", "Shopping list", "Forms"),
    ]);
    recorder.types("p", "hunter2");
    recorder.types("n", "4821");
    recorder.source.secure_input = true;
    recorder.types("s", "swordfish");
    recorder.source.secure_input = false;
    recorder.types("shop", "milk");
    let items = recorder.stop();
    assert_eq!(
        brief(&items),
        [
            "secret Word",
            "secret Your PIN",
            "secret Notes",
            "set Shopping list milk"
        ]
    );
    let all = json!(items).to_string();
    for secret in ["hunter2", "4821", "swordfish"] {
        assert!(!all.contains(secret));
    }
}

#[test]
fn a_secret_copy_leaves_no_text() {
    let mut recorder = recorder(vec![control("f", "field", "Name", "Forms")]);
    recorder.source.focus = Some("f");
    recorder.source.clipboard = None;
    recorder.press("mod+c");
    assert_eq!(brief(&recorder.stop()), ["secret Name"]);
}

#[test]
fn leaves_out_blocked_apps_and_says_so_once() {
    let mut recorder = recorder(vec![
        control("v", "button", "Copy password", "1Password"),
        control("t", "field", "shell", "Terminal"),
        control("b", "button", "Save", "Forms"),
    ]);
    recorder.click("v");
    recorder.click("v");
    recorder.types("t", "sudo");
    recorder.click("b");
    let items = recorder.stop();
    assert_eq!(
        brief(&items),
        ["skipped  1Password", "skipped  Terminal", "click Save"]
    );
    assert!(!json!(items).to_string().contains("sudo"));
}

#[test]
fn super_agent_mode_does_not_open_blocked_apps() {
    let own = Own {
        no_limits: true,
        ..Own::default()
    };
    let (_, seen) = control("x", "button", "x", "Keychain Access");
    assert!(!may_record(&seen.app, &own));
}

#[test]
fn a_pause_keeps_nothing() {
    let mut recorder = recorder(vec![
        control("f", "field", "Name", "Forms"),
        control("b", "button", "Save", "Forms"),
    ]);
    recorder.types("f", "Ada");
    let kept = recorder.answer("record_pause").unwrap().unwrap();
    assert_eq!(brief(kept["items"].as_array().unwrap()), ["set Name Ada"]);
    recorder.types("f", " private");
    recorder.click("b");
    recorder.answer("record_resume").unwrap().unwrap();
    recorder.click("b");
    assert_eq!(brief(&recorder.stop()), ["click Save"]);
}

#[test]
fn a_stop_while_paused_keeps_nothing_of_the_pause() {
    let mut recorder = recorder(vec![control("f", "field", "Name", "Forms")]);
    recorder.answer("record_pause").unwrap().unwrap();
    recorder.types("f", "private");
    assert!(recorder.stop().is_empty());
    recorder.types("f", "later");
    assert!(recorder.take().is_empty());
}

#[test]
fn names_menus_choices_and_switches() {
    let (_, mut item) = control("m", "menuitem", "Export", "Forms");
    item.menu = Some(Menu::Bar(vec!["File".into(), "Export".into()]));
    let (_, mut option) = control("o", "menuitem", "PDF", "Forms");
    option.menu = Some(Menu::Choice(Control {
        role: "choice".into(),
        name: "Format".into(),
        ..Control::default()
    }));
    let (_, mut check) = control("c", "checkbox", "With totals", "Forms");
    check.checked = Some(false);
    let mut recorder = recorder(vec![
        ("m", item),
        ("o", option),
        ("c", check),
        control("p", "choice", "Format", "Forms"),
    ]);
    recorder.click("m");
    recorder.drag("p", "o");
    recorder.click("c");
    let items = recorder.stop();
    assert_eq!(items[0]["path"], json!(["File", "Export"]));
    assert_eq!(brief(&items)[1], "set Format PDF");
    assert_eq!(items[2]["checked"], json!(true));
}

#[test]
fn keeps_a_drag_but_not_marked_text() {
    let mut recorder = recorder(vec![
        control("e", "row", "Review", "Calendar"),
        control("d", "cell", "Friday", "Calendar"),
        control("t", "text", "Notes", "Calendar"),
    ]);
    recorder.drag("e", "d");
    recorder.drag("t", "d");
    let items = recorder.stop();
    assert_eq!(brief(&items), ["drag Review"]);
    assert_eq!(items[0]["to"]["name"], "Friday");
}

#[test]
fn copies_what_was_marked_and_what_it_was_part_of() {
    let mut recorder = recorder(vec![control("f", "text", "Total", "Forms")]);
    recorder.source.focus = Some("f");
    recorder.source.values.insert("f", "Total: 42".into());
    recorder.source.clipboard = Some("42".into());
    recorder.press("mod+c");
    let items = recorder.stop();
    assert_eq!(items[0]["text"], "42");
    assert_eq!(items[0]["value"], "Total: 42");
}

#[test]
fn enter_ends_a_field_but_not_a_letter() {
    let (_, mut letter) = control("l", "field", "Message", "Mail");
    letter.multiline = true;
    let mut recorder = recorder(vec![("l", letter), control("f", "field", "Find", "Mail")]);
    recorder.types("f", "x");
    recorder.press("enter");
    recorder.types("l", "a");
    recorder.press("enter");
    assert_eq!(
        brief(&recorder.stop()),
        ["set Find x", "key Find enter", "set Message a"]
    );
}
