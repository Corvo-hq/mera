//! Everything between "the OS gave us samples" and "a 100 ms PCM16 frame for the server".
//!
//! Capture back-ends deliver interleaved f32 or i16 at whatever rate the device runs (48 kHz stereo is
//! typical on Windows/macOS; on Linux we ask PulseAudio/PipeWire for 16 kHz mono directly). The server
//! wants 16 kHz mono PCM16 in one stream, so system audio and the microphone are resampled, mixed and
//! cut into frames here. Pure code, no I/O: tested without devices.

/// Sample rate the server expects.
pub const TARGET_RATE: u32 = 16_000;
/// 100 ms at 16 kHz: what the web app sends per WebSocket frame too.
pub const FRAME_SAMPLES: usize = 1_600;

/// Streaming linear resampler + down-mix to mono. Keeps its phase across calls, so feeding a signal
/// in chunks of any size gives the same output as feeding it at once.
#[derive(Debug, Clone)]
pub struct Resampler {
    from: u32,
    channels: usize,
    /// position of the next output sample, in input samples, relative to `prev`
    pos: f64,
    /// last mono input sample of the previous chunk (for interpolation across the boundary)
    prev: Option<f32>,
}

impl Resampler {
    pub fn new(from_rate: u32, channels: u16) -> Self {
        assert!(from_rate > 0 && channels > 0);
        Self { from: from_rate, channels: channels as usize, pos: 0.0, prev: None }
    }

    /// Interleaved f32 in [-1, 1] → 16 kHz mono f32.
    pub fn process(&mut self, interleaved: &[f32]) -> Vec<f32> {
        let mono: Vec<f32> = interleaved.chunks_exact(self.channels).map(|f| f.iter().sum::<f32>() / self.channels as f32).collect();
        if self.from == TARGET_RATE {
            return mono;
        }
        // series = [prev?, mono...]; output at positions pos, pos+step, ... within it
        let step = self.from as f64 / TARGET_RATE as f64;
        let mut series = Vec::with_capacity(mono.len() + 1);
        if let Some(p) = self.prev {
            series.push(p);
        }
        series.extend_from_slice(&mono);
        let mut out = Vec::with_capacity((mono.len() as f64 / step) as usize + 2);
        if series.len() < 2 {
            self.prev = series.last().copied();
            return out;
        }
        let mut pos = self.pos;
        while pos <= (series.len() - 1) as f64 {
            let i = pos.floor() as usize;
            let frac = (pos - i as f64) as f32;
            let a = series[i];
            let b = *series.get(i + 1).unwrap_or(&a);
            out.push(a + (b - a) * frac);
            pos += step;
        }
        // carry the last sample over; positions restart relative to it
        self.pos = pos - (series.len() - 1) as f64;
        self.prev = series.last().copied();
        out
    }
}

pub fn f32_to_i16(x: f32) -> i16 {
    (x.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16
}
pub fn i16_to_f32(x: i16) -> f32 {
    x as f32 / i16::MAX as f32
}

/// Two sources (system audio, microphone) at 16 kHz mono, arriving in chunks of unrelated sizes and
/// timing, mixed into one stream. A source that stops delivering (device unplugged, monitor
/// suspended) must not hold the other one back: after `max_lag` samples of waiting, the missing
/// source counts as silence.
#[derive(Debug)]
pub struct Mixer {
    bufs: [std::collections::VecDeque<i16>; 2],
    active: [bool; 2],
    max_lag: usize,
    /// per-source gain (system audio is often much louder than a voice on the mic)
    pub gain: [f32; 2],
}

pub const SYSTEM: usize = 0;
pub const MIC: usize = 1;

impl Mixer {
    /// `max_lag_ms`: how long one source may lag before it is treated as silent.
    pub fn new(max_lag_ms: u32) -> Self {
        Self { bufs: Default::default(), active: [false; 2], max_lag: (TARGET_RATE * max_lag_ms / 1000) as usize, gain: [1.0, 1.0] }
    }

    pub fn push(&mut self, source: usize, samples: &[i16]) {
        self.active[source] = true;
        self.bufs[source].extend(samples.iter().copied());
    }

    /// Mark a source gone (stream ended): stop waiting for it at all.
    pub fn close(&mut self, source: usize) {
        self.active[source] = false;
    }

    /// Mixed samples ready now.
    pub fn pull(&mut self) -> Vec<i16> {
        let [a, b] = &self.bufs;
        let n = match (self.active[0], self.active[1]) {
            (true, true) => {
                let (short, long) = (a.len().min(b.len()), a.len().max(b.len()));
                // wait for the slower one, up to max_lag
                if long > short + self.max_lag { long - self.max_lag } else { short }
            }
            _ => a.len().max(b.len()),
        };
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            let x = self.bufs[0].pop_front().map_or(0.0, |s| s as f32 * self.gain[0]);
            let y = self.bufs[1].pop_front().map_or(0.0, |s| s as f32 * self.gain[1]);
            out.push((x + y).clamp(i16::MIN as f32, i16::MAX as f32) as i16);
        }
        out
    }
}

/// Cuts a stream into fixed-size frames, keeping the remainder for next time.
#[derive(Debug, Default)]
pub struct Framer {
    pending: Vec<i16>,
}
impl Framer {
    pub fn push(&mut self, samples: &[i16]) -> Vec<Vec<i16>> {
        self.pending.extend_from_slice(samples);
        let full = self.pending.len() / FRAME_SAMPLES * FRAME_SAMPLES;
        let rest = self.pending.split_off(full);
        let frames = std::mem::replace(&mut self.pending, rest).chunks(FRAME_SAMPLES).map(<[i16]>::to_vec).collect();
        frames
    }
}

