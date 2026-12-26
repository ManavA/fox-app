//! Decides when an app has stopped reacting, from its events rather than a fixed delay.
use std::time::Duration;

#[derive(Debug, Clone, Copy)]
pub struct Settle {
    /// How long an app may take to start reacting.
    pub first: Duration,
    /// How long it must then stay quiet.
    pub quiet: Duration,
    pub limit: Duration,
}

impl Settle {
    pub const fn between_steps(limit: Duration) -> Self {
        Self {
            first: Duration::from_millis(40),
            quiet: Duration::from_millis(40),
            limit,
        }
    }

    pub const fn after_last_step(limit: Duration) -> Self {
        Self {
            first: Duration::from_millis(150),
            quiet: Duration::from_millis(100),
            limit,
        }
    }

    /// The time at which to stop waiting unless another event arrives first.
    pub fn due(&self, last_event: Option<Duration>) -> Duration {
        last_event
            .map_or(self.first, |at| at + self.quiet)
            .min(self.limit)
    }

    pub fn settled(&self, last_event: Option<Duration>) -> bool {
        self.due(last_event) < self.limit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn an_app_that_does_not_react_costs_only_the_first_wait() {
        let settle = Settle::after_last_step(ms(2_000));
        assert_eq!(settle.due(None), ms(150));
        assert!(settle.settled(None));
    }

    #[test]
    fn each_event_extends_the_wait_up_to_the_limit() {
        let settle = Settle::after_last_step(ms(2_000));
        assert_eq!(settle.due(Some(ms(300))), ms(400));
        assert_eq!(settle.due(Some(ms(1_990))), ms(2_000));
        assert!(!settle.settled(Some(ms(1_990))));
    }
}
