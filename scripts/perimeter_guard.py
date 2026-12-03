#!/usr/bin/env python3
import os, sys, json, time, base64, threading, urllib.request, urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
import numpy as np
import cv2
from ultralytics import YOLO

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
CONFIG_PATH = os.path.join(BASE_DIR, "perimeter_config.json")

def read_env_var(keys, default=""):
    for k in keys:
        val = os.environ.get(k, "").strip()
        if val:
            return val
    env_path = os.path.join(ROOT_DIR, ".env")
    if os.path.exists(env_path):
        try:
            with open(env_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    ek, ev = line.split("=", 1)
                    if ek.strip() in keys:
                        clean = ev.strip().strip('"').strip("'")
                        if clean:
                            return clean
        except Exception:
            pass
    return default

HA_URL = read_env_var(["HA_URL", "HOME_ASSISTANT_URL"], "http://127.0.0.1:8123").rstrip("/")
HA_TOKEN = read_env_var(
    ["HOME_ASSISTANT_TOKEN", "HA_TOKEN", "HASS_TOKEN"],
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiI0OTg4YjcwNGMyMjc0ODAyYTQ4YmY0NjZmZDMwMGEyMCIsImlhdCI6MTc5Mzc1NzExNCwiZXhwIjoyMTA5MTE3MTE0fQ.mMgpXsFNit0Y4BSt10DNFM2q0lXazssVAkN8mlUGFtQ"
)
JARVIS_PORT = read_env_var(["PORT"], "3333")
JARVIS_BASE_URL = f"http://127.0.0.1:{JARVIS_PORT}"
JARVIS_VISION_URL = f"{JARVIS_BASE_URL}/api/v1/vision/analyze-and-learn"
JARVIS_SIGNATURES_URL = f"{JARVIS_BASE_URL}/api/v1/vision/known-signatures"

WATCH_INTERVAL_SEC = 1.1
PERSON_COOLDOWN_SEC = 14.0
VEHICLE_COOLDOWN_SEC = 45.0
VEHICLE_CLASSES = {2: "carro", 3: "moto", 5: "onibus", 7: "caminhonete"}

CONFIG_LOCK = threading.Lock()
LAST_PERSON_DISPATCH = {}
LAST_VEHICLE_DISPATCH = {}
TRACKED_VEHICLES = {}
KNOWN_PROFILES_CACHE = {"ts": 0.0, "profiles": []}

DEFAULT_CONFIG = {
    "cam1": {
        "key": "cam1",
        "label": "Câmera 1 (Rua / Calçada)",
        "entity_id": "camera.camera_1_sala_mainstream",
        "fallback_ids": ["camera.camera_1_sala_mainstream", "camera.camera_1_sala_substream"],
        "enabled": True,
        "conf": 0.45,
        "zones": [
            {
                "name": "Limite 1 (Calçada Inferior)",
                "enabled": True,
                "points": [[0.02, 0.45], [0.98, 0.45], [0.98, 0.98], [0.02, 0.98]]
            },
            {
                "name": "Limite 2 (Calçada Superior)",
                "enabled": True,
                "points": [[0.02, 0.28], [0.65, 0.28], [0.65, 0.48], [0.02, 0.48]]
            }
        ]
    },
    "cam2": {
        "key": "cam2",
        "label": "Câmera 2 (Portão)",
        "entity_id": "camera.camera_2_mainstream",
        "fallback_ids": ["camera.camera_2_mainstream", "camera.camera_2_substream"],
        "enabled": True,
        "conf": 0.42,
        "zones": [
            {
                "name": "Limite 1 (Portão / Calçada)",
                "enabled": True,
                "points": [[0.02, 0.44], [0.98, 0.44], [0.98, 0.98], [0.02, 0.98]]
            },
            {
                "name": "Limite 2 (Entrada Interna)",
                "enabled": True,
                "points": [[0.48, 0.18], [0.92, 0.18], [0.92, 0.46], [0.48, 0.46]]
            }
        ]
    },
    "cam3": {
        "key": "cam3",
        "label": "Câmera 3 (Varanda Lateral)",
        "entity_id": "camera.camera_3_mainstream",
        "fallback_ids": ["camera.camera_3_mainstream", "camera.camera_3_substream"],
        "enabled": True,
        "conf": 0.42,
        "zones": [
            {
                "name": "Limite 1 (Garagem Completa)",
                "enabled": True,
                "points": [[0.03, 0.30], [0.97, 0.30], [0.97, 0.98], [0.03, 0.98]]
            },
            {
                "name": "Limite 2 (Corredor Lateral)",
                "enabled": True,
                "points": [[0.45, 0.22], [0.85, 0.22], [0.85, 0.65], [0.45, 0.65]]
            }
        ]
    }
}

def normalize_entry(key: str, raw: dict) -> dict:
    base = json.loads(json.dumps(DEFAULT_CONFIG[key]))
    if not isinstance(raw, dict):
        return base
    for field in ("label", "entity_id", "fallback_ids", "enabled", "conf"):
        if field in raw:
            base[field] = raw[field]
    if isinstance(raw.get("zones"), list) and len(raw["zones"]) >= 1:
        for i in range(min(2, len(raw["zones"]))):
            z = raw["zones"][i]
            if isinstance(z, dict):
                if "name" in z:
                    base["zones"][i]["name"] = z["name"]
                if isinstance(z.get("enabled"), bool):
                    base["zones"][i]["enabled"] = z["enabled"]
                if isinstance(z.get("points"), list) and len(z["points"]) == 4:
                    base["zones"][i]["points"] = z["points"]
    return base

def save_config(cfg):
    with CONFIG_LOCK:
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)

