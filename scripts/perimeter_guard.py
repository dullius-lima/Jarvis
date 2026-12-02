#!/usr/bin/env python3
import os, sys, json, time, base64, threading, urllib.request, urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
import numpy as np
import cv2
from ultralytics import YOLO

HA_URL = "http://127.0.0.1:8123"
HA_TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiI0OTg4YjcwNGMyMjc0ODAyYTQ4YmY0NjZmZDMwMGEyMCIsImlhdCI6MTc5Mzc1NzExNCwiZXhwIjoyMTA5MTE3MTE0fQ.mMgpXsFNit0Y4BSt10DNFM2q0lXazssVAkN8mlUGFtQ"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "perimeter_config.json")
ENV_PATH = os.path.abspath(os.path.join(BASE_DIR, "..", ".env"))

VEHICLE_CLASS_MAP = {
    2: "carro",
    3: "moto",
    5: "van",
    7: "caminhonete"
}

LAST_VISION_DISPATCH = {}
LAST_BOX_PATCH = {}
DISPATCH_COOLDOWN_SEC = 45.0

def resolve_jarvis_api_url() -> str:
    env_url = os.environ.get("JARVIS_API_URL") or os.environ.get("SERVER_BASE_URL")
    if env_url and env_url.strip():
        return env_url.strip().rstrip("/")
    port = os.environ.get("PORT", "").strip()
    if not port and os.path.exists(ENV_PATH):
        try:
            with open(ENV_PATH, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line.startswith("PORT="):
                        port = line.split("=", 1)[1].strip().strip('"').strip("'")
                        break
        except Exception:
            pass
    return f"http://127.0.0.1:{port or '3333'}"

DEFAULT_CONFIG = {
    "cam1": {
        "key": "cam1",
        "label": "Câmera 1 (Rua / Calçada)",
        "entity_id": "camera.camera_1_sala_substream",
        "fallback_ids": ["camera.camera_1_sala_substream", "camera.camera_1_sala_mainstream"],
        "enabled": True,
        "auto_watch": False,
        "conf": 0.50,
        "zones": [
            {
                "name": "Limite 1 (Calçada Inferior)",
                "enabled": True,
                "points": [[0.22, 0.52], [0.48, 0.52], [0.72, 0.98], [0.22, 0.98]]
            },
            {
                "name": "Limite 2 (Calçada Superior)",
                "enabled": True,
                "points": [[0.02, 0.28], [0.35, 0.28], [0.55, 0.49], [0.02, 0.49]]
            }
        ]
    },
    "cam2": {
        "key": "cam2",
        "label": "Câmera 2 (Portão)",
        "entity_id": "camera.camera_2_mainstream",
        "fallback_ids": ["camera.camera_2_mainstream", "camera.camera_2_substream"],
        "enabled": True,
        "auto_watch": True,
        "conf": 0.50,
        "zones": [
            {
                "name": "Limite 1 (Portão / Pátio)",
                "enabled": True,
                "points": [[0.02, 0.26], [0.98, 0.26], [0.98, 0.98], [0.02, 0.98]]
            },
            {
                "name": "Limite 2 (Área Superior)",
                "enabled": False,
                "points": [[0.02, 0.02], [0.98, 0.02], [0.98, 0.25], [0.02, 0.25]]
            }
        ]
    },
    "cam3": {
        "key": "cam3",
        "label": "Câmera 3 (Varanda Lateral)",
        "entity_id": "camera.camera_3_mainstream",
        "fallback_ids": ["camera.camera_3_mainstream", "camera.camera_3_substream"],
        "enabled": True,
        "auto_watch": True,
        "conf": 0.50,
        "zones": [
            {
                "name": "Limite 1 (Garagem)",
                "enabled": True,
                "points": [[0.04, 0.50], [0.96, 0.50], [0.96, 0.98], [0.04, 0.98]]
            },
            {
                "name": "Limite 2 (Corredor Lateral)",
                "enabled": True,
                "points": [[0.42, 0.06], [0.78, 0.06], [0.78, 0.49], [0.42, 0.49]]
            }
        ]
    }
}

def normalize_entry(key: str, raw: dict) -> dict:
    base = json.loads(json.dumps(DEFAULT_CONFIG[key]))
    if not isinstance(raw, dict):
        return base
    for field in ("label", "entity_id", "fallback_ids", "enabled", "auto_watch", "conf"):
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
    elif isinstance(raw.get("points"), list) and len(raw["points"]) == 4:
        base["zones"][0]["points"] = raw["points"]
    return base

def load_config():
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
            keys = list(DEFAULT_CONFIG.keys()) + [k for k in data.keys() if k not in DEFAULT_CONFIG]
            out = {}
            for k in keys:
                if k in DEFAULT_CONFIG:
                    out[k] = normalize_entry(k, data.get(k, {}))
                elif isinstance(data.get(k), dict):
                    raw = data[k]
                    out[k] = {
                        "key": k,
                        "label": raw.get("label", k.upper()),
                        "entity_id": raw.get("entity_id", ""),
                        "fallback_ids": raw.get("fallback_ids", [raw.get("entity_id", "")]),
                        "enabled": bool(raw.get("enabled", True)),
                        "auto_watch": bool(raw.get("auto_watch", True)),
                        "conf": float(raw.get("conf", 0.50)),
                        "zones": raw.get("zones", [])
                    }
            return out
        except Exception:
            pass
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    save_config(cfg)
    return cfg

def save_config(cfg):
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)

