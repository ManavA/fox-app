mod block;
mod client;
mod host;
mod output;
mod peer;
mod protocol;
mod pty;
mod screen;
mod terminal;
mod wait;

use std::process::ExitCode;

fn main() -> ExitCode {
    let Some(directory) = std::env::args_os().nth(1) else {
        eprintln!("usage: fox-terminal-host <directory>");
        return ExitCode::from(2);
    };
    match host::run(directory.as_ref()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("fox-terminal-host: {error}");
            ExitCode::FAILURE
        }
    }
}
