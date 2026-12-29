#!/usr/bin/env python3
"""Offline smoke test for the pinned English Sherpa-ONNX KWS model."""
import sys
import wave
from pathlib import Path

import numpy as np
import sherpa_onnx


def read_wave(path):
    with wave.open(str(path), "rb") as audio:
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2:
            raise RuntimeError("Unsupported official KWS fixture format")
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype=np.int16)
        return samples.astype(np.float32) / 32768.0, audio.getframerate()


def detect(spotter, path):
    samples, sample_rate = read_wave(path)
    stream = spotter.create_stream()
    stream.accept_waveform(sample_rate, samples)
    stream.accept_waveform(sample_rate, np.zeros(int(0.2 * sample_rate), dtype=np.float32))
    stream.input_finished()
    found = []
    while spotter.is_ready(stream):
        spotter.decode_streams([stream])
        # sherpa-onnx 1.13.5 returns the detected keyword as plain text,
        # not a JSON object. An empty string means no keyword was detected.
        keyword = spotter.get_result(stream).strip()
        if keyword:
            found.append(keyword)
            # Reset immediately after a match, as required by the KWS API.
            spotter.reset_stream(stream)
    return found


def main():
    model = Path(sys.argv[1]).resolve()
    encoder = model / "encoder-epoch-12-avg-2-chunk-16-left-64.onnx"
    decoder = model / "decoder-epoch-12-avg-2-chunk-16-left-64.onnx"
    joiner = model / "joiner-epoch-12-avg-2-chunk-16-left-64.onnx"
    tokens = model / "tokens.txt"
    fixture_dir = model / "test_wavs"
    keywords = fixture_dir / "test_keywords.txt"
    wave0 = fixture_dir / "0.wav"
    wave1 = fixture_dir / "1.wav"
    for path in (encoder, decoder, joiner, tokens, keywords, wave0, wave1):
        if not path.is_file():
            raise RuntimeError("Missing official KWS smoke-test asset: " + str(path))

    spotter = sherpa_onnx.KeywordSpotter(
        encoder=str(encoder), decoder=str(decoder), joiner=str(joiner),
        tokens=str(tokens), num_threads=1, keywords_file=str(keywords),
        provider="cpu",
    )
    actual0 = set(detect(spotter, wave0))
    actual1 = set(detect(spotter, wave1))
    if "LIGHT UP" not in actual0:
        raise RuntimeError("Official fixture 0.wav did not detect LIGHT UP")
    if not {"LOVELY CHILD", "FOREVER"}.issubset(actual1):
        raise RuntimeError("Official fixture 1.wav did not detect expected keywords")
    print("English KWS model inference smoke test passed (2 official fixtures).")


if __name__ == "__main__":
    main()