def load_config():
    with CONFIG_LOCK:
        if os.path.exists(CONFIG_PATH):
            try:
                with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                    data = json.load(f)
                return {k: normalize_entry(k, data.get(k, {})) for k in DEFAULT_CONFIG}
            except Exception:
                pass
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    save_config(cfg)
    return cfg

CONFIG = load_config()

try:
    MODEL = YOLO("yolov8s.pt")
    MODEL_NAME = "yolov8s"
except Exception:
    MODEL = YOLO("yolov8n.pt")
    MODEL_NAME = "yolov8n"

def resolve_cam_entry(cam_or_entity: str):
    global CONFIG
    CONFIG = load_config()
    if cam_or_entity in CONFIG:
        return CONFIG[cam_or_entity]
    for entry in CONFIG.values():
        if cam_or_entity == entry.get("entity_id") or cam_or_entity in entry.get("fallback_ids", []):
            return entry
    return CONFIG["cam1"]

def enhance_night_vision_if_needed(img):
    """Aplica CLAHE adaptativo quando a cena está escura ou em modo infravermelho."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    mean_luma = float(np.mean(gray))
    if mean_luma >= 82.0:
        return img, False
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.4, tileGridSize=(8, 8))
    cl = clahe.apply(l)
    enhanced = cv2.cvtColor(cv2.merge((cl, a, b)), cv2.COLOR_LAB2BGR)
    return enhanced, True

def compute_sharpness(img) -> float:
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())

def compute_visual_descriptor(crop_bgr) -> list:
    """Extrai vetor normalizado 96D (HSV espacial 2x2) para reconhecimento rápido 0-tokens."""
    if crop_bgr is None or crop_bgr.size == 0:
        return []
    resized = cv2.resize(crop_bgr, (64, 128), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(resized, cv2.COLOR_BGR2HSV)
    parts = [hsv[0:64, :], hsv[64:128, :]]  # tronco/cabeça vs pernas/veículo
    feats = []
    for part in parts:
        h_hist = cv2.calcHist([part], [0], None, [16], [0, 180]).flatten()
        s_hist = cv2.calcHist([part], [1], None, [16], [0, 256]).flatten()
        v_hist = cv2.calcHist([part], [2], None, [16], [0, 256]).flatten()
        vec = np.concatenate([h_hist, s_hist, v_hist]).astype(np.float32)
        norm = float(np.linalg.norm(vec))
        if norm > 1e-6:
            vec /= norm
        feats.extend(vec.tolist())
    return [round(float(x), 5) for x in feats]

def get_known_profiles() -> list:
    now = time.time()
    if now - KNOWN_PROFILES_CACHE["ts"] < 25.0:
        return KNOWN_PROFILES_CACHE["profiles"]
    try:
        req = urllib.request.Request(JARVIS_SIGNATURES_URL, method="GET")
        with urllib.request.urlopen(req, timeout=3) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if isinstance(data.get("profiles"), list):
            KNOWN_PROFILES_CACHE["profiles"] = data["profiles"]
            KNOWN_PROFILES_CACHE["ts"] = now
    except Exception:
        pass
    return KNOWN_PROFILES_CACHE["profiles"]

def match_known_profile(descriptor: list):
    if not descriptor or len(descriptor) < 32:
        return None
    profiles = get_known_profiles()
    if not profiles:
        return None
    q = np.array(descriptor, dtype=np.float32)
    qn = float(np.linalg.norm(q))
    if qn < 1e-6:
        return None
    q /= qn

    best_match = None
    best_score = 0.0
    for prof in profiles:
        stored = prof.get("descriptor")
        if not isinstance(stored, list) or len(stored) != len(descriptor):
            continue
        v = np.array(stored, dtype=np.float32)
        vn = float(np.linalg.norm(v))
        if vn < 1e-6:
            continue
        score = float(np.dot(q, v / vn))
        if score > best_score:
            best_score = score
            best_match = prof

    if best_match and best_score >= 0.89:
        return {
            "id": best_match.get("id"),
            "name": best_match.get("name"),
            "category": best_match.get("category", "familiar"),
            "score": round(best_score, 3)
        }
    return None

def fetch_frame(cam_entry: dict):
    ids = cam_entry.get("fallback_ids") or [cam_entry.get("entity_id")]
    for eid in ids:
        try:
            req = urllib.request.Request(
                f"{HA_URL}/api/camera_proxy/{eid}",
                headers={"Authorization": f"Bearer {HA_TOKEN}"}
            )
            with urllib.request.urlopen(req, timeout=5) as r:
                raw = r.read()
            if len(raw) > 2000:
                arr = np.frombuffer(raw, dtype=np.uint8)
                img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                if img is not None:
                    return img
        except Exception:
            continue
    return None

def ponto_no_limite(px_norm: float, py_norm: float, poly_norm) -> bool:
    pts = np.array([[int(x * 1000), int(y * 1000)] for x, y in poly_norm], dtype=np.int32)
    return cv2.pointPolygonTest(pts, (int(px_norm * 1000), int(py_norm * 1000)), False) >= 0

def alvo_no_limite(x1: float, y1: float, x2: float, y2: float, w: int, h: int, poly_norm) -> bool:
    cx = ((x1 + x2) / 2.0) / w
    cy = ((y1 + y2) / 2.0) / h
    foot_y = y2 / h
    upper_y = (y1 + (y2 - y1) * 0.35) / h
    for px, py in ((cx, foot_y), (cx, cy), (cx, upper_y)):
        if ponto_no_limite(px, py, poly_norm):
            return True
    return False

def encode_image_b64(img, max_width: int = 1280, quality: int = 90) -> str:
    h, w = img.shape[:2]
    out = img
    if w > max_width:
        nh = int((max_width / float(w)) * h)
        out = cv2.resize(img, (max_width, nh), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", out, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")

def extract_crop_roi(img, boxes_xyxy: list):
    if not boxes_xyxy:
        return None
    h, w = img.shape[:2]
    x1 = min(b[0] for b in boxes_xyxy)
    y1 = min(b[1] for b in boxes_xyxy)
    x2 = max(b[2] for b in boxes_xyxy)
    y2 = max(b[3] for b in boxes_xyxy)
    bw = max(40.0, x2 - x1)
    bh = max(40.0, y2 - y1)
    pad_x = bw * 0.35
    pad_y = bh * 0.35
    cx1 = max(0, int(x1 - pad_x))
    cy1 = max(0, int(y1 - pad_y))
    cx2 = min(w, int(x2 + pad_x))
    cy2 = min(h, int(y2 + pad_y))
    if (cx2 - cx1) < 30 or (cy2 - cy1) < 30:
        return None
    return img[cy1:cy2, cx1:cx2]

def evaluate_vehicle_dynamics(cam_key: str, img, veiculos_detectados: list):
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    prev_list = TRACKED_VEHICLES.get(cam_key, [])
    current_state = []
    active_vehicles = []

    for v in veiculos_detectados:
        x1, y1, x2, y2 = v["xyxy"]
        ix1, iy1 = max(0, int(x1)), max(0, int(y1))
        ix2, iy2 = min(w, int(x2)), min(h, int(y2))
        if (ix2 - ix1) < 12 or (iy2 - iy1) < 12:
            continue
        roi = gray[iy1:iy2, ix1:ix2]
        patch = cv2.resize(roi, (48, 32), interpolation=cv2.INTER_AREA).astype(np.float32)

        cx = ((x1 + x2) / 2.0) / w
        cy = ((y1 + y2) / 2.0) / h
        bw = (x2 - x1) / w
        bh = (y2 - y1) / h

        matched_prev = None
        for pv in prev_list:
            if pv["cls"] == v["cls"] and abs(cx - pv["cx"]) < 0.065 and abs(cy - pv["cy"]) < 0.065 and abs(bw - pv["w"]) < 0.09:
                matched_prev = pv
                break

        is_new_or_active = False
        if matched_prev is None:
            is_new_or_active = True
            v["motion_reason"] = "novo_veiculo_no_perimetro"
        else:
            diff = float(np.mean(np.abs(patch - matched_prev["patch"])))
            if diff > 11.5:
                is_new_or_active = True
                v["motion_reason"] = f"movimento_ou_porta_aberta(diff={round(diff,1)})"

        current_state.append({"cls": v["cls"], "cx": cx, "cy": cy, "w": bw, "h": bh, "patch": patch})
        if is_new_or_active:
            active_vehicles.append(v)

    TRACKED_VEHICLES[cam_key] = current_state
    return active_vehicles

def run_inference_on_frame(entry: dict, raw_img):
    img, is_night = enhance_night_vision_if_needed(raw_img)
    h, w = img.shape[:2]
    base_conf = float(entry.get("conf", 0.42))
    min_conf = max(0.28, base_conf - 0.07) if is_night else base_conf
    active_zones = [z for z in entry.get("zones", []) if z.get("enabled", True) and len(z.get("points", [])) == 4]

    results = MODEL.predict(img, classes=[0, 2, 3, 5, 7], conf=min_conf, verbose=False)
    pessoas = []
    veiculos = []

    for r in results:
        for box in r.boxes:
            cls_id = int(box.cls[0])
            conf = float(box.conf[0])
            x1, y1, x2, y2 = box.xyxy[0].tolist()

            matched_zone = None
            for z_idx, zone in enumerate(active_zones):
                if alvo_no_limite(x1, y1, x2, y2, w, h, zone["points"]):
                    matched_zone = zone.get("name", f"Limite {z_idx + 1}")
                    break
            if not matched_zone:
                continue

            area = max(1.0, (x2 - x1) * (y2 - y1))
            if cls_id == 0:
                pessoas.append({
                    "zona": matched_zone,
                    "conf": round(conf, 2),
                    "x": round(((x1 + x2) / 2.0) / w, 2),
                    "y": round(y2 / h, 2),
                    "area": area,
                    "xyxy": [x1, y1, x2, y2]
                })
            elif cls_id in VEHICLE_CLASSES:
                veiculos.append({
                    "cls": cls_id,
                    "tipo": VEHICLE_CLASSES[cls_id],
                    "zona": matched_zone,
                    "conf": round(conf, 2),
                    "area": area,
                    "xyxy": [x1, y1, x2, y2]
                })

    return img, is_night, pessoas, veiculos

def dispatch_to_jarvis(entry: dict, img, pessoas: list, active_vehicles: list, is_night: bool):
    cam_key = entry.get("key", "cam1")
    now = time.time()

    has_person = len(pessoas) > 0
    has_active_vehicle = len(active_vehicles) > 0

    if not has_person and not has_active_vehicle:
        return False

    if has_person:
        if now - LAST_PERSON_DISPATCH.get(cam_key, 0.0) < PERSON_COOLDOWN_SEC:
            return False
        LAST_PERSON_DISPATCH[cam_key] = now
    else:
        if now - LAST_VEHICLE_DISPATCH.get(cam_key, 0.0) < VEHICLE_COOLDOWN_SEC:
            return False
        LAST_VEHICLE_DISPATCH[cam_key] = now

    # Rajada anti-blur: captura +1 frame rápido (0.35s) e escolhe o mais nítido com maior alvo
    best_img = img
    best_pessoas = pessoas
    best_vehicles = active_vehicles
    best_score = compute_sharpness(img) + sum(p["area"] * 0.05 for p in pessoas)

    time.sleep(0.35)
    burst_raw = fetch_frame(entry)
    if burst_raw is not None:
        b_img, _, b_pessoas, b_veiculos_raw = run_inference_on_frame(entry, burst_raw)
        if b_pessoas or b_veiculos_raw:
            b_score = compute_sharpness(b_img) + sum(p["area"] * 0.05 for p in b_pessoas)
            if b_score > best_score and (len(b_pessoas) >= len(best_pessoas)):
                best_img = b_img
                best_pessoas = b_pessoas
                if b_veiculos_raw:
                    best_vehicles = b_veiculos_raw

    target_boxes = [p["xyxy"] for p in best_pessoas] + [v["xyxy"] for v in best_vehicles]
    crop_roi = extract_crop_roi(best_img, target_boxes)
    descriptor = compute_visual_descriptor(crop_roi) if best_pessoas else []
    known_match = match_known_profile(descriptor) if best_pessoas else None

    full_b64 = encode_image_b64(best_img, max_width=1280, quality=90)
    crop_b64 = encode_image_b64(crop_roi, max_width=900, quality=92) if crop_roi is not None else ""

    primary_veh = best_vehicles[0] if best_vehicles else None
    payload = {
        "camera_id": cam_key,
        "camera_label": entry.get("label", cam_key),
        "person_detected": len(best_pessoas) > 0,
        "person_count": len(best_pessoas),
        "vehicle_type": primary_veh["tipo"] if primary_veh else None,
        "confidence": round(max([p["conf"] for p in best_pessoas] + [v["conf"] for v in best_vehicles]), 2),
        "night_mode_enhanced": is_night,
        "visual_descriptor": descriptor,
        "matched_profile_id": known_match["id"] if known_match else None,
        "matched_profile_name": known_match["name"] if known_match else None,
        "matched_profile_category": known_match["category"] if known_match else None,
        "image_base64": full_b64,
        "crop_base64": crop_b64,
        "notify_whatsapp": True
    }

    def _post():
        try:
            data = json.dumps(payload).encode("utf-8")
            req = urllib.request.Request(
                JARVIS_VISION_URL,
                data=data,
                headers={"Content-Type": "application/json"},
                method="POST"
            )
            with urllib.request.urlopen(req, timeout=22) as resp:
                resp.read()
        except Exception as e:
            print(f"⚠️ [PerimeterGuard] Falha ao enviar evento ({cam_key}): {e}", flush=True)

    threading.Thread(target=_post, daemon=True).start()
    return True

def analisar_camera(cam_or_entity: str, frames: int = 1, auto_dispatch: bool = False) -> dict:
    entry = resolve_cam_entry(cam_or_entity)
    if not entry.get("enabled", True):
        return {
            "camera": entry.get("entity_id"),
            "camKey": entry.get("key"),
            "enabled": False,
            "alarme": False,
            "confirmacoes": 0,
            "pessoas_no_limite": [],
            "veiculos_no_limite": []
        }

    active_zones = [z for z in entry.get("zones", []) if z.get("enabled", True) and len(z.get("points", [])) == 4]
    if not active_zones:
        return {
            "camera": entry.get("entity_id"),
            "camKey": entry.get("key"),
            "enabled": True,
            "alarme": False,
            "confirmacoes": 0,
            "pessoas_no_limite": [],
            "veiculos_no_limite": []
        }

    confirmacoes = 0
    pessoas_final = []
    veiculos_final = []
    vision_dispatched = False

    for tentativa in range(frames):
        raw_img = fetch_frame(entry)
        if raw_img is None:
            continue
        img, is_night, pessoas_frame, veiculos_frame = run_inference_on_frame(entry, raw_img)
        active_vehicles = evaluate_vehicle_dynamics(entry.get("key", "cam1"), img, veiculos_frame)

        if pessoas_frame or active_vehicles:
            confirmacoes += 1
            pessoas_final = pessoas_frame
            veiculos_final = active_vehicles
            if auto_dispatch:
                if dispatch_to_jarvis(entry, img, pessoas_frame, active_vehicles, is_night):
                    vision_dispatched = True

        if tentativa < frames - 1:
            time.sleep(0.75)

    exigido = 2 if frames >= 2 else 1
    return {
        "camera": entry.get("entity_id"),
        "camKey": entry.get("key"),
        "enabled": True,
        "alarme": confirmacoes >= exigido,
        "confirmacoes": confirmacoes,
        "pessoas_no_limite": [{k: v for k, v in p.items() if k not in ("xyxy", "area")} for p in pessoas_final],
        "veiculos_no_limite": [{k: v for k, v in v.items() if k not in ("xyxy", "area")} for v in veiculos_final],
        "vision_dispatched": vision_dispatched
    }

def auto_watch_loop():
    print(f"👁️ [PerimeterGuard] Vigília Ultra ({MODEL_NAME} + Anti-Blur + CLAHE + 0-Token Match) a cada {WATCH_INTERVAL_SEC}s...", flush=True)
    while True:
        try:
            for cam_key in ("cam2", "cam3", "cam1"):
                analisar_camera(cam_key, frames=1, auto_dispatch=True)
        except Exception as e:
            print(f"⚠️ [PerimeterGuard] Erro no loop: {e}", flush=True)
        time.sleep(WATCH_INTERVAL_SEC)

class GuardHandler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        global CONFIG
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        if parsed.path == "/config":
            CONFIG = load_config()
            self._send_json(200, {"success": True, "data": CONFIG})
            return
        if parsed.path == "/check":
            cam_id = params.get("cam", ["cam1"])[0]
            frames = int(params.get("frames", ["1"])[0])
            try:
                self._send_json(200, analisar_camera(cam_id, frames=frames, auto_dispatch=False))
            except Exception as e:
                self._send_json(500, {"alarme": False, "erro": str(e)})
            return
        self._send_json(404, {"erro": "Rota não encontrada"})

    def do_POST(self):
        global CONFIG
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/config":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                incoming = json.loads(raw)
                CONFIG = load_config()
                for k, val in incoming.items():
                    if k in CONFIG and isinstance(val, dict):
                        CONFIG[k] = normalize_entry(k, val)
                save_config(CONFIG)
                self._send_json(200, {"success": True, "data": CONFIG})
            except Exception as e:
                self._send_json(400, {"success": False, "erro": str(e)})
            return
        self._send_json(404, {"erro": "Rota não encontrada"})

    def log_message(self, format, *args):
        return

if __name__ == "__main__":
    if "--serve" in sys.argv:
        t = threading.Thread(target=auto_watch_loop, daemon=True)
        t.start()
        server = HTTPServer(("127.0.0.1", 8765), GuardHandler)
        print(f"🛡️ PerimeterGuard Ultra ({MODEL_NAME}) ativo em http://127.0.0.1:8765", flush=True)
        server.serve_forever()
    else:
        cam = sys.argv[1] if len(sys.argv) > 1 else "cam2"
        print(json.dumps(analisar_camera(cam, frames=1, auto_dispatch=False), ensure_ascii=False))
