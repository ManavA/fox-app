//! A window as data, for steps that Fox repeats without a model.
use super::*;
use crate::model::RawNode;

const MOST_NODES: usize = 4_000;
const LONGEST_NAME: usize = 300;
const LONGEST_VALUE: usize = 2_000;
const LISTED: usize = 20;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct MapInput {
    pub app: String,
    /// The window to read. Left out: the one in use, or only the list.
    #[serde(deserialize_with = "filled")]
    pub window: Option<String>,
}

fn cut(text: &str, most: usize) -> String {
    text.trim().chars().take(most).collect()
}

struct Walk<'a, B: Backend> {
    session: &'a mut Session<B>,
    key: &'a str,
    out: Vec<Value>,
    truncated: bool,
}

impl<B: Backend> Walk<'_, B> {
    fn visit(&mut self, node: &RawNode<B::Handle>, parent: Option<usize>, nth: usize) {
        if node.role == "scrollbar" {
            return;
        }
        if self.out.len() >= MOST_NODES {
            self.truncated = true;
            return;
        }
        let element = tree::element(node);
        let quiet = element.name.is_empty()
            && node.value.is_none()
            && node.abilities.is_empty()
            && !node.secure
            && matches!(node.role.as_str(), "group" | "scroll" | "unknown");
        let place = if quiet {
            parent
        } else {
            let id = self.session.elements.id(&node.handle);
            let mut line = json!({ "id": id, "role": node.role, "nth": nth });
            if !element.name.is_empty() {
                line["name"] = json!(cut(&element.name, LONGEST_NAME));
            }
            if let Some(parent) = parent {
                line["in"] = json!(parent);
            }
            if node.secure {
                line["secure"] = json!(true);
            } else if let Some(value) = &node.value {
                line["value"] = json!(cut(value, LONGEST_VALUE));
            }
            for (on, name) in [
                (node.states.disabled, "disabled"),
                (node.states.focused, "focused"),
                (node.states.selected, "selected"),
            ] {
                if on {
                    line[name] = json!(true);
                }
            }
            if let Some(checked) = node.states.checked {
                line["checked"] = json!(checked);
            }
            if matches!(node.role.as_str(), "table" | "outline" | "list")
                && let Some(rows) = self.session.backend.row_count(&node.handle)
            {
                line["rows"] = json!(rows);
            }
            let known = (self.key.to_owned(), element);
            self.session.known.insert(id, known);
            self.out.push(line);
            Some(self.out.len() - 1)
        };
        if node.secure {
            return;
        }
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for child in &node.children {
            let nth = seen.entry(child.role.as_str()).or_default();
            self.visit(child, place, *nth);
            *nth += 1;
        }
    }
}

#[cfg(feature = "rehearse")]
impl<B: Backend> Session<B> {
    pub fn snapshot(&mut self, app: &str, id: &str) -> Result<(Window, RawNode<B::Handle>)> {
        let windows = self.backend.windows_where(&|known| is_app(known, app))?;
        let window = windows
            .into_iter()
            .find(|window| self.window_ids.id(&window.key) == id)
            .ok_or_else(|| fail("not_found", "That window is closed."))?;
        let root = self.backend.tree(&window)?;
        Ok((window, root))
    }

    pub fn handle(&self, id: &str) -> Result<B::Handle> {
        self.known_element(id).map(|(_, element)| element.handle)
    }
}

impl<B: Backend> Session<B> {
    pub fn map(&mut self, input: &MapInput) -> Result<Value> {
        self.latest = None;
        self.stopped()?;
        let windows = self
            .backend
            .windows_where(&|known| is_app(known, &input.app))?;
        for window in &windows {
            refuse::check_act(&window.app, &self.own)?;
        }
        let mut listed = Vec::new();
        let mut wanted = None;
        for window in windows
            .iter()
            .filter(|window| !window.minimized)
            .take(LISTED)
        {
            let id = self.window_ids.id(&window.key);
            self.owners.insert(window.key.clone(), window.app.pid);
            if input.window.as_deref() == Some(id.as_str()) {
                wanted = Some(window.clone());
            }
            listed.push(json!({ "id": id, "title": window.title, "focused": window.focused }));
        }
        let mut out = json!({ "windows": listed });
        let Some(window) = wanted else {
            return Ok(out);
        };
        // Tells `wait_event` which app to listen to, so that waiting ends when it changes.
        self.last_pid = Some(window.app.pid);
        self.backend.watch(&window);
        let root = self.backend.tree(&window)?;
        let mut walk = Walk {
            session: self,
            key: &window.key,
            out: Vec::new(),
            truncated: false,
        };
        walk.visit(&root, None, 0);
        let Walk {
            out: nodes,
            truncated,
            ..
        } = walk;
        out["nodes"] = json!(nodes);
        out["truncated"] = json!(truncated);
        Ok(out)
    }
}
