//! Where a call spent its time, for Fox's own trace. Names of phases and apps only, never content.
use serde_json::{Map, Value, json};
use std::cell::RefCell;
use std::time::Instant;

#[derive(Default)]
struct Spent {
    phases: Vec<(&'static str, u32, f64)>,
    silent: Vec<String>,
}

thread_local! {
    static SPENT: RefCell<Spent> = RefCell::default();
}

pub struct Span(&'static str, Instant);

/// Counts until it is dropped. Phases may lie within each other.
pub fn span(name: &'static str) -> Span {
    Span(name, Instant::now())
}

impl Drop for Span {
    fn drop(&mut self) {
        let took = self.1.elapsed().as_secs_f64() * 1_000.0;
        SPENT.with_borrow_mut(|spent| {
            match spent.phases.iter_mut().find(|(name, ..)| *name == self.0) {
                Some((_, times, total)) => {
                    *times += 1;
                    *total += took;
                }
                None => spent.phases.push((self.0, 1, took)),
            }
        });
    }
}

/// An app that did not answer in time.
#[cfg(any(test, target_os = "macos"))]
pub fn silent(app: &str) {
    SPENT.with_borrow_mut(|spent| {
        if !spent.silent.iter().any(|known| known == app) {
            spent.silent.push(app.to_owned());
        }
    });
}

pub fn take() -> Value {
    let spent = SPENT.take();
    let mut out: Map<String, Value> = spent
        .phases
        .into_iter()
        .map(|(name, times, total)| {
            (
                name.to_owned(),
                json!({ "times": times, "ms": total.round() }),
            )
        })
        .collect();
    if !spent.silent.is_empty() {
        out.insert("silent".into(), json!(spent.silent));
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_up_each_phase_and_starts_again() {
        drop(span("windows"));
        drop(span("windows"));
        silent("com.example.Stuck");
        silent("com.example.Stuck");
        let out = take();
        assert_eq!(out["windows"]["times"], 2);
        assert_eq!(out["silent"], json!(["com.example.Stuck"]));
        assert_eq!(take(), json!({}));
    }
}
