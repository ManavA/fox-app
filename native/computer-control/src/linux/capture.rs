//! Pictures from the installed KDE capture helper. KWin gives screenshots only to a program
//! named in a desktop file, which Fox's Settings installs at the user's request.
use crate::image::Frame;
use crate::model::{Permission, Rect, Result, fail, missing};
use std::path::PathBuf;
use std::process::Command;

fn helper() -> PathBuf {
    let data = std::env::var_os("XDG_DATA_HOME").map_or_else(
        || PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"),
        PathBuf::from,
    );
    data.join("t3code/kde-capture/t3-kde-snap-shot")
}

fn need() -> crate::model::Fail {
    missing(
        Permission::ScreenRecording,
        "The desktop has not allowed Fox to take screenshots. Ask the user to open Fox's Settings, Computer control, and install the capture helper.",
    )
}

/// Asks KWin whether it lets the helper take pictures, without taking one. A helper installed by
/// an older SnapShots setup cannot capture a window by id, and needs installing again.
pub fn allowed() -> bool {
    Command::new(helper())
        .arg("check")
        .output()
        .is_ok_and(|output| {
            output.status.success()
                && String::from_utf8_lossy(&output.stdout).contains("\"capturesById\":true")
        })
}

/// `kind` is `window` or `screen`; `name` is KWin's id or name for it.
pub fn take(kind: &str, name: &str, rect: Rect) -> Result<Frame> {
    let program = helper();
    if !program.exists() {
        return Err(need());
    }
    let output = Command::new(program)
        .args([&format!("capture-{kind}"), name])
        .output()
        .map_err(|error| fail("failed", error.to_string()))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        if error.contains("NoAuthorized") || error.contains("Expected check") {
            return Err(need());
        }
        return Err(fail(
            "failed",
            format!("KWin took no screenshot: {}", error.trim()),
        ));
    }
    decode(&output.stdout, rect)
}

/// Width and height as little-endian u32, then RGBA pixels.
fn decode(bytes: &[u8], rect: Rect) -> Result<Frame> {
    let bad = || fail("failed", "The capture helper sent a bad picture.");
    let (width, rest) = bytes.split_first_chunk::<4>().ok_or_else(bad)?;
    let (height, rgba) = rest.split_first_chunk::<4>().ok_or_else(bad)?;
    let (width, height) = (
        u32::from_le_bytes(*width) as usize,
        u32::from_le_bytes(*height) as usize,
    );
    if width == 0 || height == 0 || rgba.len() != width * height * 4 {
        return Err(bad());
    }
    Ok(Frame {
        width,
        height,
        rgba: rgba.to_vec(),
        rect,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_picture_and_refuses_a_short_one() {
        let rect = Rect {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        };
        let bytes = [2, 0, 0, 0, 1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
        let frame = decode(&bytes, rect).unwrap();
        assert_eq!((frame.width, frame.height, frame.rgba.len()), (2, 1, 8));
        assert_eq!(decode(&bytes[..12], rect).unwrap_err().code, "failed");
    }
}
