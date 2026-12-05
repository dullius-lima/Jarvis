import sys
import os
import json
import warnings

warnings.filterwarnings("ignore")

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "Caminho do áudio não informado."}))
        return

    file_path = sys.argv[1]
    model_size = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("WHISPER_MODEL_SIZE", "base")

    if not os.path.exists(file_path):
        print(json.dumps({"success": False, "error": "Arquivo de áudio não encontrado."}))
        return

    try:
        from faster_whisper import WhisperModel
        model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=2)
        segments, info = model.transcribe(
            file_path,
            language="pt",
            beam_size=2,
            vad_filter=True,
            condition_on_previous_text=True
        )
        lines = []
        for seg in segments:
            txt = seg.text.strip()
            if txt:
                mm = int(seg.start // 60)
                ss = int(seg.start % 60)
                lines.append(f"[{mm:02d}:{ss:02d}] {txt}")

        full_text = "\n".join(lines).strip()
        print(json.dumps({
            "success": True,
            "model": model_size,
            "durationSec": round(float(getattr(info, "duration", 0.0) or 0.0), 1),
            "transcript": full_text
        }, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}, ensure_ascii=False))

if __name__ == "__main__":
    main()
