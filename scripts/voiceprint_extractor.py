#!/usr/bin/env python3
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voiceprint_worker as vw

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "missing_path"}))
        sys.exit(1)
    if not (os.path.exists(vw.MODEL_PATH) and os.path.getsize(vw.MODEL_PATH) > 1000000):
        print(json.dumps({"ok": False, "error": "model_missing"}))
        sys.exit(0)
    import onnxruntime as ort
    sess = ort.InferenceSession(vw.MODEL_PATH, providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name
    print(json.dumps(vw.extract_with_session(sess, in_name, sys.argv[1])))
