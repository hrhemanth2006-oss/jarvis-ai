#!/usr/bin/env python3
"""Offline smoke test for official English KWS fixtures and the actual Hey JARVIS phrase."""
import sys
import wave
from pathlib import Path

import numpy as np
import sherpa_onnx


def read_wave(path):
    with wave.open(str(path), "rb") as audio:
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2:
            raise RuntimeError("Unsupported KWS fixture format")
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype=np.int16)
        return samples.astype(np.float32) / 32768.0, audio.getframerate()


def detect(spotter, path, tail_padding_seconds=0.2):
    samples, sample_rate = read_wave(path)
    stream = spotter.create_stream()
    stream.accept_waveform(sample_rate, samples)
    stream.accept_waveform(
        sample_rate,
        np.zeros(int(tail_padding_seconds * sample_rate), dtype=np.float32),
    )
    stream.input_finished()
    found = []
    while spotter.is_ready(stream):
        spotter.decode_streams([stream])
        keyword = spotter.get_result(stream).strip()
        if keyword:
            found.append(keyword)
            spotter.reset_stream(stream)
    return found


def make_spotter(model, keywords_file):
    return sherpa_onnx.KeywordSpotter(
        encoder=str(model / "encoder-epoch-12-avg-2-chunk-16-left-64.onnx"),
        decoder=str(model / "decoder-epoch-12-avg-2-chunk-16-left-64.onnx"),
        joiner=str(model / "joiner-epoch-12-avg-2-chunk-16-left-64.onnx"),
        tokens=str(model / "tokens.txt"),
        num_threads=1,
        keywords_file=str(keywords_file),
        keywords_score=1.5,
        keywords_threshold=0.25,
        num_trailing_blanks=2,
        provider="cpu",
    )


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: wake-model-smoke.py MODEL_DIR HEY_JARVIS_WAV")
    model = Path(sys.argv[1]).resolve()
    hey_jarvis_wave = Path(sys.argv[2]).resolve()
    fixture_dir = model / "test_wavs"
    official_keywords = fixture_dir / "test_keywords.txt"
    wave0 = fixture_dir / "0.wav"
    wave1 = fixture_dir / "1.wav"
    generated_keywords = model / "keywords.txt"
    required = (
        model / "encoder-epoch-12-avg-2-chunk-16-left-64.onnx",
        model / "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
        model / "joiner-epoch-12-avg-2-chunk-16-left-64.onnx",
        model / "tokens.txt",
        official_keywords,
        wave0,
        wave1,
        generated_keywords,
        hey_jarvis_wave,
    )
    for path in required:
        if not path.is_file():
            raise RuntimeError("Missing KWS smoke-test asset: " + str(path))

    official_spotter = make_spotter(model, official_keywords)
    actual0 = set(detect(official_spotter, wave0))
    actual1 = set(detect(official_spotter, wave1))
    if "LIGHT UP" not in actual0:
        raise RuntimeError("Official fixture 0.wav did not detect LIGHT UP")
    if not {"LOVELY CHILD", "FOREVER"}.issubset(actual1):
        raise RuntimeError("Official fixture 1.wav did not detect expected keywords")

    hey_spotter = make_spotter(model, generated_keywords)
    actual_hey = set(detect(hey_spotter, hey_jarvis_wave, tail_padding_seconds=0.5))
    if "HEY JARVIS" not in actual_hey:
        raise RuntimeError(
            "Generated Hey JARVIS speech was not detected; actual results: "
            + repr(sorted(actual_hey))
        )
    print("English KWS passed official fixtures and generated HEY JARVIS speech.")


if __name__ == "__main__":
    main()
