#!/usr/bin/env python3
"""
Local server for PM A-2 (午前II) Exam Prep Tool — Public Edition.
Uses Python 3 standard library only (zero external dependencies).
Serves static assets from the repo root and proxies /api/ai-chat
to Gemini / OpenAI / Anthropic / Ollama.
"""

import argparse
import http.server
import json
import mimetypes
import os
import re
import socketserver
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ALLOWED_STATIC_FILES = {"index.html", "styles.css", "app.js"}
LOCAL_AI_SETTINGS_PATH = ROOT / ".local_ai_settings.json"


def load_saved_ai_settings() -> dict | None:
    if not LOCAL_AI_SETTINGS_PATH.exists():
        return None
    try:
        data = json.loads(LOCAL_AI_SETTINGS_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def save_local_ai_settings(settings: dict) -> None:
    allowed_keys = {
        "provider",
        "model",
        "apiKey",
        "baseUrl",
        "modelsByProvider",
        "baseUrlsByProvider",
        "apiKeysByProvider",
        "updatedAt",
    }
    clean = {k: v for k, v in settings.items() if k in allowed_keys}
    LOCAL_AI_SETTINGS_PATH.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(LOCAL_AI_SETTINGS_PATH, 0o600)
    except OSError:
        pass


def load_dotenv():
    env_path = ROOT / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def build_system_prompt(question: dict, user_answer: str) -> str:
    refs = ", ".join(f"{a.get('sessionLabel', a.get('era', ''))} 問{a.get('questionNo', '')}" for a in question.get("appearances", []))
    fig_note = "（※この問題には図・グラフが含まれています）\n" if (question.get("figures") or question.get("choiceFigures")) else ""
    return (
        "あなたはIPA プロジェクトマネージャ試験（午前II / 科目A-2）の専門講師です。\n"
        "受験者が理解を深め、2027年本試験で確実に得点できるように、簡潔で論理的かつ分かりやすい日本語で回答してください。\n"
        "・正解の理由だけでなく、他の誤り選択肢がなぜ誤りなのか・どの用語の説明なのかを明確に整理してください。\n"
        "・試験本番で使える覚え方・見分け方のコツも適宜添えてください。\n\n"
        f"【対象問題（IPA公式過去問題）】\n"
        f"- 出典: {question.get('citation', refs)}\n"
        f"- 過去出題: {refs or '不明'}\n"
        f"- 分野: {question.get('group', '')} / {question.get('category', '')}\n"
        f"- テーマ: {question.get('title', '')}\n"
        f"- 2027年出題予測ランク: {question.get('predictionRank', '-')}\n"
        f"- IPA公式正解: {question.get('answer', '')}\n"
        f"- ユーザーの解答: {user_answer or '未解答'}\n\n"
        f"【問題文・選択肢（構造化テキスト）】\n{fig_note}{question.get('questionText', '(テキストなし)')}\n"
    )


def get_ai_timeout() -> int:
    try:
        return max(30, int(os.environ.get("AI_TIMEOUT_SEC", "300")))
    except ValueError:
        return 300


def strip_think_blocks(text: str) -> str:
    s = (text or "").strip()
    if "<think>" not in s:
        return s
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", s).strip()
    return cleaned if cleaned else re.sub(r"</?think>", "", s).strip()


def visible_without_think(raw_acc: str) -> tuple[str, bool, int]:
    if "<think>" not in raw_acc:
        return raw_acc, False, 0
    think_chars = 0
    out = []
    pos = 0
    in_think = False
    while pos < len(raw_acc):
        if not in_think:
            idx = raw_acc.find("<think>", pos)
            if idx == -1:
                out.append(raw_acc[pos:])
                break
            out.append(raw_acc[pos:idx])
            pos = idx + 7
            in_think = True
        else:
            idx = raw_acc.find("</think>", pos)
            if idx == -1:
                think_chars += len(raw_acc) - pos
                break
            think_chars += idx - pos
            pos = idx + 8
            in_think = False
    return "".join(out).lstrip("\n"), in_think, think_chars


def call_gemini(api_key: str, model: str, system_prompt: str, messages: list) -> str:
    model = model or "gemini-helium"
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model)}:generateContent?key={urllib.parse.quote(api_key)}"
    contents = []
    for m in messages:
        role = "model" if m.get("role") == "assistant" else "user"
        contents.append({"role": role, "parts": [{"text": m.get("content", "")}]})
    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
        "generationConfig": {"temperature": 0.4, "maxOutputTokens": 2048},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=get_ai_timeout()) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    candidates = data.get("candidates") or []
    if not candidates:
        raise RuntimeError(f"Geminiから応答が得られませんでした: {data}")
    parts = candidates[0].get("content", {}).get("parts", [])
    return "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()