CONFIG = load_config()
MODEL = YOLO("yolov8n.pt")

def resolve_cam_entry(cam_or_entity: str):
    global CONFIG
    CONFIG = load_config()
    if cam_or_entity in CONFIG:
        return CONFIG[cam_or_entity]
    for entry in CONFIG.values():
        if cam_or_entity == entry.get("entity_id") or cam_or_entity in entry.get("fallback_ids", []):
            return entry
    return CONFIG["cam1"]

def fetch_frame(cam_entry: dict):
    ids = cam_entry.get("fallback_ids") or [cam_entry.get("entity_id")]
    for eid in ids:
        try:
            req = urllib.request.Request(
                f"{HA_URL}/api/camera_proxy/{eid}",
                headers={"Authorization": f"Bearer {HA_TOKEN}"}
            )
            with urllib.request.urlopen(req, timeout=10) as r:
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

def encode_frame_b64(img, max_width: int = 1280) -> str:
    h, w = img.shape[:2]
    frame = img
    if w > max_width:
        scale = max_width / float(w)
        frame = cv2.resize(img, (max_width, int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    if not ok:
        return ""
    return base64.b64encode(buf.tobytes()).decode("ascii")

def _post_vision_payload(payload: dict):
    try:
        api_url = f"{resolve_jarvis_api_url()}/api/v1/vision/analyze-and-learn"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            api_url,
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=25) as r:
            r.read()
    except Exception:
        pass

def is_stationary_vehicle_scene(cam_key: str, img, pessoas: list, veiculos: list) -> bool:
    # Se há pessoa no limite, nunca ignora
    if pessoas:
        return False
    if not veiculos:
        return True
    try:
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (96, 54), interpolation=cv2.INTER_AREA).astype(np.float32)
        prev = LAST_BOX_PATCH.get(cam_key)
        LAST_BOX_PATCH[cam_key] = small
        if prev is not None:
            diff = float(np.mean(np.abs(small - prev)))
            if diff < 6.5:
                return True
    except Exception:
        pass
    return False

def dispatch_to_jarvis_vision(entry: dict, img, pessoas: list, veiculos: list):
    cam_key = entry.get("key", "cam1")
    if is_stationary_vehicle_scene(cam_key, img, pessoas, veiculos):
        return False
    now = time.time()
    if now - LAST_VISION_DISPATCH.get(cam_key, 0.0) < DISPATCH_COOLDOWN_SEC:
        return False
    LAST_VISION_DISPATCH[cam_key] = now

    img_b64 = encode_frame_b64(img)
    if not img_b64:
        return False

    best_conf = max([p["conf"] for p in pessoas] + [v["conf"] for v in veiculos] + [0.6])
    primary_vehicle = veiculos[0]["tipo"] if veiculos else None

    payload = {
        "camera_id": cam_key,
        "event_type": "arrival",
        "vehicle_type": primary_vehicle,
        "confidence": best_conf,
        "image_base64": img_b64,
        "notify_whatsapp": True,
        "metadata": {
            "camera_label": entry.get("label"),
            "entity_id": entry.get("entity_id"),
            "pessoas_detectadas": pessoas,
            "veiculos_detectados": veiculos
        }
    }
    threading.Thread(target=_post_vision_payload, args=(payload,), daemon=True).start()
    return True

