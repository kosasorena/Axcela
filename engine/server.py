import json
import os
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from vosk import Model, KaldiRecognizer

HOST = "127.0.0.1"
PORT = 8765
SAMPLE_RATE = 16000
MODEL_DIR = os.getenv("VOSK_MODEL_DIR", "/opt/models/vosk-model-small-ja-0.22")
PIPER_MODEL = os.getenv("PIPER_MODEL", "/opt/models/ja_JP-hi_fi_captain-medium.onnx")
PIPER_SPEAKER = os.getenv("PIPER_SPEAKER", "0")

# Load Vosk only for the recognition request, then release it before Piper
# starts. This lowers peak memory use on Render Free (512 MB).

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("[engine] " + fmt % args, flush=True)

    def _json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": True, "vosk": True, "piper": Path(PIPER_MODEL).exists()})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 12_000_000:
            return self._json(400, {"error": "invalid audio size"})

        if self.path == "/transcribe":
            audio = self.rfile.read(length)
            try:
                import gc
                model = Model(MODEL_DIR)
                recognizer = KaldiRecognizer(model, SAMPLE_RATE)
                recognizer.SetWords(False)
                recognizer.AcceptWaveform(audio)
                result = json.loads(recognizer.FinalResult())
                text = result.get("text", "")
                del recognizer
                del model
                gc.collect()
                return self._json(200, {"text": text})
            except Exception as exc:
                print(f"Vosk error: {exc}", flush=True)
                return self._json(500, {"error": "recognition failed"})

        if self.path == "/tts":
            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                text = str(payload.get("text", "")).strip()
                if not text or len(text) > 300:
                    return self._json(400, {"error": "text must be 1-300 characters"})
                with tempfile.TemporaryDirectory() as temp_dir:
                    output = str(Path(temp_dir) / "speech.wav")
                    command = [
                        "python", "-m", "piper_tts",
                        "-m", PIPER_MODEL,
                        "-s", PIPER_SPEAKER,
                        "-f", output,
                        "--", text
                    ]
                    run = subprocess.run(command, capture_output=True, text=True, timeout=45)
                    if run.returncode != 0 or not Path(output).exists():
                        print("Piper stderr: " + run.stderr[-2000:], flush=True)
                        return self._json(500, {"error": "speech synthesis failed"})
                    audio = Path(output).read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(audio)))
                self.end_headers()
                self.wfile.write(audio)
                return
            except subprocess.TimeoutExpired:
                return self._json(504, {"error": "Piper timed out"})
            except Exception as exc:
                print(f"Piper error: {exc}", flush=True)
                return self._json(500, {"error": "speech synthesis failed"})

        return self._json(404, {"error": "not found"})

if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Local voice engine listening on {HOST}:{PORT}", flush=True)
    server.serve_forever()
