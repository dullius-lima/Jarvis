#!/usr/bin/env python3
import sys, os, json, time, socket, struct, hashlib, subprocess

def sofia_hash(password: str) -> str:
    md5 = hashlib.md5(password.encode("utf-8")).digest()
    chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    return "".join(chars[(md5[i] + md5[i + 1]) % 62] for i in range(0, 16, 2))

def send_pkt(sock: socket.socket, sess_id: int, seq: int, msg_id: int, payload: bytes):
    hdr = struct.pack("<4sIIBBHI", b"\xff\x00\x00\x00", sess_id, seq, 0, 0, msg_id, len(payload))
    sock.sendall(hdr + payload)

def recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("Conexão encerrada pela câmera")
        buf += chunk
    return buf

def recv_pkt(sock: socket.socket):
    hdr = recv_exact(sock, 20)
    _, sess_id, seq, _, _, msg_id, body_len = struct.unpack("<4sIIBBHI", hdr)
    body = recv_exact(sock, body_len) if body_len > 0 else b""
    return sess_id, msg_id, body

def wait_for_msg(sock: socket.socket, expected_id: int):
    for _ in range(20):
        sess_id, msg_id, body = recv_pkt(sock)
        if msg_id == expected_id:
            txt = body.rstrip(b"\x00\r\n").decode("utf-8", errors="ignore")
            return sess_id, json.loads(txt) if txt else {}
    raise TimeoutError(f"Resposta {expected_id} não recebida")

def resolve_password(ip: str, explicit_pw: str = "") -> str:
    if explicit_pw:
        return explicit_pw
    env_key = "CAM_PASS_" + ip.replace(".", "_")
    if os.environ.get(env_key):
        return os.environ[env_key]
    if os.path.exists(".env"):
        for line in open(".env", encoding="utf-8"):
            line = line.strip()
            if line.startswith(env_key + "="):
                val = line.split("=", 1)[1].strip().strip('"').strip("'")
                if val:
                    return val
    return os.environ.get("CAM_PASS", "")

def speak_on_camera(ip: str, audio_file: str, password: str = "", port: int = 34567):
    pw = resolve_password(ip, password)
    alaw_file = f"{audio_file}.alaw"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", audio_file, "-ar", "8000", "-ac", "1", "-f", "alaw", alaw_file],
        check=True
    )
    alaw_data = open(alaw_file, "rb").read()
    try:
        os.remove(alaw_file)
    except OSError:
        pass

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(6.0)
    sock.connect((ip, port))
    seq = 0

    try:
        login_json = json.dumps({
            "EncryptType": "MD5",
            "LoginType": "DVRIP-Web",
            "PassWord": sofia_hash(pw),
            "UserName": "admin"
        }).encode("utf-8") + b"\x0a\x00"
        send_pkt(sock, 0, seq, 1000, login_json)
        seq += 1

        sess_id, login_res = wait_for_msg(sock, 1001)
        if login_res.get("Ret") not in (100, 515):
            raise RuntimeError(f"Login recusado pela câmera {ip} (Ret={login_res.get('Ret')}): {login_res}")

        sess_hex = f"0x{sess_id:08x}"
        claim_json = json.dumps({
            "Name": "OPTalk",
            "OPTalk": {
                "Action": "Claim",
                "AudioFormat": {
                    "BitRate": 128,
                    "EncodeType": "G711_ALAW",
                    "SampleBit": 8,
                    "SampleRate": 8000
                }
            },
            "SessionID": sess_hex
        }).encode("utf-8") + b"\x0a\x00"
        send_pkt(sock, sess_id, seq, 1430, claim_json)
        seq += 1
        _, claim_res = wait_for_msg(sock, 1431)
        if claim_res.get("Ret") != 100:
            raise RuntimeError(f"Canal OPTalk recusado pela câmera {ip}: {claim_res}")

        chunk_size = 320
        for i in range(0, len(alaw_data), chunk_size):
            chunk = alaw_data[i:i + chunk_size]
            if len(chunk) < chunk_size:
                chunk += b"\xd5" * (chunk_size - len(chunk))
            send_pkt(sock, sess_id, seq, 1432, chunk)
            seq += 1
            time.sleep(0.036)

        time.sleep(0.25)
        release_json = json.dumps({
            "Name": "OPTalk",
            "OPTalk": {"Action": "Release"},
            "SessionID": sess_hex
        }).encode("utf-8") + b"\x0a\x00"
        send_pkt(sock, sess_id, seq, 1430, release_json)
        print(f"✅ Áudio transmitido no alto-falante de {ip} ({len(alaw_data)} bytes)")
    finally:
        sock.close()

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Uso: cam_speak.py <IP_CAMERA> <ARQUIVO_AUDIO> [SENHA]")
        sys.exit(1)
    speak_on_camera(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
