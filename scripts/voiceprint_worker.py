#!/usr/bin/env python3
import sys, os, json, wave, subprocess, tempfile, warnings
import numpy as np

warnings.filterwarnings("ignore")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

MODEL_PATH = os.path.join(os.getcwd(), "models", "speaker", "wespeaker_resnet34.onnx")

def convert_to_wav_16k(input_path: str, wav_path: str) -> bool:
    cmd = [
        "ffmpeg", "-y", "-nostdin", "-loglevel", "error", "-threads", "1",
        "-i", input_path,
        "-af", "highpass=f=80,lowpass=f=7600",
        "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le",
        wav_path
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=6)
    return res.returncode == 0 and os.path.exists(wav_path) and os.path.getsize(wav_path) > 400

def read_pcm16(wav_path: str):
    with wave.open(wav_path, "rb") as wf:
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if len(raw) < 800:
        return np.array([], dtype=np.float32), sr
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0, sr

def extract_clean_speech(samples: np.ndarray, sr: int = 16000):
    # VAD sem sobreposição (blocos fixos de 20 ms = 320 amostras) com dilatação de +-100 ms
    # Preserva 100% da fase e dos harmônicos da fala (zero esticamento 2.5x / zero zumbido 40 Hz)
    chunk = 320
    n_chunks = len(samples) // chunk
    if n_chunks < 12:
        return samples, max(1, len(samples) // 160), float(np.sqrt(np.mean(samples ** 2)))

    blocks = samples[:n_chunks * chunk].reshape(n_chunks, chunk)
    rms = np.sqrt(np.mean(blocks ** 2, axis=1))
    noise_est = float(np.percentile(rms, 20))
    max_rms = float(np.max(rms))
    vad_thresh = max(0.010, noise_est * 1.75, max_rms * 0.22)

    active = rms >= vad_thresh
    # Dilata +-5 blocos (+-100 ms) para manter palavras e consoantes contínuas sem cortes secos
    if np.any(active):
        dilated = active.copy()
        for shift in range(1, 6):
            dilated[:-shift] |= active[shift:]
            dilated[shift:] |= active[:-shift]
        active = dilated

    if int(np.sum(active)) < 15:
        active_samples = samples
        avg_energy = float(np.mean(rms))
    else:
        active_samples = blocks[active].reshape(-1)
        avg_energy = float(np.mean(rms[active]))

    active_frames_10ms = int(len(active_samples) // 160)
    return active_samples.astype(np.float32), active_frames_10ms, avg_energy

def compute_kaldi_fbank(active_samples: np.ndarray, sr: int = 16000) -> np.ndarray:
    try:
        import kaldi_native_fbank as knf
        opts = knf.FbankOptions()
        opts.frame_opts.dither = 0.0
        opts.frame_opts.snip_edges = False
        opts.frame_opts.samp_freq = float(sr)
        opts.mel_opts.num_bins = 80
        fbank = knf.OnlineFbank(opts)
        fbank.accept_waveform(float(sr), (active_samples * 32768.0).tolist())
        fbank.input_finished()
        n = fbank.num_frames_ready
        if n > 0:
            mel = np.array([fbank.get_frame(i) for i in range(n)], dtype=np.float32)
            return mel - np.mean(mel, axis=0, keepdims=True)
    except Exception:
        pass
    frame_len, hop_len, fft_size, num_filters = 400, 160, 512, 80
    n_frames = max(1, 1 + (len(active_samples) - frame_len) // hop_len)
    idx = np.arange(frame_len)[None, :] + np.arange(n_frames)[:, None] * hop_len
    idx = np.minimum(idx, len(active_samples) - 1)
    frames = active_samples[idx]
    emph = np.concatenate([frames[:, :1], frames[:, 1:] - 0.97 * frames[:, :-1]], axis=1)
    spec = (np.abs(np.fft.rfft(emph * np.hamming(frame_len)[None, :], n=fft_size, axis=1)) ** 2).astype(np.float32)
    low_mel = 2595.0 * np.log10(1.0 + 20.0 / 700.0)
    high_mel = 2595.0 * np.log10(1.0 + 7600.0 / 700.0)
    mel_pts = np.linspace(low_mel, high_mel, num_filters + 2)
    hz_pts = 700.0 * (10.0 ** (mel_pts / 2595.0) - 1.0)
    bins = np.floor((fft_size + 1) * hz_pts / sr).astype(int)
    fbank = np.zeros((num_filters, fft_size // 2 + 1), dtype=np.float32)
    for m in range(1, num_filters + 1):
        f0, f1, f2 = bins[m - 1], bins[m], bins[m + 1]
        if f1 > f0:
            fbank[m - 1, f0:f1] = (np.arange(f0, f1) - f0) / float(f1 - f0)
        if f2 > f1:
            fbank[m - 1, f1:f2] = (f2 - np.arange(f1, f2)) / float(f2 - f1)
    mel = np.log(np.maximum(np.dot(spec, fbank.T), 1e-10)).astype(np.float32)
    return mel - np.mean(mel, axis=0, keepdims=True)

def estimate_pitch_hz(samples: np.ndarray, sr: int = 16000) -> float:
    frame_len, hop_len = 480, 160
    min_lag, max_lag = int(sr / 350.0), int(sr / 70.0)
    pitches = []
    for start in range(0, len(samples) - frame_len, hop_len):
        f = samples[start:start + frame_len]
        f = f - float(np.mean(f))
        e0 = float(np.dot(f, f))
        if e0 < 1e-4:
            continue
        ac = np.correlate(f, f, mode="full")[frame_len - 1:]
        seg = ac[min_lag:max_lag + 1] / e0
        best_idx = int(np.argmax(seg))
        if seg[best_idx] >= 0.50:
            hz = float(sr) / float(min_lag + best_idx)
            if 70.0 <= hz <= 350.0:
                pitches.append(hz)
    return float(np.median(pitches)) if len(pitches) >= 3 else 0.0

def extract_with_session(sess, in_name, audio_path: str):
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav_path = tmp.name
    try:
        if not convert_to_wav_16k(audio_path, wav_path):
            return {"ok": False, "error": "ffmpeg_failed"}
        samples, sr = read_pcm16(wav_path)
        if samples.size < 4000:
            return {"ok": False, "error": "too_short"}
        peak = float(np.max(np.abs(samples)))
        if peak < 0.005:
            return {"ok": False, "error": "silence"}
        if peak < 0.70:
            samples = np.clip(samples * min(3.2, 0.70 / peak), -0.95, 0.95)

        active_samples, active_frames, avg_energy = extract_clean_speech(samples, sr=sr)
        if active_frames < 18:
            return {"ok": False, "error": "too_few_frames"}

        mel_cmvn = compute_kaldi_fbank(active_samples, sr=sr)
        pitch_hz = estimate_pitch_hz(active_samples, sr=sr)

        out = sess.run(None, {in_name: mel_cmvn[None, :, :]})[0]
        emb = out.reshape(-1).astype(np.float32)
        norm = float(np.linalg.norm(emb)) or 1.0
        emb = (emb / norm).tolist()
        return {
            "ok": True,
            "engine": "wespeaker-clean-ram-256d",
            "pitchHz": round(pitch_hz, 2),
            "energy": round(avg_energy, 5),
            "activeFrames": int(active_frames),
            "embedding": [round(float(x), 6) for x in emb]
        }
    finally:
        if os.path.exists(wav_path):
            try: os.remove(wav_path)
            except Exception: pass

def main():
    if not (os.path.exists(MODEL_PATH) and os.path.getsize(MODEL_PATH) > 1000000):
        sys.stdout.write(json.dumps({"ready": False, "error": "model_missing"}) + "\n")
        sys.stdout.flush()
        return
    try:
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = 2
        so.inter_op_num_threads = 1
        sess = ort.InferenceSession(MODEL_PATH, sess_options=so, providers=["CPUExecutionProvider"])
        in_name = sess.get_inputs()[0].name
        sess.run(None, {in_name: np.zeros((1, 40, 80), dtype=np.float32)})
        sys.stdout.write(json.dumps({"ready": True, "engine": "wespeaker-clean-ram-256d"}) + "\n")
        sys.stdout.flush()
    except Exception as e:
        sys.stdout.write(json.dumps({"ready": False, "error": str(e)}) + "\n")
        sys.stdout.flush()
        return

    for line in sys.stdin:
        p = line.strip()
        if not p:
            continue
        try:
            res = extract_with_session(sess, in_name, p)
        except Exception as e:
            res = {"ok": False, "error": str(e)}
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()

if __name__ == "__main__":
    main()
