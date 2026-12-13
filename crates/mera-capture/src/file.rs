//! A WAV file played in real time as the "system audio" source: for demos, measurements and tests
//! without capturing anyone's real microphone or speakers.
use crate::{Chunk, Sources};
use mera_audio::{Resampler, SYSTEM, f32_to_i16, i16_to_f32};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// PCM16 WAV → (sample rate, channels, interleaved samples).
pub fn read_wav(bytes: &[u8]) -> Result<(u32, u16, Vec<i16>), String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a WAV file".into());
    }
    let (mut fmt, mut pos) = (None, 12);
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &bytes[pos + 8..(pos + 8 + len).min(bytes.len())];
        match id {
            b"fmt " if body.len() >= 16 => {
                let format = u16::from_le_bytes([body[0], body[1]]);
                let channels = u16::from_le_bytes([body[2], body[3]]);
                let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
                let bits = u16::from_le_bytes([body[14], body[15]]);
                if format != 1 || bits != 16 {
                    return Err("only 16-bit PCM WAV is supported".into());
                }
                fmt = Some((rate, channels));
            }
            b"data" => {
                let (rate, channels) = fmt.ok_or("WAV data before its format")?;
                let samples = body.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
                return Ok((rate, channels, samples));
            }
            _ => {}
        }
        pos += 8 + len + (len & 1);
    }
    Err("WAV file has no audio".into())
}

pub fn start(path: &str, tx: Sender<Chunk>) -> Result<(Sources, Box<dyn FnMut() + Send>), String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    let (rate, channels, samples) = read_wav(&bytes)?;
    let mut rs = Resampler::new(rate, channels);
    let pcm: Vec<i16> = rs.process(&samples.iter().map(|&s| i16_to_f32(s)).collect::<Vec<_>>()).into_iter().map(f32_to_i16).collect();
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    std::thread::Builder::new()
        .name("mera-file-source".into())
        .spawn(move || {
            let t0 = Instant::now();
            let silence = [0i16; 320];
            // 20 ms chunks at the pace of the clock, like a sound card; after the file, a quiet room
            // (a device doesn't stop when nobody talks, and the last line only ends on silence)
            for i in 0.. {
                if stopped.load(Ordering::Relaxed) {
                    break;
                }
                let due = t0 + Duration::from_millis(20 * i as u64);
                if let Some(wait) = due.checked_duration_since(Instant::now()) {
                    std::thread::sleep(wait);
                }
                let chunk = pcm.get(i * 320..((i + 1) * 320).min(pcm.len())).filter(|c| !c.is_empty()).unwrap_or(&silence);
                if tx.send(Chunk::Samples { source: SYSTEM, samples: chunk.to_vec() }).is_err() {
                    return;
                }
            }
            let _ = tx.send(Chunk::Closed { source: SYSTEM, error: None });
        })
        .map_err(|e| e.to_string())?;
    Ok((Sources { system: true, mic: false }, Box::new(move || stop.store(true, Ordering::Relaxed))))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn wav(rate: u32, channels: u16, samples: &[i16]) -> Vec<u8> {
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut v = b"RIFF".to_vec();
        v.extend((36 + data.len() as u32).to_le_bytes());
        v.extend(b"WAVEfmt ");
        v.extend(16u32.to_le_bytes());
        v.extend(1u16.to_le_bytes());
        v.extend(channels.to_le_bytes());
        v.extend(rate.to_le_bytes());
        v.extend((rate * channels as u32 * 2).to_le_bytes());
        v.extend((channels * 2).to_le_bytes());
        v.extend(16u16.to_le_bytes());
        // a chunk other readers skip, odd-sized to check the pad byte
        v.extend(b"LIST");
        v.extend(3u32.to_le_bytes());
        v.extend([1, 2, 3, 0]);
        v.extend(b"data");
        v.extend((data.len() as u32).to_le_bytes());
        v.extend(data);
        v
    }

    #[test]
    fn reads_pcm16_and_skips_unknown_chunks() {
        let (rate, ch, s) = read_wav(&wav(48_000, 2, &[1, -1, 300, -300])).unwrap();
        assert_eq!((rate, ch, s), (48_000, 2, vec![1, -1, 300, -300]));
    }

    #[test]
    fn rejects_what_it_cannot_play() {
        assert!(read_wav(b"not audio at all").is_err());
        let mut float = wav(16_000, 1, &[0; 4]);
        float[20] = 3; // IEEE float
        assert_eq!(read_wav(&float).unwrap_err(), "only 16-bit PCM WAV is supported");
    }

    #[test]
    fn the_fixture_plays_in_real_time_as_system_audio() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/shared/fixtures/audio/intro-zh.wav");
        let (tx, rx) = std::sync::mpsc::channel();
        let (sources, mut stop) = start(path, tx).unwrap();
        assert_eq!(sources, Sources { system: true, mic: false });
        let t0 = Instant::now();
        let mut got = 0;
        while got < 16_000 / 2 {
            match rx.recv().unwrap() {
                Chunk::Samples { source, samples } => {
                    assert_eq!(source, SYSTEM);
                    got += samples.len();
                }
                Chunk::Closed { .. } => panic!("closed early"),
            }
        }
        // half a second of audio takes about half a second
        let took = t0.elapsed();
        assert!(took >= Duration::from_millis(430) && took < Duration::from_millis(900), "{took:?}");
        stop();
    }

    #[test]
    fn keeps_time_with_silence_after_the_file_and_stops_when_told() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("short.wav");
        std::fs::write(&path, wav(16_000, 1, &[1000; 1600])).unwrap(); // 100 ms
        let (tx, rx) = std::sync::mpsc::channel();
        let (_, mut stop) = start(path.to_str().unwrap(), tx).unwrap();
        let mut samples = vec![];
        while samples.len() < 4800 {
            if let Chunk::Samples { samples: s, .. } = rx.recv().unwrap() {
                samples.extend(s);
            }
        }
        assert!(samples[..1600].iter().all(|&s| s != 0));
        assert!(samples[1600..4800].iter().all(|&s| s == 0));
        stop();
        let closed = std::iter::from_fn(|| rx.recv_timeout(Duration::from_secs(1)).ok()).any(|c| matches!(c, Chunk::Closed { .. }));
        assert!(closed);
    }
}
