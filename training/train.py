"""本地弃牌模仿学习。Node 跑实际牌局，Python 只处理玩家视角的候选和标签。"""
import concurrent.futures
import contextlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import traceback

ROOT = Path(__file__).resolve().parents[1]
MODES = ("fanjing", "bojing")
BLOCK = 192
FEATURES, ACTIONS = 24, 14


def atomic(path, write):
    tmp = path.with_suffix(".tmp")
    write(tmp)
    for attempt in range(10):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(.03)


def save_json(path, obj):
    atomic(path, lambda p: p.write_text(json.dumps(obj, allow_nan=False), encoding="utf8"))


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def task(i, mode, offset):
    # 三段独立种子空间。双玩法逐局交替，混合模式不因分块或线程数改变。
    return [offset + i, MODES[i % 2] if mode == "both" else mode, -1]


class Simulator:
    def __init__(self, path):
        self.proc = subprocess.Popen(["node", ROOT / "training/worker.cjs", path],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def run(self, jobs, policy=None, probe=None):
        p = self.proc
        msg = dict(jobs=jobs, policy=str(policy) if policy else None, probe=probe)
        p.stdin.write((json.dumps(msg) + "\n").encode())
        p.stdin.flush()
        header = json.loads(p.stdout.readline())
        if (header["FEATURES"], header["MAX_ACTIONS"]) != (FEATURES, ACTIONS):
            raise ValueError("模拟器特征格式不匹配")
        data = p.stdout.read(header["bytes"])
        if len(data) != header["bytes"]:
            raise RuntimeError("模拟器提前退出")
        return header, data

    def close(self):
        self.proc.stdin.close()
        self.proc.wait()
        self.proc.stdout.close()


@contextlib.contextmanager
def pool(count):
    with tempfile.TemporaryDirectory() as temp, contextlib.ExitStack() as stack:
        subprocess.run(["node", "node_modules/typescript/bin/tsc", "--ignoreConfig", "--strict",
                        "--skipLibCheck", "--target", "es2022", "--module", "commonjs",
                        "--outDir", temp, "training/simulator.ts"], cwd=ROOT, check=True)
        workers = []
        for _ in range(count):
            worker = Simulator(Path(temp) / "training/simulator.js")
            stack.callback(worker.close)
            workers.append(worker)
        with concurrent.futures.ThreadPoolExecutor(count) as executor:
            def batch(jobs, policy=None):
                # 按序收回，保持评估时同一种子的四个座位相邻。
                size = math.ceil(len(jobs) / count)
                tasks = [executor.submit(w.run, jobs[i:i+size], policy)
                         for w, i in zip(workers, range(0, len(jobs), size))]
                rows, outcomes = bytearray(), []
                for job in tasks:
                    header, data = job.result()
                    outcomes.extend(header["results"])
                    rows.extend(data)
                return rows, outcomes
            yield batch, workers[0]


def arena_summary(games):
    # 每个种子四局，每次只换一个座位。四个原版进阶电脑的同牌基准总和为 0。
    scores = [r["total"][seat] for seat, r in games]
    paired = np.array(scores).reshape(-1, 4).mean(axis=1)
    n = len(games)
    return dict(games=n, seeds=len(paired), mean=float(paired.mean()),
                se=float(paired.std(ddof=1)/math.sqrt(len(paired))) if len(paired)>1 else None,
                wins=sum(r["winner"] == s for s, r in games),
                deals=sum(r["from"] == s for s, r in games))


def tensors(buf, device):
    rows = torch.frombuffer(buf, dtype=torch.float32).reshape(-1, 2 + ACTIONS * FEATURES).to(device)
    valid = torch.arange(ACTIONS, device=device)[None, :] < rows[:, 1:2]
    return rows[:, 2:].reshape(-1, ACTIONS, FEATURES), rows[:, 0].long(), valid


def logits(net, x, valid):
    return net(x).squeeze(-1).masked_fill(~valid, -torch.inf)


def train(run, state):
    global torch, np
    import numpy as np
    import torch
    from torch import nn
    cfg = state["config"]
    mode = cfg["mode"]
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.set_num_threads(2)
    torch.manual_seed(1729)
    state.update(device=torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU",
                 phase="准备验证集", status="running")
    save_json(run / "status.json", state)
    net = nn.Sequential(nn.Linear(FEATURES, 64), nn.ReLU(), nn.Linear(64, 32),
                        nn.ReLU(), nn.Linear(32, 1)).to(device)
    opt = torch.optim.AdamW(net.parameters(), lr=.003)
    checkpoint = run / "checkpoint.pt"
    if checkpoint.exists():
        cp = torch.load(checkpoint, map_location=device, weights_only=True)
        net.load_state_dict(cp["model"])
        opt.load_state_dict(cp["opt"])
        state.update(cp["stats"])
    else:
        state.update(done=0, samples=0, seconds=0, simulation=0, history=[])

    def paused():
        if (run / "pause").exists():
            state.update(status="paused", phase="已暂停")
            save_json(run / "status.json", state)
            return True
        return False

    with pool(cfg["workers"]) as (batch, worker):
        validation, _ = batch([task(i, mode, 1_000_000) for i in range(96)])
        vx, vy, vm = tensors(validation, device)
        state["validationSamples"] = len(vy)
        state["phase"] = "模拟与训练"
        save_json(run / "status.json", state)
        while state["done"] < cfg["hands"]:
            if paused():
                return
            start = time.perf_counter()
            end = min(state["done"] + BLOCK, cfg["hands"])
            jobs = [task(i, mode, 10_000) for i in range(state["done"], end)]
            buf, _ = batch(jobs)
            simulated = time.perf_counter() - start
            x, y, mask = tensors(buf, device)
            # 仅驻留一块数据。打乱后重复四遍，断点重启时按块恢复洗牌顺序。
            torch.manual_seed(end)
            for _ in range(4):
                for idx in torch.randperm(len(y), device=device).split(512):
                    pred = logits(net, x[idx], mask[idx])
                    loss = nn.functional.cross_entropy(pred, y[idx])
                    opt.zero_grad(set_to_none=True)
                    loss.backward()
                    opt.step()
            with torch.no_grad():
                pred = logits(net, vx, vm)
                loss = nn.functional.cross_entropy(pred, vy).item()
                accuracy = (pred.argmax(1) == vy).float().mean().item()
            if not math.isfinite(loss):
                raise RuntimeError("训练出现非有限损失")
            state["done"] = end
            state["samples"] += len(y)
            state["simulation"] += simulated
            state["seconds"] += time.perf_counter() - start
            state["history"].append(dict(hands=end, accuracy=accuracy, loss=loss,
                                         rate=len(jobs)/simulated))
            if device.type == "cuda":
                state["gpuMB"] = round(torch.cuda.max_memory_allocated() / 2**20)
            stats = {k:state[k] for k in ("done","samples","simulation","seconds","history")}
            atomic(checkpoint, lambda p: torch.save(dict(model=net.state_dict(), opt=opt.state_dict(),
                                                       stats=stats), p))
            save_json(run / "status.json", state)
            print(f"{end}/{cfg['hands']}  loss={loss:.3f}  match={accuracy:.2%}", flush=True)

        state.update(phase="轮换座位对局评估", evaluated=0)
        save_json(run / "status.json", state)
        export = run / "policy.json"
        layers = [dict(weight=m.weight.tolist(), bias=m.bias.tolist()) for m in net if isinstance(m, nn.Linear)]
        save_json(export, dict(version=1, mode=mode, layers=layers))
        # 用真实验证样本核对 JS 和 PyTorch 推理。
        probe = [a[b].tolist() for a,b in zip(vx[:32].cpu(),vm[:32].cpu())]
        actual = worker.run([], export, probe)[0]["probe"]
        with torch.no_grad():
            expected = logits(net, vx[:32], vm[:32]).argmax(1).tolist()
        if actual != expected:
            raise RuntimeError("导出的模型与 PyTorch 推理不一致")
        results = {}
        for start in range(0, cfg["seeds"], 24):
            if paused():
                return
            jobs = []
            for i in range(start, min(cfg["seeds"], start + 24)):
                seed, m, _ = task(i, mode, 2_000_000)
                jobs.extend([seed, m, seat] for seat in range(4))
            _, games = batch(jobs, export)
            for (_, m, seat), result in zip(jobs, games):
                results.setdefault(m, []).append((seat, result))
            state["evaluated"] += len(jobs)
            state["arena"] = {m:arena_summary(games) for m,games in results.items()}
            save_json(run / "status.json", state)
        state.update(status="done", phase="已完成")
        save_json(run / "status.json", state)


if __name__ == "__main__":
    run = Path(sys.argv[1])
    state = read(run / "status.json")
    try:
        train(run, state)
    except Exception as error:
        traceback.print_exc()
        state.update(status="error", phase="运行失败", error=str(error)[:300])
        save_json(run / "status.json", state)
        sys.exit(1)
