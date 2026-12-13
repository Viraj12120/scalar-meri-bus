"""Internal CPU-only speech service. Its loopback port is not published."""
import argparse
import io
import json
import os
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit
import wave

import numpy as np
import onnxruntime as ort
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio
from av.error import FFmpegError
from kokoro_onnx import Kokoro


def load_models(directory):
    threads = min(4, os.cpu_count() or 1)
    speech_model = directory / "whisper-small"
    if not (speech_model / "model.bin").is_file():
        speech_model = directory / "whisper-base"
    recognizer = WhisperModel(
        str(speech_model), device="cpu", compute_type="int8", cpu_threads=threads
    )
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(
        str(directory / "kokoro-v1.0.int8.onnx"), sess_options=options,
        providers=["CPUExecutionProvider"]
    )
    speech = Kokoro.from_session(session, str(directory / "voices-v1.0.bin"))
    return recognizer, speech, speech_model.name


def read_wave(data):
    with wave.open(io.BytesIO(data), "rb") as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 16000):
            raise ValueError("Expected mono 16 kHz PCM WAV.")
        return np.frombuffer(source.readframes(source.getnframes()), dtype="<i2").astype(np.float32) / 32768


def wave_bytes(audio, sample_rate):
    output = io.BytesIO()
    if not audio.size or not np.isfinite(audio).all():
        raise RuntimeError("Invalid model audio")
    with wave.open(output, "wb") as target:
        target.setparams((1, 2, sample_rate, 0, "NONE", ""))
        target.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
    return output.getvalue()


def make_handler(recognizer, speech):
    asr_lock = Lock()
    tts_lock = Lock()

    def transcribe(data, language, content_type):
        if content_type == "audio/wav":
            samples = read_wave(data)
        elif content_type in ("audio/webm", "audio/mp4", "audio/ogg", "video/webm", "video/mp4",
                              "application/octet-stream"):
            samples = decode_audio(io.BytesIO(data), sampling_rate=16000)
        else:
            raise ValueError("Unsupported audio recording format.")
        samples = samples[:128000]
        if samples.size < 1600 or float(np.max(np.abs(samples))) < 0.003:
            return ""
        with asr_lock:
            segments, _ = recognizer.transcribe(
                samples, language={"hi-IN": "hi", "mr-IN": "mr"}.get(language, "en"),
                beam_size=3, temperature=0.0, condition_on_previous_text=False,
                without_timestamps=True, max_new_tokens=48
            )
            return " ".join(
                segment.text.strip() for segment in segments
                if segment.no_speech_prob < 0.72 or segment.avg_logprob > -0.55
            ).strip()

    @lru_cache(maxsize=64)
    def speak(text, language):
        hindi = language == "hi-IN"
        text = text.replace("AIIMS", "AIMS")
        with tts_lock:
            audio, rate = speech.create(text, voice="hf_alpha" if hindi else "af_heart",
                                        lang="hi" if hindi else "en-us", speed=1.02)
        return wave_bytes(audio, rate)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, status, data, audio=False):
            body = data if audio else json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "audio/wav" if audio else "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_POST(self):
            url = urlsplit(self.path)
            if url.path not in ("/voice/transcribe", "/voice/speak"):
                return self.respond(404, {"error": "Voice action not found."})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                limit = 260000 if url.path == "/voice/transcribe" else 4096
                if not 0 < length <= limit:
                    return self.respond(400, {"error": "Invalid voice input size."})
                data = self.rfile.read(length)
                if url.path == "/voice/transcribe":
                    language = parse_qs(url.query).get("language", ["en-IN"])[0]
                    return self.respond(200, {"text": transcribe(data, language, self.headers.get_content_type())})
                payload = json.loads(data)
                text = payload.get("text", "")
                if not isinstance(text, str) or not 0 < len(text.strip()) <= 380:
                    return self.respond(400, {"error": "Invalid reply text."})
                language = "hi-IN" if payload.get("language") == "hi-IN" else "en-IN"
                return self.respond(200, speak(text.strip(), language), audio=True)
            except (ValueError, EOFError, AttributeError, wave.Error, FFmpegError):
                return self.respond(400, {"error": "Invalid voice input."})
            except Exception as error:
                # Keep request audio and text out of the service log.
                print("Voice inference error:", type(error).__name__, flush=True)
                return self.respond(500, {"error": "Local voice processing failed."})

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", type=Path, default=Path("models"))
    args = parser.parse_args()
    recognizer, speech, model = load_models(args.models)
    with ThreadingHTTPServer(("127.0.0.1", 0), make_handler(recognizer, speech)) as server:
        print(f"Local speech recognizer: {model}", flush=True)
        print(f"VOICE_PORT={server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