def call_openai_compat(api_key: str, model: str, base_url: str, system_prompt: str, messages: list) -> str:
    url = base_url.rstrip("/") + "/chat/completions"
    chat_msgs = [{"role": "system", "content": system_prompt}]
    for m in messages:
        chat_msgs.append({"role": m.get("role", "user"), "content": m.get("content", "")})
    payload = {"model": model, "messages": chat_msgs, "temperature": 0.4}
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=get_ai_timeout()) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    content = strip_think_blocks(msg.get("content") or "")
    if not content:
        content = (msg.get("reasoning_content") or msg.get("reasoning") or "").strip()
    return content


def stream_openai_compat(api_key: str, model: str, base_url: str, system_prompt: str, messages: list, emit) -> str:
    url = base_url.rstrip("/") + "/chat/completions"
    chat_msgs = [{"role": "system", "content": system_prompt}]
    for m in messages:
        chat_msgs.append({"role": m.get("role", "user"), "content": m.get("content", "")})
    payload = {"model": model, "messages": chat_msgs, "temperature": 0.4, "stream": True}
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=get_ai_timeout()) as resp:
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "text/event-stream" not in ctype:
            data = json.loads(resp.read().decode("utf-8"))
            msg = (data.get("choices") or [{}])[0].get("message") or {}
            final_txt = strip_think_blocks(msg.get("content") or "") or (msg.get("reasoning_content") or "").strip()
            emit({"type": "done", "reply": final_txt})
            return final_txt

        raw_content_acc = ""
        reasoning_acc = ""
        sent_visible_len = 0
        last_think_report = 0

        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line or not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                break
            try:
                chunk = json.loads(data_str)
            except json.JSONDecodeError:
                continue
            choices = chunk.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or choices[0].get("message") or {}
            r_piece = delta.get("reasoning_content") or delta.get("reasoning") or ""
            c_piece = delta.get("content") or ""

            if r_piece:
                reasoning_acc += r_piece
            if c_piece:
                raw_content_acc += c_piece

            visible, in_think, inline_think_chars = visible_without_think(raw_content_acc)
            total_think_chars = len(reasoning_acc) + inline_think_chars

            if len(visible) > sent_visible_len:
                new_delta = visible[sent_visible_len:]
                sent_visible_len = len(visible)
                emit({"type": "delta", "text": new_delta})
            elif (r_piece or in_think) and sent_visible_len == 0 and total_think_chars - last_think_report >= 40:
                last_think_report = total_think_chars
                emit({"type": "thinking", "chars": total_think_chars})

    final_reply = strip_think_blocks(raw_content_acc) or reasoning_acc.strip()
    emit({"type": "done", "reply": final_reply})
    return final_reply


def call_anthropic(api_key: str, model: str, system_prompt: str, messages: list) -> str:
    model = model or "claude-sonnet-5-6"
    url = "https://api.anthropic.com/v1/messages"
    chat_msgs = [{"role": m.get("role", "user"), "content": m.get("content", "")} for m in messages]
    payload = {"model": model, "max_tokens": 2048, "system": system_prompt, "messages": chat_msgs}
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=get_ai_timeout()) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    blocks = data.get("content", [])
    return "".join(b.get("text", "") for b in blocks if b.get("type") == "text").strip()


class AppHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        print(f"[{self.log_date_time_string()}] {format % args}")

    def send_json(self, obj: dict, status: int = 200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def serve_file(self, file_path: Path):
        if not file_path.exists() or not file_path.is_file():
            self.send_error(404, "Not Found")
            return
        ctype, _ = mimetypes.guess_type(str(file_path))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=86400" if file_path.suffix == ".png" else "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        if path == "/api/config":
            self.send_json({
                "mode": "local-server",
                "envKeys": {
                    "gemini": bool(os.environ.get("GEMINI_API_KEY")),
                    "openai": bool(os.environ.get("OPENAI_API_KEY")),
                    "anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")),
                    "ollama": True,
                },
                "defaultModels": {
                    "gemini": os.environ.get("GEMINI_MODEL", "gemini-helium"),
                    "openai": os.environ.get("OPENAI_MODEL", "gpt-6-luna"),
                    "anthropic": os.environ.get("ANTHROPIC_MODEL", "claude-sonnet-5-6"),
                    "ollama": os.environ.get("OLLAMA_MODEL", "gemma3"),
                },
                "ollamaBaseUrl": os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434/v1"),
                "savedAiSettings": load_saved_ai_settings(),
            })
            return

        if path in ("/", ""):
            self.serve_file(ROOT / "index.html")
            return

        rel = path.lstrip("/")
        if rel in ALLOWED_STATIC_FILES:
            self.serve_file(ROOT / rel)
            return

        if rel.startswith("data/"):
            data_root = (ROOT / "data").resolve()
            target = (ROOT / rel).resolve()
            if not str(target).startswith(str(data_root)):
                self.send_error(403, "Forbidden")
                return
            self.serve_file(target)
            return

        self.send_error(404, "Not Found")

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path not in ("/api/ai-chat", "/api/ai-settings"):
            self.send_error(404, "Not Found")
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as e:
            self.send_json({"ok": False, "error": f"リクエストの解析に失敗しました: {e}"}, 400)
            return

        if parsed.path == "/api/ai-settings":
            if not isinstance(body, dict):
                self.send_json({"ok": False, "error": "不正な設定データです。"}, 400)
                return
            save_local_ai_settings(body)
            self.send_json({"ok": True})
            return

        provider = (body.get("provider") or "gemini").lower()
        api_key = (body.get("apiKey") or "").strip()
        model = (body.get("model") or "").strip()
        base_url = (body.get("baseUrl") or "").strip()
        question = body.get("question") or {}
        user_answer = body.get("userAnswer") or ""
        messages = body.get("messages") or []

        if not messages:
            self.send_json({"ok": False, "error": "質問メッセージが空です。"}, 400)
            return

        if not api_key:
            env_map = {"gemini": "GEMINI_API_KEY", "openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}
            if provider in env_map:
                api_key = os.environ.get(env_map[provider], "")

        if provider in ("gemini", "openai", "anthropic") and not api_key:
            self.send_json({
                "ok": False,
                "needsApiKey": True,
                "error": f"{provider.upper()} のAPIキーが設定されていません。右上の「⚙️ 設定」または .env で設定してください。",
            }, 400)
            return

        use_stream = bool(body.get("stream"))
        if provider not in ("gemini", "openai", "anthropic", "ollama"):
            self.send_json({"ok": False, "error": f"未対応のプロバイダです: {provider}"}, 400)
            return

        system_prompt = build_system_prompt(question, user_answer)

        if use_stream:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()

            def emit_sse(obj: dict):
                self.wfile.write(f"data: {json.dumps(obj, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.flush()

            try:
                self.wfile.write(b": connected\n\n")
                self.wfile.flush()
                if provider == "openai":
                    stream_openai_compat(api_key, model or "gpt-6-luna", base_url or "https://api.openai.com/v1", system_prompt, messages, emit_sse)
                elif provider == "ollama":
                    stream_openai_compat(api_key, model or "gemma3", base_url or "http://localhost:11434/v1", system_prompt, messages, emit_sse)
                elif provider == "gemini":
                    emit_sse({"type": "done", "reply": call_gemini(api_key, model or "gemini-helium", system_prompt, messages)})
                elif provider == "anthropic":
                    emit_sse({"type": "done", "reply": call_anthropic(api_key, model or "claude-sonnet-5-6", system_prompt, messages)})
            except (BrokenPipeError, ConnectionResetError):
                return
            except urllib.error.HTTPError as e:
                err_body = ""
                try:
                    err_body = e.read().decode("utf-8", errors="replace")[:400]
                except Exception:
                    pass
                try:
                    emit_sse({"type": "error", "error": f"APIエラー (HTTP {e.code}): {err_body}"})
                except (BrokenPipeError, ConnectionResetError):
                    pass
            except Exception as e:
                try:
                    emit_sse({"type": "error", "error": f"通信エラー: {e}"})
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        try:
            if provider == "gemini":
                reply = call_gemini(api_key, model or "gemini-helium", system_prompt, messages)
            elif provider == "openai":
                reply = call_openai_compat(api_key, model or "gpt-6-luna", base_url or "https://api.openai.com/v1", system_prompt, messages)
            elif provider == "anthropic":
                reply = call_anthropic(api_key, model or "claude-sonnet-5-6", system_prompt, messages)
            elif provider == "ollama":
                reply = call_openai_compat(api_key, model or "gemma3", base_url or "http://localhost:11434/v1", system_prompt, messages)
            self.send_json({"ok": True, "reply": reply})
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", errors="replace")[:400]
            except Exception:
                pass
            self.send_json({"ok": False, "error": f"APIエラー (HTTP {e.code}): {err_body}"}, 502)
        except Exception as e:
            self.send_json({"ok": False, "error": f"通信エラー: {e}"}, 502)


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def main():
    load_dotenv()
    parser = argparse.ArgumentParser(description="PM A-2 Exam Prep Local Server (Public Edition)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--strict-port", action="store_true")
    args = parser.parse_args()

    httpd = None
    bound_port = args.port
    max_tries = 1 if args.strict_port else 30
    last_err = None
    for offset in range(max_tries):
        candidate = args.port + offset
        try:
            httpd = ReusableTCPServer((args.host, candidate), AppHandler)
            bound_port = candidate
            if offset > 0:
                print(f"ポート {args.port} は使用中のため、ポート {bound_port} に自動切替しました。")
            break
        except OSError as e:
            last_err = e
            if e.errno not in (48, 98):
                raise

    if httpd is None:
        raise last_err or OSError(f"ポート {args.port}〜{args.port + max_tries - 1} がすべて使用中です。")

    with httpd:
        print(f"PM 午前II（科目A-2）試験対策ツール 起動中: http://{args.host}:{bound_port}")
        print("終了するには Ctrl+C を押してください。")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nサーバーを終了しました。")


if __name__ == "__main__":
    main()
