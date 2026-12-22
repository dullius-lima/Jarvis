import sys, os, json, base64, asyncio, tempfile, hashlib, subprocess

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

FEMALE_VOICES = {
    "pt-BR-FranciscaNeural", "pt-BR-ThalitaNeural", "pt-BR-ManuelaNeural",
    "pt-BR-BrendaNeural", "pt-BR-GiovannaNeural", "pt-BR-LeticiaNeural",
    "pt-BR-YaraNeural", "pt-BR-ElzaNeural", "pf_dora"
}

PROFILES = {
    "pt-BR-AntonioNeural": {"mul": 0.94, "bass": 4},
    "pt-BR-DonatoNeural": {"mul": 0.85, "bass": 7},
    "pt-BR-HumbertoNeural": {"mul": 0.90, "bass": 5},
    "pt-BR-FabioNeural": {"mul": 1.02, "bass": 2},
    "pt-BR-NicolauNeural": {"mul": 0.89, "bass": 6},
    "pt-BR-ValerioNeural": {"mul": 0.87, "bass": 6},
    "pt-BR-JulioNeural": {"mul": 0.98, "bass": 3},
    "pt-BR-FranciscaNeural": {"mul": 1.03, "bass": 0},
    "pt-BR-ThalitaNeural": {"mul": 1.08, "bass": 0},
    "pt-BR-ManuelaNeural": {"mul": 0.98, "bass": 1},
    "pt-BR-BrendaNeural": {"mul": 1.05, "bass": 0},
    "pt-BR-GiovannaNeural": {"mul": 1.11, "bass": 0},
}

def load_cfg() -> dict:
    cfg = {"voice": "pt-BR-AntonioNeural", "rate": "+8%", "pitch": "-4Hz", "mode": "edge"}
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

async def synthesize_edge_with_retry(text: str, v_edge: str, rn: int, pn: int, out_mp3: str) -> bytes:
    import edge_tts
    last_err = None
    for attempt in range(3):
        try:
            if os.path.exists(out_mp3):
                try: os.remove(out_mp3)
                except Exception: pass
            comm = edge_tts.Communicate(text=text, voice=v_edge, rate=f"{rn:+d}%", pitch=f"{pn:+d}Hz")
            await asyncio.wait_for(comm.save(out_mp3), timeout=7.5)
            if os.path.exists(out_mp3) and os.path.getsize(out_mp3) > 200:
                with open(out_mp3, "rb") as f:
                    return f.read()
        except Exception as e:
            last_err = e
            await asyncio.sleep(0.22 * (attempt + 1))
    raise RuntimeError(f"edge_tts falhou apos 3 tentativas: {last_err}")

async def process_job(job: dict) -> dict:
    text = str(job.get("text", "")).strip()
    if not text:
        return {"success": False, "error": "Texto vazio"}

    cfg = load_cfg()
    req_mode = str(job.get("mode") or "").strip()
    mode = req_mode if req_mode not in ("", "auto") else str(cfg.get("mode") or "edge")
    voice = str(job.get("voice") or cfg.get("voice") or "pt-BR-AntonioNeural").strip()
    rn = parse_num(job.get("rate") or cfg.get("rate", "+8%"), "%", -30, 50)
    pn = parse_num(job.get("pitch") or cfg.get("pitch", "-4Hz"), "Hz", -30, 30)

    # 1) Motor Local Offline Kokoro-82M SOMENTE se explicitamente configurado como kokoro ou voz pm_/pf_
    if (mode == "kokoro" or voice.startswith(("pm_", "pf_"))) and _kokoro_synth is not None:
        try:
            kv = voice if voice.startswith(("pm_", "pf_")) else ("pf_dora" if voice in FEMALE_VOICES else "pm_alex")
            speed = max(0.75, min(1.40, 1.0 + (rn / 100.0)))
            b64 = _kokoro_synth(text, voice=kv, speed=speed)
            if b64:
                return {"success": True, "engine": f"kokoro:{kv}", "audioBase64": b64}
        except Exception:
            pass

    # 2) Motor Neural Edge-TTS com cache exato por perfil + 3 tentativas automaticas
    out_mp3 = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False).name
    try:
        v_edge = voice if voice.startswith("pt-BR-") else "pt-BR-AntonioNeural"
        ek = hashlib.md5(f"v2:edge:{v_edge}:{rn}:{pn}:{text}".encode("utf-8")).hexdigest()
        ec = os.path.join(CACHE_DIR, f"{ek}.mp3")
        if os.path.exists(ec) and os.path.getsize(ec) > 200:
            with open(ec, "rb") as f:
                return {"success": True, "engine": f"edge_cache:{v_edge}", "audioBase64": base64.b64encode(f.read()).decode("ascii")}

        try:
            raw_bytes = await synthesize_edge_with_retry(text, v_edge, rn, pn, out_mp3)
            try:
                with open(ec, "wb") as f:
                    f.write(raw_bytes)
            except Exception:
                pass
            return {"success": True, "engine": f"edge:{v_edge}", "audioBase64": base64.b64encode(raw_bytes).decode("ascii")}
        except Exception:
            pass

        # 3) Fallback neural local preservando genero/velocidade (se Microsoft ficar fora do ar)
        if _kokoro_synth is not None:
            try:
                kv = "pf_dora" if v_edge in FEMALE_VOICES else "pm_alex"
                speed = max(0.75, min(1.40, 1.0 + (rn / 100.0)))
                b64 = _kokoro_synth(text, voice=kv, speed=speed)
                if b64:
                    return {"success": True, "engine": f"kokoro_fallback:{kv}", "audioBase64": b64}
            except Exception:
                pass

        # 4) Ultimo recurso: gTTS moldado acusticamente via FFmpeg (nunca voz feminina crua)
        from gtts import gTTS
        raw = out_mp3 + ".raw.mp3"
        try:
            gTTS(text=text, lang="pt", tld="com.br").save(raw)
            pr = PROFILES.get(v_edge, PROFILES["pt-BR-AntonioNeural"])
            tp = max(0.72, min(1.35, pr["mul"] * (1.0 + pn / 100.0)))
            at = max(0.5, min(2.0, (1.0 + rn / 100.0) / tp))
            subprocess.run(
                ["ffmpeg", "-y", "-i", raw, "-af", f"asetrate={int(24000*tp)},aresample=24000,atempo={at:.3f},bass=g={pr['bass']}", "-q:a", "4", out_mp3],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=8
            )
            with open(out_mp3, "rb") as f:
                return {"success": True, "engine": f"shaped:{v_edge}", "audioBase64": base64.b64encode(f.read()).decode("ascii")}
        finally:
            if os.path.exists(raw):
                try: os.remove(raw)
                except Exception: pass
    except Exception as e:
        return {"success": False, "error": str(e)}
    finally:
        if os.path.exists(out_mp3):
            try: os.remove(out_mp3)
            except Exception: pass

def main():
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    # So pre-aquece Kokoro no boot se o modo configurado for realmente kokoro
    cfg = load_cfg()
    if cfg.get("mode") == "kokoro" and _kokoro_synth is not None:
        try:
            _kokoro_synth("Pronto.", voice="pm_alex", speed=1.08)
        except Exception:
            pass
    sys.stdout.write(json.dumps({"ready": True, "mode": cfg.get("mode", "edge"), "voice": cfg.get("voice", "pt-BR-AntonioNeural")}) + "\n")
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
