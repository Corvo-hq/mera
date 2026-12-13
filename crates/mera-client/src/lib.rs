//! The desktop app's connection to a Mera server.
pub mod api;
pub mod backoff;
pub mod captions;
pub mod config;
pub mod dto;
pub mod enroll;
pub mod session;

pub use api::{Api, ApiError, Me, MeetingSummary, Pairing, PollResult};
pub use session::{Event, LiveSession, SessionCommand};
