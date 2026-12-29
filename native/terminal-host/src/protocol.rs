use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const PROTOCOL: u32 = 1;
pub const HEADER: usize = 5;
pub const CONTROL: u8 = 0;
pub const DATA: u8 = 1;
pub const MAX_FRAME: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Request {
    Hello {
        protocol: u32,
    },
    Spawn {
        request: u64,
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
        cwd: String,
        cols: u16,
        rows: u16,
        keep: Option<String>,
    },
    List {
        request: u64,
    },
    Attach {
        request: u64,
        id: u32,
        from: Option<u64>,
    },
    Detach {
        id: u32,
    },
    Resize {
        id: u32,
        cols: u16,
        rows: u16,
    },
    Kill {
        id: u32,
        signal: i32,
    },
    Saved {
        id: u32,
        offset: u64,
    },
    Forget {
        id: u32,
    },
    /// No server comes back: every terminal ends.
    End,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Reply<'a> {
    Welcome {
        protocol: u32,
        host: &'a str,
        pid: u32,
    },
    Refused {
        protocol: u32,
    },
    Spawned {
        request: u64,
        id: u32,
        pid: u32,
        device: &'a str,
    },
    Failed {
        request: u64,
        message: String,
    },
    Terminals {
        request: u64,
        terminals: Vec<Listed<'a>>,
    },
    /// Output follows from `from`. With `lost`, `screen` stands for what came before it.
    Attached {
        request: u64,
        id: u32,
        from: u64,
        end: u64,
        lost: bool,
        screen: Option<String>,
    },
    /// This reader was too slow for the output between the offsets.
    Gap {
        id: u32,
        from: u64,
        to: u64,
        screen: Option<String>,
    },
    Exited {
        id: u32,
        code: i32,
        signal: i32,
    },
}

#[derive(Serialize)]
pub struct Listed<'a> {
    pub id: u32,
    pub pid: u32,
    pub device: &'a str,
    pub cols: u16,
    pub rows: u16,
    pub keep: Option<&'a str>,
    pub end: u64,
}

pub fn header(out: &mut Vec<u8>, kind: u8, length: usize) {
    out.extend_from_slice(&(length as u32).to_le_bytes());
    out.push(kind);
}

pub fn control(out: &mut Vec<u8>, reply: &Reply) {
    let body = serde_json::to_vec(reply).expect("replies are plain data");
    header(out, CONTROL, body.len());
    out.extend_from_slice(&body);
}