/// Level for a meter: RMS in [0, 1].
pub fn rms(samples: &[i16]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f64 = samples.iter().map(|&s| (s as f64 / i16::MAX as f64).powi(2)).sum();
    (sum / samples.len() as f64).sqrt() as f32
}

/// Parse a little-endian PCM16 byte stream that may split samples across reads.
#[derive(Debug, Default)]
pub struct Pcm16Decoder {
    odd: Option<u8>,
}
impl Pcm16Decoder {
    pub fn decode(&mut self, bytes: &[u8]) -> Vec<i16> {
        let mut out = Vec::with_capacity(bytes.len() / 2 + 1);
        let mut it = bytes.iter().copied();
        if let Some(lo) = self.odd.take() {
            match it.next() {
                Some(hi) => out.push(i16::from_le_bytes([lo, hi])),
                None => {
                    self.odd = Some(lo);
                    return out;
                }
            }
        }
        let rest: Vec<u8> = it.collect();
        let mut chunks = rest.chunks_exact(2);
        out.extend(chunks.by_ref().map(|c| i16::from_le_bytes([c[0], c[1]])));
        self.odd = chunks.remainder().first().copied();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    fn sine(rate: u32, hz: f32, secs: f32, channels: u16) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        (0..n).flat_map(|i| std::iter::repeat_n((TAU * hz * i as f32 / rate as f32).sin() * 0.5, channels as usize)).collect()
    }
    /// dominant frequency by counting zero crossings
    fn freq(x: &[f32], rate: u32) -> f32 {
        let z = x.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
        z as f32 * rate as f32 / x.len() as f32
    }

    #[test]
    fn resampling_48k_stereo_keeps_pitch_and_duration() {
        let out = Resampler::new(48_000, 2).process(&sine(48_000, 440.0, 1.0, 2));
        assert!((out.len() as i32 - 16_000).abs() <= 2, "{}", out.len());
        assert!((freq(&out, 16_000) - 440.0).abs() < 3.0, "{}", freq(&out, 16_000));
    }

    #[test]
    fn chunked_resampling_matches_one_shot() {
        // device callbacks deliver odd sizes; the result must not depend on them
        let input = sine(44_100, 300.0, 0.5, 2);
        let whole = Resampler::new(44_100, 2).process(&input);
        let mut r = Resampler::new(44_100, 2);
        let mut parts = Vec::new();
        for chunk in input.chunks(2 * 37) {
            parts.extend(r.process(chunk));
        }
        assert!((whole.len() as i32 - parts.len() as i32).abs() <= 1);
        for (a, b) in whole.iter().zip(&parts) {
            assert!((a - b).abs() < 1e-4);
        }
    }

    #[test]
    fn stereo_downmix_averages_channels() {
        let out = Resampler::new(16_000, 2).process(&[0.5, -0.5, 1.0, 0.0]);
        assert_eq!(out, vec![0.0, 0.5]);
    }

    #[test]
    fn mixing_adds_sources_and_clips_instead_of_wrapping() {
        let mut m = Mixer::new(200);
        m.push(SYSTEM, &[1000, 30_000, -30_000]);
        m.push(MIC, &[500, 10_000, -10_000]);
        assert_eq!(m.pull(), vec![1500, i16::MAX, i16::MIN]);
    }

    #[test]
    fn mixing_waits_for_the_slower_source_but_not_forever() {
        let mut m = Mixer::new(100); // 1600 samples
        m.push(SYSTEM, &vec![1; 1000]);
        m.push(MIC, &vec![2; 400]);
        assert_eq!(m.pull(), vec![3; 400], "only what both have");
        // the mic stalls; system audio keeps coming
        m.push(SYSTEM, &vec![1; 3000]);
        let out = m.pull();
        assert_eq!(out.len(), 3600 - 1600, "waits at most 100 ms for the mic");
        assert!(out.iter().all(|&s| s == 1));
        // the mic catches up later and its samples are not lost
        m.push(MIC, &vec![2; 1600]);
        assert_eq!(m.pull(), vec![3; 1600]);
    }

    #[test]
    fn a_closed_source_never_blocks() {
        let mut m = Mixer::new(1000);
        m.push(MIC, &[5; 10]);
        m.push(SYSTEM, &[1; 3]);
        m.close(SYSTEM);
        assert_eq!(m.pull(), [vec![6; 3], vec![5; 7]].concat());
    }

    #[test]
    fn framer_emits_full_100ms_frames_and_keeps_the_rest() {
        let mut f = Framer::default();
        assert!(f.push(&vec![0; 1000]).is_empty());
        let frames = f.push(&vec![1; 2500]);
        assert_eq!(frames.len(), 2);
        assert!(frames.iter().all(|fr| fr.len() == FRAME_SAMPLES));
        assert_eq!(frames[0][..1000], [0; 1000]);
        // 300 samples were left over; they lead the next frame
        let next = f.push(&vec![2; 1300]);
        assert_eq!(next.len(), 1);
        assert_eq!(next[0][..300], [1; 300]);
        assert_eq!(next[0][300..], [2; 1300]);
    }

    #[test]
    fn pcm_decoder_handles_samples_split_across_reads() {
        let mut d = Pcm16Decoder::default();
        let bytes: Vec<u8> = [1i16, -2, 300].iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut out = d.decode(&bytes[..3]);
        out.extend(d.decode(&bytes[3..4]));
        out.extend(d.decode(&bytes[4..]));
        assert_eq!(out, vec![1, -2, 300]);
    }

    #[test]
    fn rms_of_silence_and_full_scale() {
        assert_eq!(rms(&[0; 100]), 0.0);
        assert!((rms(&[i16::MAX; 100]) - 1.0).abs() < 1e-6);
    }
}
