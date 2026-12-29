use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const PROTOCOL: u32 = 1;
pub const HEADER: usize = 5;
pub const CONTROL: u8 = 0;
pub const DATA: u8 = 1;
pub const MAX_FRAME: usize = 16 * 1024 * 1024;
/// Before the caller is known to be a server.
pub const MAX_HELLO: usize = 256;

/// What a terminal that outlives its server carries for the next one.
#[derive(Deserialize)]
pub struct Kept {
    /// Names the terminal to anyone who may ask.
    pub label: String,
    /// Only who has it gets `text` and the output.
    pub key: String,
    pub text: String,
}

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
        keep: Option<Kept>,
    },
    List {
        request: u64,
    },
    Attach {
        request: u64,
        id: u32,
        key: String,
        from: Option<u64>,
    },
    /// The server closes the connection once the host has, and nothing it said is lost.
    Bye,
    /// Asks for the text that a server left with the terminal.
    Keep {
        request: u64,
        id: u32,
        key: String,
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
    /// The server has no record of this terminal, so nobody could ever show it.
    Discard {
        id: u32,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Reply<'a> {
    Welcome {
        protocol: u32,
        host: &'a str,
        pid: u32,
    },
    /// The protocol differs, or `busy`: another server is connected.
    Refused {
        protocol: u32,
        busy: bool,
    },
    Spawned {
        request: u64,
        id: u32,
        pid: i32,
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
    Kept {
        request: u64,
        text: &'a str,
    },
    /// Output follows from `from`. With `lost`, `screen` stands for what came before it.
    Attached {
        request: u64,
        id: u32,
        pid: i32,
        device: &'a str,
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
    pub label: &'a str,
    pub cols: u16,
    pub rows: u16,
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
