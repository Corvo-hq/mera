//! Play a short WAV clip (a speaker's voice, to check who it is).
//!
//! * Linux: `paplay` (PulseAudio / PipeWire, the same package as `parec`), else `pw-play`.
//!   `MERA_PLAYER=<command>` uses another player (tests use one that does nothing).
//! * Windows / macOS: the default output device through cpal.

use crate::file::read_wav;

/// A clip that is playing. Dropping it stops it.
pub struct Player {
    #[cfg(target_os = "linux")]
    child: std::process::Child,
    #[cfg(target_os = "linux")]
    path: std::path::PathBuf,
    #[cfg(not(target_os = "linux"))]
    stream: Option<cpal::Stream>,
    #[cfg(not(target_os = "linux"))]
    done: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

// cpal streams are !Send on some hosts; the player is only polled and dropped from one owner
unsafe impl Send for Player {}

/// Mono 16-bit samples at `from` Hz as interleaved f32 at `to` Hz on `channels` channels (linear).
pub fn to_output(samples: &[i16], from: u32, to: u32, channels: u16) -> Vec<f32> {
    if samples.is_empty() || from == 0 || to == 0 {
        return vec![];
    }
    let n = (samples.len() as u64 * to as u64 / from as u64) as usize;
    let step = from as f64 / to as f64;
    let mut out = Vec::with_capacity(n * channels as usize);
    for i in 0..n {
        let pos = i as f64 * step;
        let a = pos.floor() as usize;
        let b = (a + 1).min(samples.len() - 1);
        let frac = (pos - a as f64) as f32;
        let v = (samples[a] as f32 * (1.0 - frac) + samples[b] as f32 * frac) / 32768.0;
        out.extend(std::iter::repeat_n(v, channels as usize));
    }
    out
}

impl Player {
    pub fn play(wav: &[u8]) -> Result<Self, String> {
        let (rate, channels, samples) = read_wav(wav)?;
        if channels != 1 {
            return Err("only mono clips".into());
        }
        Self::start(wav, rate, samples)
    }

    #[cfg(target_os = "linux")]
    fn start(wav: &[u8], _rate: u32, _samples: Vec<i16>) -> Result<Self, String> {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let path = std::env::temp_dir().join(format!("mera-clip-{}-{}.wav", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::write(&path, wav).map_err(|e| e.to_string())?;
        let players: Vec<String> = match std::env::var("MERA_PLAYER") {
            Ok(p) if !p.is_empty() => vec![p],
            _ => vec!["paplay".into(), "pw-play".into()],
        };
        let mut last = String::new();
        for p in players {
            match std::process::Command::new(&p).arg(&path).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn() {
                Ok(child) => return Ok(Self { child, path }),
                Err(e) => last = format!("{p}: {e}"),
            }
        }
        let _ = std::fs::remove_file(&path);
        Err(format!("no audio player ({last})"))
    }

    #[cfg(not(target_os = "linux"))]
    fn start(_wav: &[u8], rate: u32, samples: Vec<i16>) -> Result<Self, String> {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        use std::sync::Arc;
        use std::sync::atomic::{AtomicBool, Ordering};
        let device = cpal::default_host().default_output_device().ok_or("no output device")?;
        let config = device.default_output_config().map_err(|e| e.to_string())?;
        let data = to_output(&samples, rate, config.sample_rate().0, config.channels());
        let done = Arc::new(AtomicBool::new(false));
        let (d2, mut at) = (done.clone(), 0usize);
        let stream = device
            .build_output_stream(
                &config.into(),
                move |out: &mut [f32], _: &cpal::OutputCallbackInfo| {
                    for o in out.iter_mut() {
                        *o = data.get(at).copied().unwrap_or(0.0);
                        at += 1;
                    }
                    if at >= data.len() {
                        d2.store(true, Ordering::Relaxed);
                    }
                },
                |_| {},
                None,
            )
            .map_err(|e| e.to_string())?;
        stream.play().map_err(|e| e.to_string())?;
        Ok(Self { stream: Some(stream), done })
    }

    /// The clip has played to the end (or the player stopped).
    pub fn finished(&mut self) -> bool {
        #[cfg(target_os = "linux")]
        return !matches!(self.child.try_wait(), Ok(None));
        #[cfg(not(target_os = "linux"))]
        return self.done.load(std::sync::atomic::Ordering::Relaxed);
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        #[cfg(target_os = "linux")]
        {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_file(&self.path);
        }
        #[cfg(not(target_os = "linux"))]
        drop(self.stream.take());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clip_is_resampled_to_the_device() {
        // 16 kHz → 48 kHz stereo: three times the frames, each on both channels, ramping between samples
        let out = to_output(&[0, 16384], 16_000, 48_000, 2);
        assert_eq!(out.len(), 6 * 2);
        assert_eq!(out[0], 0.0);
        assert_eq!(out[0], out[1]);
        assert!((out[2] - 1.0 / 6.0).abs() < 1e-3, "{}", out[2]);
        assert!((out[4] - 2.0 / 6.0).abs() < 1e-3);
        // same rate, mono: the samples as they are
        assert_eq!(to_output(&[16384, -16384], 16_000, 16_000, 1), vec![0.5, -0.5]);
        assert!(to_output(&[], 16_000, 48_000, 2).is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_player_runs_on_the_clip_and_stopping_cleans_up() {
        let wav = crate::file::tests::wav(16_000, 1, &[0i16; 1600]);
        // the player gets the clip as a file (`sleep <file>` exits at once, as a short clip would)
        unsafe { std::env::set_var("MERA_PLAYER", "/bin/sleep") };
        let mut p = Player::play(&wav).unwrap();
        let path = p.path.clone();
        assert!(path.exists());
        let t = std::time::Instant::now();
        while !p.finished() {
            assert!(t.elapsed().as_secs() < 5);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        drop(p);
        assert!(!path.exists());
        unsafe { std::env::set_var("MERA_PLAYER", "/nonexistent/player") };
        assert!(Player::play(&wav).err().unwrap().contains("no audio player"));
        assert!(Player::play(&crate::file::tests::wav(16_000, 2, &[0i16; 4])).is_err(), "stereo clips are refused");
    }
}
