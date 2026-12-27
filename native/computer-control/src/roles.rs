//! One short role vocabulary for both systems. An unlisted role is structure.

#[cfg(any(test, target_os = "macos"))]
pub fn macos(role: &str, subrole: &str) -> &'static str {
    match subrole {
        "AXSecureTextField" | "AXSearchField" => return "field",
        "AXSwitch" => return "switch",
        "AXTabButton" => return "tab",
        "AXDialog" | "AXSystemDialog" | "AXApplicationDialog" | "AXApplicationAlertDialog" => {
            return "dialog";
        }
        _ => {}
    }
    match role {
        "AXWindow" => "window",
        "AXSheet" => "dialog",
        "AXButton" | "AXDisclosureTriangle" => "button",
        "AXCheckBox" => "checkbox",
        "AXRadioButton" => "radio",
        "AXLink" => "link",
        "AXTextField" | "AXTextArea" => "field",
        "AXStaticText" => "text",
        "AXHeading" => "heading",
        "AXImage" => "image",
        "AXComboBox" | "AXPopUpButton" | "AXMenuButton" => "choice",
        "AXSlider" | "AXIncrementor" | "AXStepper" => "slider",
        "AXProgressIndicator" | "AXBusyIndicator" => "progress",
        "AXMenu" | "AXMenuBar" => "menu",
        "AXMenuItem" | "AXMenuBarItem" => "menuitem",
        "AXToolbar" => "toolbar",
        "AXTabGroup" => "tabs",
        "AXTable" | "AXGrid" => "table",
        "AXOutline" => "outline",
        "AXList" => "list",
        "AXRow" => "row",
        "AXCell" => "cell",
        "AXScrollArea" => "scroll",
        "AXWebArea" => "page",
        "AXScrollBar" => "scrollbar",
        "AXUnknown" => "unknown",
        _ => "group",
    }
}

/// The title bar buttons have no label of their own.
#[cfg(target_os = "macos")]
pub fn macos_name(subrole: &str) -> &'static str {
    match subrole {
        "AXCloseButton" => "Close window",
        "AXMinimizeButton" => "Minimize window",
        "AXZoomButton" | "AXFullScreenButton" => "Zoom window",
        _ => "",
    }
}

/// AT-SPI's role numbers. Its role names differ between toolkits.
#[cfg(any(test, target_os = "linux"))]
pub fn linux(role: u32) -> &'static str {
    match role {
        23 | 69 => "window",
        2 | 9 | 16 | 19 | 22 => "dialog",
        43 | 62 | 129 | 132 => "button",
        7 => "checkbox",
        130 => "switch",
        44 => "radio",
        88 => "link",
        40 | 60 | 61 | 76 | 77 | 79 | 94 => "field",
        29 | 73 | 81 | 116 => "text",
        83 => "heading",
        26 | 27 => "image",
        11 => "choice",
        15 | 51 | 52 => "slider",
        42 | 103 => "progress",
        34 | 41 => "menu",
        8 | 33 | 35 | 45 => "menuitem",
        63 => "toolbar",
        38 => "tabs",
        37 => "tab",
        55 | 66 => "table",
        65 => "outline",
        31 | 98 => "list",
        32 | 90 | 91 => "row",
        56 => "cell",
        49 | 68 => "scroll",
        48 => "scrollbar",
        82 | 95 => "page",
        67 => "unknown",
        _ => "group",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_systems_share_a_vocabulary() {
        assert_eq!(macos("AXTextField", "AXSecureTextField"), "field");
        assert_eq!(macos("AXCheckBox", "AXSwitch"), "switch");
        assert_eq!(macos("AXCheckBox", ""), linux(7));
        assert_eq!(macos("AXGroup", "AXApplicationDialog"), linux(16));
        assert_eq!(macos("AXButton", ""), linux(43));
        assert_eq!(macos("AXSplitGroup", ""), linux(20));
    }
}