def analisar_camera(cam_or_entity: str, frames: int = 2, dispatch_vision: bool = True) -> dict:
    entry = resolve_cam_entry(cam_or_entity)
    if not entry.get("enabled", True):
        return {
            "camera": entry.get("entity_id"),
            "camKey": entry.get("key"),
            "enabled": False,
            "alarme": False,
            "confirmacoes": 0,
            "pessoas_no_limite": [],
            "veiculos_no_limite": [],
            "vision_dispatched": False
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
            "veiculos_no_limite": [],
            "vision_dispatched": False
        }

    min_conf = float(entry.get("conf", 0.50))
    confirmacoes = 0
    detalhes_pessoas = []
    detalhes_veiculos = []
    ultimo_frame_valido = None

    for tentativa in range(frames):
        img = fetch_frame(entry)
        if img is None:
            continue
        h, w = img.shape[:2]
        # classes: 0=person, 2=car, 3=motorcycle, 5=bus, 7=truck (ignora cães/gatos)
        results = MODEL.predict(img, classes=[0, 2, 3, 5, 7], conf=min_conf, verbose=False)
        entidade_dentro = False

        for r in results:
            for box in r.boxes:
                cls_id = int(box.cls[0])
                x1, y1, x2, y2 = box.xyxy[0].tolist()
                conf = float(box.conf[0])
                foot_x = ((x1 + x2) / 2.0) / w
                foot_y = y2 / h

                for z_idx, zone in enumerate(active_zones):
                    if ponto_no_limite(foot_x, foot_y, zone["points"]):
                        entidade_dentro = True
                        ultimo_frame_valido = img
                        info = {
                            "zona": zone.get("name", f"Limite {z_idx + 1}"),
                            "conf": round(conf, 2),
                            "x": round(foot_x, 2),
                            "y": round(foot_y, 2)
                        }
                        if cls_id == 0:
                            detalhes_pessoas.append(info)
                        elif cls_id in VEHICLE_CLASS_MAP:
                            info["tipo"] = VEHICLE_CLASS_MAP[cls_id]
                            detalhes_veiculos.append(info)
                        break

        if entidade_dentro:
            confirmacoes += 1
        if tentativa < frames - 1:
            time.sleep(1.0)

    exigido = 2 if frames >= 2 else 1
    alarme_confirmado = confirmacoes >= exigido
    dispatched = False

    if alarme_confirmado and dispatch_vision and ultimo_frame_valido is not None:
        dispatched = dispatch_to_jarvis_vision(entry, ultimo_frame_valido, detalhes_pessoas, detalhes_veiculos)

    return {
        "camera": entry.get("entity_id"),
        "camKey": entry.get("key"),
        "enabled": True,
        "alarme": alarme_confirmado,
        "confirmacoes": confirmacoes,
        "pessoas_no_limite": detalhes_pessoas,
        "veiculos_no_limite": detalhes_veiculos,
        "vision_dispatched": dispatched
    }

def auto_watch_worker():
    time.sleep(4.0)
    while True:
        try:
            cfg = load_config()
            for cam_key, entry in cfg.items():
                if entry.get("enabled", True) and entry.get("auto_watch", False):
                    analisar_camera(cam_key, frames=1, dispatch_vision=True)
        except Exception:
            pass
        time.sleep(4.0)

class GuardHandler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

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
            frames = int(params.get("frames", ["2"])[0])
            try:
                self._send_json(200, analisar_camera(cam_id, frames=frames, dispatch_vision=True))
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
        threading.Thread(target=auto_watch_worker, daemon=True).start()
        server = HTTPServer(("127.0.0.1", 8765), GuardHandler)
        print(f"🛡️ PerimeterGuard + Visão Ativa JARVIS ({resolve_jarvis_api_url()}) em http://127.0.0.1:8765")
        server.serve_forever()
    else:
        cam = sys.argv[1] if len(sys.argv) > 1 else "cam1"
        print(json.dumps(analisar_camera(cam)))
