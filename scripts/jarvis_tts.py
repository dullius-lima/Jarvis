import sys, os, json, base64, asyncio, tempfile, subprocess, wave
import numpy as np

SAMPLE_PATH = os.path.join(os.getcwd(), "assets", "voices", "jarvis_reference.wav")
CFG_PATH = os.path.join(os.getcwd(), "assets", "voices", "voice_config.json")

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

def get_cfg():
    c = {"voice": "pt-BR-AntonioNeural", "rate": "+8%", "pitch": "-4Hz", "mode": "edge"}
    if os.path.exists(CFG_PATH):
        try:
            c.update({k: v for k, v in json.load(open(CFG_PATH, encoding="utf-8")).items() if v is not None and v != ""})
        except Exception:
            pass
    return c

def pnum(v, s, lo, hi):
    try:
        return max(lo, min(hi, int(str(v).replace(s, "").replace("+", "").strip())))
    except Exception:
        return 0

def estimate_sample_pitch_hz(wav_path: str) -> float:
    try:
        with wave.open(wav_path, "rb") as wf:
            sr = wf.getframerate()
            raw = wf.readframes(min(wf.getnframes(), sr * 6))
            y = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        if y.size < 3200:
            return 125.0
        step, flen = int(sr * 0.02), int(sr * 0.04)
        lo_lag, hi_lag = max(2, int(sr / 300)), max(3, int(sr / 75))
        pitches = []
        for i in range(0, y.size - flen, step):
            f = y[i:i + flen]
            e = float(np.dot(f, f))
            if e < 1e-4:
                continue
            ac = np.correlate(f, f, mode="full")[flen - 1:]
            seg = ac[lo_lag:hi_lag] / e
            if seg.size > 0:
                idx = int(np.argmax(seg))
                if seg[idx] > 0.42:
                    pitches.append(float(sr) / float(lo_lag + idx))
        return float(np.median(pitches)) if pitches else 125.0
    except Exception:
        return 125.0

async def main():
    if len(sys.argv) < 2:
        return
    text = sys.argv[1].strip()
    mode_arg = sys.argv[2] if len(sys.argv) > 2 else "auto"
    ov_v = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
    ov_r = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None
    ov_p = sys.argv[5] if len(sys.argv) > 5 and sys.argv[5] else None

    c = get_cfg()
    voice = ov_v or c["voice"]
    rn = pnum(ov_r or c["rate"], "%", -30, 40)
    pn = pnum(ov_p or c["pitch"], "Hz", -25, 25)
    mode = c["mode"] if mode_arg == "auto" else mode_arg
    out = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False).name
    eng = ""

    try:
        # 1. Motor Local Offline Kokoro-82M (se selecionado mode=kokoro ou voz pm_/pf_)
        if mode == "kokoro" or voice.startswith(("pm_", "pf_")):
            try:
                sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
                from kokoro_engine import synthesize_fast_ptbr
                kv = voice if voice.startswith(("pm_", "pf_")) else "pm_alex"
                speed = max(0.75, min(1.35, 1.0 + (rn / 100.0)))
                b64_k = synthesize_fast_ptbr(text, voice=kv, speed=speed)
                if b64_k:
                    print(json.dumps({"success": True, "engine": f"kokoro:{kv}", "audioBase64": b64_k, "mimeType": "audio/mpeg"}))
                    return
            except Exception:
                pass

        # 2. Modo Voz Gravada (Clone acustico calibrado pelo timbre real de jarvis_reference.wav)
        if mode == "clone" and os.path.exists(SAMPLE_PATH) and os.path.getsize(SAMPLE_PATH) > 1000:
            hz = estimate_sample_pitch_hz(SAMPLE_PATH)
            voice = "pt-BR-FranciscaNeural" if hz >= 175.0 else ("pt-BR-DonatoNeural" if hz <= 112.0 else "pt-BR-AntonioNeural")
            base_ref = 205.0 if hz >= 175.0 else (105.0 if hz <= 112.0 else 128.0)
            pn = max(-20, min(20, int(round((hz - base_ref) * 0.45)) + pn))

        # 3. Motor Neural Edge-TTS (12 vozes PT-BR)
        if not eng:
            try:
                import edge_tts
                v_edge = voice if voice.startswith("pt-BR-") else "pt-BR-AntonioNeural"
                await edge_tts.Communicate(text=text, voice=v_edge, rate=f"{rn:+d}%", pitch=f"{pn:+d}Hz").save(out)
                if os.path.exists(out) and os.path.getsize(out) > 200:
                    eng = f"{'clone_profile' if mode == 'clone' else 'edge'}:{v_edge}"
            except Exception:
                pass

        # 4. Fallback Acustico FFmpeg + gTTS (muda timbre/velocidade mesmo sem Microsoft)
        if not eng:
            from gtts import gTTS
            raw = out + ".raw.mp3"
            gTTS(text=text, lang="pt", tld="com.br").save(raw)
            pr = PROFILES.get(voice, PROFILES["pt-BR-AntonioNeural"])
            tp = max(0.72, min(1.35, pr["mul"] * (1.0 + pn / 100.0)))
            at = max(0.5, min(2.0, (1.0 + rn / 100.0) / tp))
            subprocess.run(
                ["ffmpeg", "-y", "-i", raw, "-af", f"asetrate={int(24000*tp)},aresample=24000,atempo={at:.3f},bass=g={pr['bass']}", "-q:a", "4", out],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=8
            )
            if os.path.exists(raw):
                os.remove(raw)
            eng = f"shaped:{voice}"

        b64 = base64.b64encode(open(out, "rb").read()).decode("utf-8")
        print(json.dumps({"success": True, "engine": eng, "audioBase64": b64, "mimeType": "audio/mpeg"}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
    finally:
        if os.path.exists(out):
            try: os.remove(out)
            except Exception: pass

if __name__ == "__main__":
    asyncio.run(main())
