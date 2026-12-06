import sys, os, json, base64, asyncio, tempfile, hashlib

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(SCRIPT_DIR)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

try:
    from kokoro_engine import synthesize_fast_ptbr as _kokoro_synth
except Exception:
    _kokoro_synth = None

CACHE_DIR = "/tmp/jarvis_tts_cache"
os.makedirs(CACHE_DIR, exist_ok=True)
CFG_PATH = os.path.join(BASE_DIR, "assets", "voices", "voice_config.json")

def load_cfg() -> dict:
    cfg = {"voice": "pm_alex", "rate": "+8%", "pitch": "-4Hz", "mode": "kokoro"}
    if os.path.exists(CFG_PATH):
        try:
            with open(CFG_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
            cfg.update({k: v for k, v in data.items() if v not in (None, "")})
        except Exception:
            pass
    return cfg

def parse_num(val, suffix: str, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(str(val).replace(suffix, "").replace("+", "").strip())))
    except Exception:
        return 0

async def process_job(job: dict) -> dict:
    text = str(job.get("text", "")).strip()
    if not text:
        return {"success": False, "error": "Texto vazio"}

    cfg = load_cfg()
    req_mode = job.get("mode")
    mode = req_mode if req_mode not in (None, "", "auto") else cfg.get("mode", "kokoro")
    voice = str(job.get("voice") or cfg.get("voice") or "pm_alex")
    rn = parse_num(job.get("rate") or cfg.get("rate", "+8%"), "%", -30, 40)
    pn = parse_num(job.get("pitch") or cfg.get("pitch", "-4Hz"), "Hz", -25, 25)

    # 1) Motor primário ultrarrápido 100% local (Kokoro-82M em RAM)
    use_kokoro = (mode in ("kokoro", "auto") or voice.startswith(("pm_", "pf_")))
    if use_kokoro and _kokoro_synth is not None:
        try:
            kv = voice if voice.startswith(("pm_", "pf_")) else "pm_alex"
            speed = max(0.75, min(1.35, 1.0 + (rn / 100.0)))
            b64 = _kokoro_synth(text, voice=kv, speed=speed)
            if b64:
                return {"success": True, "engine": f"kokoro:{kv}", "audioBase64": b64}
        except Exception:
            pass

    # 2) Fallback / modo explícito Edge-TTS (Microsoft)
    out_mp3 = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False).name
    try:
        try:
            import edge_tts
            v_edge = voice if voice.startswith("pt-BR-") else "pt-BR-AntonioNeural"
            ek = hashlib.md5(f"edge:{v_edge}:{rn}:{pn}:{text}".encode("utf-8")).hexdigest()
            ec = os.path.join(CACHE_DIR, f"{ek}.mp3")
            if os.path.exists(ec) and os.path.getsize(ec) > 200:
                with open(ec, "rb") as f:
                    return {"success": True, "engine": f"edge_cache:{v_edge}", "audioBase64": base64.b64encode(f.read()).decode("ascii")}
            await edge_tts.Communicate(text=text, voice=v_edge, rate=f"{rn:+d}%", pitch=f"{pn:+d}Hz").save(out_mp3)
            if os.path.exists(out_mp3) and os.path.getsize(out_mp3) > 200:
                raw_bytes = open(out_mp3, "rb").read()
                try: open(ec, "wb").write(raw_bytes)
                except Exception: pass
                return {"success": True, "engine": f"edge:{v_edge}", "audioBase64": base64.b64encode(raw_bytes).decode("ascii")}
        except Exception:
            pass

        # 3) Último fallback: gTTS
        from gtts import gTTS
        gTTS(text=text, lang="pt", tld="com.br").save(out_mp3)
        with open(out_mp3, "rb") as f:
            return {"success": True, "engine": "gtts", "audioBase64": base64.b64encode(f.read()).decode("ascii")}
    except Exception as e:
        return {"success": False, "error": str(e)}
    finally:
        if os.path.exists(out_mp3):
            try: os.remove(out_mp3)
            except Exception: pass

def main():
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    # Pré-aquece o modelo Kokoro na RAM antes de sinalizar pronto
    if _kokoro_synth is not None:
        try:
            _kokoro_synth("Pronto.", voice="pm_alex", speed=1.08)
        except Exception:
            pass
    sys.stdout.write(json.dumps({"ready": True, "kokoro": _kokoro_synth is not None}) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            job = json.loads(raw)
            res = loop.run_until_complete(process_job(job))
        except Exception as e:
            res = {"success": False, "error": str(e)}
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()

if __name__ == "__main__":
    main()
