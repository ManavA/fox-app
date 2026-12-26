//! Installed apps, read from their desktop files.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

struct Entry {
    name: String,
    path: PathBuf,
}

fn parse(text: &str) -> Option<String> {
    let main = text.split("\n[").next()?;
    let get = |key: &str| {
        main.lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
    };
    if get("NoDisplay") == Some("true") || get("Type") != Some("Application") {
        return None;
    }
    get("Name").map(str::to_owned)
}

fn read(directory: &Path, prefix: &str, entries: &mut HashMap<String, Entry>) {
    for file in std::fs::read_dir(directory).into_iter().flatten().flatten() {
        let path = file.path();
        let name = file.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            read(&path, &format!("{prefix}{name}-"), entries);
            continue;
        }
        let Some(id) = name.strip_suffix(".desktop") else {
            continue;
        };
        let id = format!("{prefix}{id}");
        if !entries.contains_key(&id)
            && let Some(name) = std::fs::read_to_string(&path)
                .ok()
                .as_deref()
                .and_then(parse)
        {
            entries.insert(id, Entry { name, path });
        }
    }
}

fn entries() -> &'static HashMap<String, Entry> {
    static ENTRIES: OnceLock<HashMap<String, Entry>> = OnceLock::new();
    ENTRIES.get_or_init(|| {
        let home = std::env::var_os("XDG_DATA_HOME").map_or_else(
            || PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"),
            PathBuf::from,
        );
        let system = std::env::var("XDG_DATA_DIRS")
            .unwrap_or_else(|_| "/usr/local/share:/usr/share".to_owned());
        let mut entries = HashMap::new();
        for data in std::iter::once(home).chain(std::env::split_paths(&system)) {
            read(&data.join("applications"), "", &mut entries);
        }
        entries
    })
}

/// The name people know an app by, or the last part of its id.
pub fn name(id: &str) -> String {
    entries().get(id).map_or_else(
        || id.rsplit('.').next().unwrap_or(id).to_owned(),
        |entry| entry.name.clone(),
    )
}

/// An app by id or name: exactly, or by the only name that starts with it.
pub fn find(app: &str) -> Option<&'static Path> {
    let wanted = app.trim().to_lowercase();
    let same = |(id, entry): &(&String, &Entry)| {
        id.to_lowercase() == wanted
            || id
                .rsplit('.')
                .next()
                .is_some_and(|last| last.to_lowercase() == wanted)
            || entry.name.to_lowercase() == wanted
    };
    if let Some((_, entry)) = entries().iter().find(same) {
        return Some(&entry.path);
    }
    let mut starts = entries()
        .values()
        .filter(|entry| entry.name.to_lowercase().starts_with(&wanted));
    match (starts.next(), starts.next()) {
        (Some(only), None) => Some(&only.path),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_main_section_of_shown_apps() {
        let entry = "[Desktop Entry]\nType=Application\nName=Editor\n\n[Desktop Action new]\nName=New window\nNoDisplay=true\n";
        assert_eq!(parse(entry).as_deref(), Some("Editor"));
        assert_eq!(
            parse("[Desktop Entry]\nType=Application\nName=X\nNoDisplay=true\n"),
            None
        );
        assert_eq!(parse("[Desktop Entry]\nType=Link\nName=X\n"), None);
    }
}
