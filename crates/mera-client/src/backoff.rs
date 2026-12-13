//! Reconnect delays: exponential, capped, with jitter so that many clients dropped by the same server
//! restart don't all come back in the same instant.
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct Backoff {
    base: Duration,
    max: Duration,
    attempt: u32,
    seed: u64,
}

impl Backoff {
    pub fn new(base: Duration, max: Duration) -> Self {
        let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1) | 1;
        Self::with_seed(base, max, seed)
    }
    pub fn with_seed(base: Duration, max: Duration, seed: u64) -> Self {
        Self { base, max, attempt: 0, seed: seed | 1 }
    }
    /// Attempts made since the last success.
    pub fn attempt(&self) -> u32 {
        self.attempt
    }
    /// The delay before the next attempt: half the exponential step fixed, half random.
    pub fn next_delay(&mut self) -> Duration {
        let exp = self.base.saturating_mul(1u32 << self.attempt.min(16)).min(self.max);
        self.attempt += 1;
        // xorshift64
        self.seed ^= self.seed << 13;
        self.seed ^= self.seed >> 7;
        self.seed ^= self.seed << 17;
        let half = exp / 2;
        half + Duration::from_nanos(self.seed % (half.as_nanos() as u64 + 1))
    }
    pub fn reset(&mut self) {
        self.attempt = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn grows_exponentially_within_jitter_bounds_and_caps() {
        let mut b = Backoff::with_seed(500 * MS, 10_000 * MS, 42);
        for (i, step) in [500u64, 1000, 2000, 4000, 8000, 10_000, 10_000].into_iter().enumerate() {
            let d = b.next_delay();
            assert!(d >= MS * (step / 2) as u32 && d <= MS * step as u32, "attempt {i}: {d:?} not in [{}, {step}] ms", step / 2);
        }
        assert_eq!(b.attempt(), 7);
    }

    #[test]
    fn success_resets_to_the_short_delay() {
        let mut b = Backoff::with_seed(500 * MS, 10_000 * MS, 7);
        for _ in 0..6 {
            b.next_delay();
        }
        b.reset();
        assert!(b.next_delay() <= 500 * MS);
    }

    #[test]
    fn jitter_spreads_clients_out() {
        let delays: std::collections::BTreeSet<_> = (1..20u64).map(|s| Backoff::with_seed(MS * 1000, MS * 60_000, s * 7919).next_delay()).collect();
        assert!(delays.len() > 15, "clients reconnect at different moments");
    }

    #[test]
    fn many_failures_never_overflow() {
        let mut b = Backoff::with_seed(MS, 30_000 * MS, 1);
        for _ in 0..100 {
            assert!(b.next_delay() <= 30_000 * MS);
        }
    }
}
