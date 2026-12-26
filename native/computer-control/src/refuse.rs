//! What an agent may never act on: Fox itself and the dialogs that grant access.
use crate::model::{App, Result, fail};

/// Compared without case against an app's id, its last dotted part and its name.
const ACCESS_DIALOGS: &[&str] = &[
    // macOS. System Settings holds the Privacy & Security switches, and its panes
    // have translated titles, so the whole app is off limits.
    "com.apple.systempreferences",
    "com.apple.securityagent",
    "com.apple.authorizationhost",
    "com.apple.usernotificationcenter",
    "com.apple.coreservices.uiagent",
    "com.apple.accessibility.universalaccessauthwarn",
    "com.apple.localauthentication.uiagent",
    "com.apple.loginwindow",
    "com.apple.passwords",
    "com.apple.keychainaccess",
    // Linux
    "xdg-desktop-portal-kde",
    "xdg-desktop-portal-gnome",
    "xdg-desktop-portal-gtk",
    "xdg-desktop-portal",
    "polkit-kde-authentication-agent-1",
    "polkit-gnome-authentication-agent-1",
    "polkit-mate-authentication-agent-1",
    "lxqt-policykit-agent",
    "hyprpolkitagent",
    "kscreenlocker_greet",
    "ksshaskpass",
    "kwalletd5",
    "kwalletd6",
    "ksecretd",
    "kwalletmanager5",
    "gcr-prompter",
    "pinentry",
    "pinentry-qt",
    "pinentry-gtk",
    "pinentry-gnome3",
    "systemsettings",
    "kcmshell6",
    "gnome-control-center",
];

#[derive(Debug, Clone, Default)]
pub struct Own {
    pub pids: Vec<i32>,
    pub ids: Vec<String>,
}

fn is_access_dialog(app: &App) -> bool {
    [app.id.as_str(), app.name.as_str()].iter().any(|value| {
        let value = value.trim().to_lowercase();
        let value = value.trim_end_matches(".desktop");
        ACCESS_DIALOGS.contains(&value)
            || value
                .rsplit(['.', '/'])
                .next()
                .is_some_and(|last| ACCESS_DIALOGS.contains(&last))
    })
}

pub fn is_own(app: &App, own: &Own) -> bool {
    own.pids.contains(&app.pid) || own.ids.iter().any(|id| id.eq_ignore_ascii_case(&app.id))
}

pub fn check(app: &App, own: &Own) -> Result<()> {
    if is_own(app, own) {
        return Err(fail(
            "refused",
            "Fox does not let an agent control Fox's own windows. Ask the user to do this step.",
        ));
    }
    if is_access_dialog(app) {
        return Err(fail(
            "refused",
            format!(
                "\"{}\" can grant access or ask for a password. Only the user may answer it. Ask them to do this step.",
                app.name
            ),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(pid: i32, id: &str, name: &str) -> App {
        App {
            pid,
            id: id.into(),
            name: name.into(),
            active: true,
        }
    }

    #[test]
    fn refuses_fox_by_process_and_by_id() {
        let own = Own {
            pids: vec![40],
            ids: vec!["com.example.fox".into()],
        };
        assert_eq!(
            check(&app(40, "x", "Fox"), &own).unwrap_err().code,
            "refused"
        );
        assert!(check(&app(41, "com.example.Fox", "Fox"), &own).is_err());
        assert!(check(&app(41, "org.kde.kcalc", "KCalc"), &own).is_ok());
    }

    #[test]
    fn refuses_dialogs_that_grant_access() {
        let own = Own::default();
        for (id, name) in [
            ("com.apple.SecurityAgent", "SecurityAgent"),
            ("com.apple.UserNotificationCenter", "UserNotificationCenter"),
            ("com.apple.systempreferences", "Systemeinstellungen"),
            (
                "org.freedesktop.impl.portal.desktop.kde",
                "xdg-desktop-portal-kde",
            ),
            (
                "org.kde.polkit-kde-authentication-agent-1",
                "PolicyKit1 KDE Agent",
            ),
            ("/usr/lib/xdg-desktop-portal-gnome", ""),
            ("org.kde.systemsettings.desktop", "System Settings"),
        ] {
            assert_eq!(
                check(&app(1, id, name), &own).unwrap_err().code,
                "refused",
                "{id}"
            );
        }
    }

    #[test]
    fn allows_apps_with_similar_names() {
        let own = Own::default();
        for id in [
            "com.apple.finder",
            "org.kde.kate",
            "com.example.portal",
            "com.apple.TextEdit",
        ] {
            assert!(check(&app(1, id, id), &own).is_ok(), "{id}");
        }
    }
}
