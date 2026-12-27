//! Repeats one step, so that a long list or a remote desktop needs one call and not one per page.
use super::*;

const MOST: u32 = 200;
/// Some agents give up on a tool after a minute.
const LONGEST: Duration = Duration::from_secs(40);
/// How long a page may take to show what a repetition did, such as over a network.
const PATIENCE: Duration = Duration::from_millis(800);
const MAX_PASSED: usize = 400;

/// What came by while a step was repeated. The end of the window goes out as usual.
#[derive(Default)]
pub(super) struct Repeats {
    pub done: Vec<Value>,
    spent: Duration,
    passed: Vec<Row>,
    known: HashSet<Row>,
    /// A scroll went further than one page.
    pub skipped: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Row {
    /// Empty for text from a picture, whose ids do not last.
    id: String,
    text: String,
}

struct View {
    rows: Vec<Row>,
    frame: Option<Frame>,
}

impl View {
    fn is_same(&self, other: &Self) -> bool {
        self.rows == other.rows
            && match (&self.frame, &other.frame) {
                (Some(before), Some(now)) => image::same(before, now),
                (None, None) => true,
                _ => false,
            }
    }

    fn has(&self, text: &str) -> bool {
        self.rows.iter().any(|row| row.text == text)
    }

    /// The last row that `before` did not have.
    fn newest(&self, before: &Self) -> Option<String> {
        let mut rows = self.rows.iter().rev();
        rows.find(|row| !before.has(&row.text))
            .map(|row| row.text.clone())
    }

    fn shows(&self, text: &str) -> bool {
        let text = text.trim().to_lowercase();
        self.rows
            .iter()
            .any(|row| row.text.to_lowercase().contains(&text))
    }
}

impl Repeats {
    fn add(&mut self, view: &View) {
        for row in &view.rows {
            if self.known.insert(row.clone()) {
                self.passed.push(row.clone());
            }
        }
    }
}

impl<B: Backend> Session<B> {
    pub(super) fn step_or_repeat(
        &mut self,
        number: usize,
        step: &Step,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        if step.repeat.is_none() && step.until.is_none() {
            return self.step(step, used);
        }
        if !matches!(step.action, Do::Click | Do::Key | Do::Scroll) {
            return Err(fail(
                "invalid",
                "Only click, key and scroll can repeat. To wait for a text, use a wait step.",
            ));
        }
        let Some(Target::Window(key)) = self.current.clone() else {
            return Err(fail("invalid", "A repeated step needs a window."));
        };
        let start = Instant::now();
        let mut times = 0;
        let result = self.repeat(&key, step, used, &mut times);
        self.repeats.spent += start.elapsed();
        let (ended, message) = match result {
            Ok(ended) => ended,
            Err(error) => {
                self.repeats
                    .done
                    .push(json!({ "step": number, "times": times, "ended": "failed" }));
                return Err(error);
            }
        };
        self.repeats
            .done
            .push(json!({ "step": number, "times": times, "ended": ended }));
        match &step.until {
            Some(text) if ended != "text" => Err(fail(
                "not_reached",
                format!("\"{text}\" did not appear: {message}"),
            )),
            _ => Ok(()),
        }
    }

    fn repeat(
        &mut self,
        key: &str,
        step: &Step,
        used: &mut BTreeSet<&'static str>,
        times: &mut u32,
    ) -> Result<(&'static str, &'static str)> {
        let start = Instant::now();
        let left = LONGEST.saturating_sub(self.repeats.spent);
        let until = step.until.as_deref().filter(|text| !text.trim().is_empty());
        let window = self.window(key)?;
        // What the agent has not been told yet counts as new.
        if let Some(lines) = self.seen.get(key) {
            self.repeats.known.extend(lines.iter().map(row));
        }
        let texts = self.texts.get(key).into_iter().flatten();
        self.repeats.known.extend(
            texts
                .filter(|(id, ..)| self.told.contains(id))
                .map(|(_, words, _)| seen(words)),
        );
        let mut newest: Option<String> = None;
        let mut before = self.view(&window)?;
        self.repeats.add(&before);
        if until.is_some_and(|text| before.shows(text)) {
            return Ok(("text", ""));
        }
        let front = self.focused_window(Some(window.app.pid));
        for _ in 0..step.repeat.unwrap_or(MOST).clamp(1, MOST) {
            self.step(step, used)?;
            *times += 1;
            self.settle(Settle::between_steps(SETTLE_LIMIT));
            self.stopped()?;
            if self.focused_window(Some(window.app.pid)) != front {
                return Ok(("other_window", "another window opened or this one closed."));
            }
            let Some(now) = self.changed_view(key, &before)? else {
                return Ok(("end", "the last time changed nothing any more."));
            };
            self.repeats.add(&now);
            if step.action == Do::Scroll {
                self.repeats.skipped |= newest.is_some_and(|text| !now.has(&text));
                newest = now.newest(&before);
            }
            if until.is_some_and(|text| now.shows(text)) {
                return Ok(("text", ""));
            }
            before = now;
            if start.elapsed() > left {
                return Ok((
                    "time",
                    "the time for one call ran out. Repeat the step to go on.",
                ));
            }
        }
        Ok((
            "times",
            "the step ran as often as allowed. Repeat it to go on.",
        ))
    }

    /// None when the window stays as it was.
    fn changed_view(&mut self, key: &str, before: &View) -> Result<Option<View>> {
        let start = Instant::now();
        loop {
            let window = self.window(key)?;
            let now = self.view(&window)?;
            if !now.is_same(before) {
                return Ok(Some(now));
            }
            let left = PATIENCE.saturating_sub(start.elapsed());
            if left.is_zero() {
                return Ok(None);
            }
            self.wait(left.min(REPAINT))?;
        }
    }

    fn view(&mut self, window: &Window) -> Result<View> {
        let compact = self.read(window)?;
        let mut rows: Vec<Row> = compact.lines.iter().map(row).collect();
        let mut frame = None;
        if compact.poor {
            frame = self.scan(window);
            let texts = self.texts.get(&window.key).into_iter().flatten();
            rows.extend(texts.map(|(_, words, _)| seen(words)));
        }
        Ok(View { rows, frame })
    }

    /// The rows that came by and are gone again, before what the window shows now.
    pub(super) fn add_passed(&mut self, key: Option<&str>, changes: &str) -> Option<String> {
        let repeats = std::mem::take(&mut self.repeats);
        let mut now: HashSet<Row> = HashSet::new();
        if let Some(key) = key {
            now.extend(self.seen.get(key).into_iter().flatten().map(row));
            now.extend(
                self.texts
                    .get(key)
                    .into_iter()
                    .flatten()
                    .map(|(_, words, _)| seen(words)),
            );
        }
        let mut gone: Vec<&Row> = repeats
            .passed
            .iter()
            .filter(|row| !now.contains(row))
            .collect();
        if gone.is_empty() {
            return None;
        }
        let more = gone.len().saturating_sub(MAX_PASSED);
        gone.truncate(MAX_PASSED);
        let mut lines: Vec<&str> = gone.iter().map(|row| row.text.as_str()).collect();
        let cut = format!("({more} more. Repeat fewer times to see them.)");
        if more > 0 {
            lines.push(&cut);
        }
        Some(format!(
            "Came by on the way:\n{}\nThe window now:\n{changes}",
            lines.join("\n")
        ))
    }
}

fn row(line: &Line) -> Row {
    Row {
        id: line.id.clone(),
        text: line.text.clone(),
    }
}

fn seen(words: &str) -> Row {
    Row {
        id: String::new(),
        text: format!("seen \"{words}\""),
    }
}
