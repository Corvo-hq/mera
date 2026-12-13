//! Capture the meeting: what you hear (system audio) plus your microphone, mixed into the 16 kHz mono
//! PCM16 stream the server takes, in 100 ms frames.
//!
//! * Linux: PulseAudio / PipeWire via `parec` (the default sink's monitor + the default source).
//! * Windows: WASAPI through cpal; system audio is a loopback stream on the default output device.
//! * macOS: the microphone through cpal. System audio needs ScreenCaptureKit (macOS 13+) and is not
//!   in v0: the app says "microphone only".

use mera_audio::{Framer, Mixer, MIC, SYSTEM, rms};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;

mod file;
mod playback;
pub use playback::{Player, to_output};
#[cfg(target_os = "linux")]
mod linux;
#[cfg(not(target_os = "linux"))]
mod cpal_backend;

/// Which sources are actually running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sources {
    pub system: bool,
    pub mic: bool,
}

pub enum Chunk {
    Samples { source: usize, samples: Vec<i16> },
    Closed { source: usize, error: Option<String> },
}

/// A running capture. Frames arrive on `frames`; dropping the handle stops the devices.
pub struct Capture {
    pub frames: Receiver<Vec<i16>>,
    pub sources: Sources,
    level: Arc<Mutex<f32>>,
    stop: Box<dyn FnMut() + Send>,
}

impl Capture {
    /// Start system audio + mic. Fails only if neither source can start.
    ///
    /// `MERA_CAPTURE_FILE=<16-bit WAV>` plays that file instead (demos, measurements, tests).
    pub fn start() -> Result<Self, String> {
        match std::env::var("MERA_CAPTURE_FILE") {
            Ok(path) if !path.is_empty() => Self::from_file(&path),
            _ => Self::devices(),
        }
    }

    /// The real devices.
    pub fn devices() -> Result<Self, String> {
        Self::open(true)
    }

    /// The microphone alone (recording your voiceprint: what plays must not get into it).
    /// `MERA_CAPTURE_FILE` stands in for it too.
    pub fn microphone() -> Result<Self, String> {
        match std::env::var("MERA_CAPTURE_FILE") {
            Ok(path) if !path.is_empty() => Self::from_file(&path),
            _ => Self::open(false),
        }
    }

    fn open(system: bool) -> Result<Self, String> {
        let (tx, rx) = channel::<Chunk>();
        #[cfg(target_os = "linux")]
        let (sources, stop) = linux::start(tx, system)?;
        #[cfg(not(target_os = "linux"))]
        let (sources, stop) = cpal_backend::start(tx, system)?;
        Ok(Self::mixed(rx, sources, stop))
    }

    /// Frames from somewhere else (tests): the stream ends when the sender is dropped.
    pub fn from_frames(frames: Receiver<Vec<i16>>) -> Self {
        Self { frames, sources: Sources { system: false, mic: true }, level: Arc::new(Mutex::new(0.0)), stop: Box::new(|| {}) }
    }

    /// A WAV file played in real time as the system audio.
    pub fn from_file(path: &str) -> Result<Self, String> {
        let (tx, rx) = channel::<Chunk>();
        let (sources, stop) = file::start(path, tx)?;
        Ok(Self::mixed(rx, sources, stop))
    }

    fn mixed(rx: Receiver<Chunk>, sources: Sources, stop: Box<dyn FnMut() + Send>) -> Self {
        let (ftx, frx) = channel();
        let level = Arc::new(Mutex::new(0.0));
        spawn_mixer(rx, ftx, sources, level.clone());
        Self { frames: frx, sources, level, stop }
    }

    /// Recent loudness of the mixed signal, 0–1.
    pub fn level(&self) -> f32 {
        *self.level.lock().unwrap()
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        (self.stop)();
    }
}

/// Mix the per-source chunks and cut 100 ms frames. Ends when every source has closed.
fn spawn_mixer(rx: Receiver<Chunk>, frames: Sender<Vec<i16>>, sources: Sources, level: Arc<Mutex<f32>>) {
    thread::Builder::new()
        .name("mera-mixer".into())
        .spawn(move || {
            // 250 ms: a stalled monitor (nothing playing, sink suspended) can't delay the mic more than that
            let mut mixer = Mixer::new(250);
            let mut framer = Framer::default();
            let mut open = [sources.system, sources.mic];
            if !sources.system {
                mixer.close(SYSTEM);
            }
            if !sources.mic {
                mixer.close(MIC);
            }
            while let Ok(chunk) = rx.recv() {
                match chunk {
                    Chunk::Samples { source, samples } => mixer.push(source, &samples),
                    Chunk::Closed { source, .. } => {
                        mixer.close(source);
                        open[source] = false;
                    }
                }
                for frame in framer.push(&mixer.pull()) {
                    *level.lock().unwrap() = rms(&frame);
                    if frames.send(frame).is_err() {
                        return;
                    }
                }
                if !open[0] && !open[1] {
                    return;
                }
            }
        })
        .expect("spawn mixer");
}
