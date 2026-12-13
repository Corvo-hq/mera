use crate::{Chunk, Sources};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use mera_audio::{MIC, Resampler, SYSTEM, f32_to_i16};
use std::sync::mpsc::Sender;

fn open(device: &cpal::Device, source: usize, tx: Sender<Chunk>) -> Result<cpal::Stream, String> {
    // On Windows an input stream on an *output* device is a WASAPI loopback of what it plays.
    let config = if source == SYSTEM { device.default_output_config() } else { device.default_input_config() }.map_err(|e| e.to_string())?;
    let mut rs = Resampler::new(config.sample_rate().0, config.channels());
    let err_tx = tx.clone();
    let stream = device
        .build_input_stream(
            &config.into(),
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                let samples = rs.process(data).into_iter().map(f32_to_i16).collect();
                let _ = tx.send(Chunk::Samples { source, samples });
            },
            move |e| {
                let _ = err_tx.send(Chunk::Closed { source, error: Some(e.to_string()) });
            },
            None,
        )
        .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(stream)
}

// held only so the streams keep running until dropped
struct Streams(#[allow(dead_code)] Vec<cpal::Stream>);
// cpal streams are !Send on some hosts; they are only dropped, from the owning thread's handle
unsafe impl Send for Streams {}

pub fn start(tx: Sender<Chunk>, system: bool) -> Result<(Sources, Box<dyn FnMut() + Send>), String> {
    let host = cpal::default_host();
    let mic = host.default_input_device().ok_or("no microphone").and_then(|d| open(&d, MIC, tx.clone()).map_err(|e| e.leak() as &str));
    let sys = if !system {
        Err("not asked for")
    } else if cfg!(target_os = "windows") {
        host.default_output_device().ok_or("no output device").and_then(|d| open(&d, SYSTEM, tx).map_err(|e| e.leak() as &str))
    } else {
        // macOS: system audio needs ScreenCaptureKit (not in v0)
        Err("system audio capture is not available on this platform yet")
    };
    let sources = Sources { system: sys.is_ok(), mic: mic.is_ok() };
    if !sources.system && !sources.mic {
        return Err(mic.err().unwrap_or("no audio device").to_owned());
    }
    let mut streams = Some(Streams([sys.ok(), mic.ok()].into_iter().flatten().collect()));
    Ok((sources, Box::new(move || drop(streams.take()))))
}
