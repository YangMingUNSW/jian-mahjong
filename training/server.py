"""仅在本机提供训练进度。训练在独立的进程中执行，结束后释放 CUDA 上下文。"""
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Lock

from train import ROOT, read, save_json

ADDRESS = ("127.0.0.1", 5277)
HOST = f"{ADDRESS[0]}:{ADDRESS[1]}"
DATA = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "JianMahjongAI" / "runs"
DATA.mkdir(parents=True, exist_ok=True)
current = max(DATA.glob("*/status.json"), default=None, key=lambda p:p.parent.name)
process = None
lock = Lock()


def status():
    if not current:
        return {"status":"idle", "phase":"等待开始"}
    s = read(current)
    if s["status"] == "running" and (process is None or process.poll() is not None):
        s.update(status="error", phase="上次运行中断，可从断点恢复")
    if process and process.poll() is None and (current.parent / "pause").exists() and s["status"] == "running":
        s["phase"] = "正在保存进度"
    return s


def control(action, cfg):
    global process, current
    active = process and process.poll() is None
    if action == "pause" and active:
        (current.parent / "pause").touch()
        return
    if active:
        raise ValueError("训练进程仍在运行")
    if action == "start":
        if set(cfg) != {"hands","workers","seeds","mode"} or cfg["mode"] not in ("both","bojing","fanjing"):
            raise ValueError("无效的训练配置")
        for k,maximum in [("hands",100000),("workers",8),("seeds",1024)]:
            if type(cfg[k]) is not int or not 1 <= cfg[k] <= maximum:
                raise ValueError("超出范围 " + k)
        if cfg["mode"] == "both" and min(cfg["hands"], cfg["seeds"]) < 2:
            raise ValueError("双玩法至少需要两局和两组评测")
        run = DATA / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        run.mkdir()
        current = run / "status.json"
        s = dict(config=cfg, path=str(run))
    elif action == "resume" and status()["status"] in ("paused","error"):
        run = current.parent
        s = status()
        (run / "pause").unlink(missing_ok=True)
        for key in ("error","arena","evaluated"):
            s.pop(key, None)
    else:
        raise ValueError("当前不能执行这个操作")
    s.update(status="running", phase="加载训练环境")
    save_json(current, s)
    with (run / "train.log").open("ab") as log:
        process = subprocess.Popen([sys.executable, "-B", "-u", ROOT/"training/train.py", run],
                                   cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                                   env={**os.environ,"PYTHONUTF8":"1"})


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, content, mime="application/json", code=200):
        data = content.encode("utf8")
        self.send_response(code)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("Host") != HOST:
            return self.send_error(403)
        if self.path == "/":
            self.respond((ROOT/"training/index.html").read_text(encoding="utf8"), "text/html")
        elif self.path == "/status":
            self.respond(json.dumps(status()))
        else:
            self.send_error(404)

    def do_POST(self):
        if (self.headers.get("Host") != HOST or self.headers.get("Origin") != "http://" + HOST
                or self.headers.get("Content-Type") != "application/json"):
            return self.send_error(403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 512:
                raise ValueError("请求大小不正确")
            cfg = json.loads(self.rfile.read(size))
            if not isinstance(cfg, dict):
                raise ValueError("请求格式不正确")
            with lock:
                control(self.path[1:], cfg)
                result = status()
            self.respond(json.dumps(result))
        except ValueError as e:
            self.respond(json.dumps({"message":str(e)}), code=400)


if __name__ == "__main__":
    with ThreadingHTTPServer(ADDRESS, Handler) as server:
        print(f"吉安麻将 · 本机训练 http://{HOST}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            if process and process.poll() is None:
                control("pause", {})
                process.wait()
