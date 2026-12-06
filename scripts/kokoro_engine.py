import os, io, base64, hashlib, subprocess
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("ORT_INTRA_OP_NUM_THREADS", "2")

import soundfile as sf
from kokoro_onnx import Kokoro

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INT8_PATH = os.path.join(BASE_DIR, "models", "kokoro", "kokoro-v1.0.int8.onnx")
FP32_PATH = os.path.join(BASE_DIR, "models", "kokoro", "kokoro-v1.0.onnx")
MODEL_PATH = INT8_PATH if os.path.exists(INT8_PATH) and os.path.getsize(INT8_PATH) > 10_000_000 else FP32_PATH
VOICES_PATH = os.path.join(BASE_DIR, "models", "kokoro", "voices-v1.0.bin")
CACHE_DIR = "/tmp/jarvis_tts_cache"
os.makedirs(CACHE_DIR, exist_ok=True)

_kokoro = None

def get_kokoro():
    global _kokoro
    if _kokoro is None:
        _kokoro = Kokoro(MODEL_PATH, VOICES_PATH)
    return _kokoro

def _prune_cache(max_files: int = 400):
    try:
        files = [os.path.join(CACHE_DIR, f) for f in os.listdir(CACHE_DIR) if f.endswith(".mp3")]
        if len(files) > max_files:
            files.sort(key=os.path.getmtime)
            for old in files[: len(files) - max_files]:
                try: os.remove(old)
                except Exception: pass
    except Exception:
        pass

def synthesize_fast_ptbr(text: str, voice: str = "pm_alex", speed: float = 1.08) -> str:
    clean = (text or "").strip()
    if not clean:
        return ""
    kv = voice if str(voice).startswith(("pm_", "pf_")) else "pm_alex"
    spd = round(max(0.75, min(1.35, float(speed))), 2)
    tag = "int8" if MODEL_PATH.endswith("int8.onnx") else "fp32"
    key = hashlib.md5(f"{tag}:{kv}:{spd}:{clean}".encode("utf-8")).hexdigest()
    cache_file = os.path.join(CACHE_DIR, f"{key}.mp3")
    if os.path.exists(cache_file) and os.path.getsize(cache_file) > 200:
        with open(cache_file, "rb") as f:
            return base64.b64encode(f.read()).decode("ascii")

    engine = get_kokoro()
    samples, sr = engine.create(clean, voice=kv, speed=spd, lang="pt-br")
    wav_buf = io.BytesIO()
    sf.write(wav_buf, samples, sr, format="WAV")

    proc = subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
         "-ac", "1", "-ar", "24000", "-b:a", "48k", "-f", "mp3", "pipe:1"],
        input=wav_buf.getvalue(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=8
    )
    if proc.returncode != 0 or len(proc.stdout) < 200:
        raise RuntimeError("FFmpeg encode failed")

    with open(cache_file, "wb") as f:
        f.write(proc.stdout)
    _prune_cache()
    return base64.b64encode(proc.stdout).decode("ascii")
