"""Local overnight runner. The launcher returns after a detached worker is ready."""
import argparse
from contextlib import contextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

from train import read, save_json

ROOT = Path(__file__).resolve().parents[1]
BASE = Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'JianMahjongAI'
MODES = ('fanjing', 'bojing')
LABELS = {'screen':'同牌筛选','holdout':'独立验证','train':'自我对弈', 'arena':'挑战冠军', 'confirm':'独立复测'}
FOLDERS = ('overnight', 'overnight-test')


def now():
    return datetime.now().astimezone().isoformat(timespec='seconds')


@contextmanager
def exclusive(home):
    home.mkdir(parents=True, exist_ok=True)
    with (home/'worker.lock').open('a+b') as lock:
        lock.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise RuntimeError('训练进程仍在运行，未重复启动') from None
        yield


def running(home):
    try:
        with exclusive(home):
            return False
    except RuntimeError:
        return True


def telemetry(path):
    line = subprocess.check_output(['nvidia-smi','-i','0',
        '--query-gpu=temperature.gpu,utilization.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits'], text=True, timeout=10)
    temp, load, used, total = map(float,line.strip().split(','))
    return dict(temp=temp, gpuPct=load, gpuMiB=used, totalMiB=total,
                freeGiB=round(shutil.disk_usage(path).free / 2**30, 1))


def limit(info):
    if info['temp'] >= 82:
        return '显卡达到本任务设定的 82°C 暂停线'
    if info['freeGiB'] < 4:
        return '磁盘可用空间低于 4 GiB'
    return ''


def prepare(run):
    # Freeze the code and the original policy; no writes to the game or repository.
    (run/'training').mkdir(parents=True)
    for name in ['train.py','improve.py','night.py','night_worker.py','pair.cjs','fanjing51.py']:
        shutil.copy2(ROOT/'training'/name, run/'training'/name)
    shutil.copy2(ROOT/'src/ai/jian-v3.json',run/'original.json')
    subprocess.run(['node','node_modules/typescript/bin/tsc','--ignoreConfig','--strict',
        '--skipLibCheck','--target','es2022','--module','commonjs',
        '--outDir',str(run),'training/strategy.ts'],cwd=ROOT,check=True,timeout=90)


def check():
    import torch
    from improve import batch
    info = telemetry(BASE)
    if limit(info):
        raise RuntimeError(limit(info))
    if not torch.cuda.is_available():
        raise RuntimeError('本任务需要 CUDA')
    assert (torch.ones(8,device='cuda') @ torch.ones(8,device='cuda')).item()==8
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        run = Path(tmp)
        prepare(run)
        model = read(run/'original.json')
        js = run/'training/strategy.js'
        rows = batch(js, 89000000, 4, 2, model, student=model)
        games = batch(js, 90000000, 4, 2, model, test=True, opponent=model)
        if not any(group for _,group in rows) or any(sum(g[0] for g in group) for _,group in games):
            raise RuntimeError('自对弈或同模型零和对照异常')
    print('通过 CUDA、引擎编译、V4 采样、同模型四座轮换及分数守恒检查', torch.cuda.get_device_name(), info)


def check51(home):
    """Compile and run inference only, without starting a worker or updating weights."""
    import torch
    from improve import batch
    from fanjing51 import configure, MODE, WIDTHS
    from night_worker import make_net
    info=telemetry(BASE)
    if limit(info) or not torch.cuda.is_available():
        raise RuntimeError(limit(info) or 'CUDA 不可用')
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        run=Path(tmp)
        prepare(run)
        cfg=dict(offset=0,workers=6)
        configure(run,cfg,BASE)
        model=read(run/'initial51.json')
        with torch.no_grad():
            for key,widths in WIDTHS.items():
                net=make_net(torch.nn,key,widths[0],model).to('cuda')
                for head,x,y in model['probes']:
                    if head!=key:
                        continue
                    pred=net(torch.tensor(x,device='cuda',dtype=torch.float32))
                    if not torch.allclose(pred,torch.tensor(y,device='cuda'),atol=.001):
                        raise RuntimeError('扩容后预测与试训权重不符')
        games=batch(run/'training/strategy.js',4294900000,2,2,model,test=True,opponent=model,mode=MODE)
        if len(games)!=2 or any(m!=MODE or len(g)!=4 or sum(x[0] for x in g) for m,g in games):
            raise RuntimeError('上下翻精四座轮换检查失败')
        # Exercise the on-disk sampler for each lesson. No optimizer or training process.
        for i,lesson in enumerate(('basic','pivot','defense','mixed')):
            policy=read(run/('original.json','legacy.json','pilot.json','initial51.json')[i])
            sample=batch(run/'training/strategy.js',4294900100+i,1,1,policy,
                         student=dict(model,lesson=lesson),mode=MODE)
            rows=sample[0][1]
            if sample[0][0]!=MODE or not rows or any(len(r[0])!=118 or len(r[1])!=118
                    or any(len(x)!=34 or len(y)!=3 for x,y in r[3]) for r in rows):
                raise RuntimeError('上下翻精分阶段特征检查失败')
        # Save the exact model that passed the cross-runtime checks. A later pilot
        # must not silently change the starting point for the scheduled plan.
        ready=home/'ready'
        ready.mkdir(exist_ok=True)
        for name in ['original','initial51','pilot','legacy']:
            save_json(ready/f'{name}.json',read(run/f'{name}.json'))
        save_json(ready/'plan.json',dict(cfg,checked=now()))
        print('V5.1 上下翻精就绪，未启动训练。CUDA、权重迁移、双端推理与四座轮换通过。')
        print(cfg['source'],cfg['params'],sum(cfg['params'].values()),info)


def monitor_link(home,run=None):
    target=home/'monitor.html'
    if not run and target.exists():
        return
    if run:
        page=f'<meta http-equiv="refresh" content="0;url={run.name}/monitor.html"><a href="{run.name}/monitor.html">本轮进度</a>'
    else:
        page='<meta http-equiv="refresh" content="30"><h2>吉安麻将 · 训练待命</h2>正式任务尚未启动。启动后此页会自动跳转到本轮进度。'
    target.write_text('<!doctype html><meta charset="utf-8"><title>吉安麻将 · 训练进度</title>'
        '<style>body{background:#092622;color:#ffdf96;font:18px system-ui;margin:12vh 10%}</style>'+page,encoding='utf8')


def display(run):
    state = read(run/'status.json')
    state['workerAlive'] = running(run.parent)
    if not state['workerAlive'] and state['status'] in ('starting','running'):
        state['status'] = 'interrupted'
    state['run'] = str(run)
    state['monitor'] = str(run/'monitor.html')
    print(json.dumps(state,ensure_ascii=False,indent=2))


def launch(home, args):
    with exclusive(home):
        prev = home/read(home/'latest.json')['id'] if (home/'latest.json').exists() else None
        if args.action == 'resume':
            if not prev or not (prev/'config.json').exists():
                raise RuntimeError('无可恢复的断点')
            if read(prev/'status.json')['status']=='done':
                raise RuntimeError('训练已完成，请用 night 开始新任务')
            run = prev
            (run/'pause').unlink(missing_ok=True)
        else:
            if prev and not args.smoke and read(prev/'status.json')['status']!='done':
                raise RuntimeError('上次任务未完成，请用 night:resume 继续')
            info = telemetry(home)
            if limit(info):
                raise RuntimeError(limit(info))
            offset = read(home/'latest.json')['offset']+10000000 if prev else 0
            if offset>=900000000:
                raise RuntimeError('需重新分配种子空间')
            run = home/datetime.now().strftime('%Y%m%d-%H%M%S-%f')
            prepare(run)
            cfg = dict(test=args.smoke, seconds=600 if args.smoke else round(args.hours*3600), workers=args.workers,
                       hands=128 if args.smoke else 6144, block=32 if args.smoke else 256,
                       groups=8 if args.smoke else 1024, offset=offset, started=now())
            if args.v51:
                from fanjing51 import configure
                ready=home/'ready'
                if (ready/'plan.json').exists():
                    checked=read(ready/'plan.json')
                    configure(run,cfg,BASE,Path(checked['source']))
                    for key in ('mode','version','plan','seconds','params'):
                        if cfg[key]!=checked[key]:
                            raise RuntimeError('V5.1 计划变更，请重新自检')
                    for name in ('original','initial51','pilot','legacy'):
                        if read(ready/f'{name}.json')!=read(run/f'{name}.json'):
                            raise RuntimeError('V5.1 初始权重变更，请重新自检')
                else:
                    configure(run,cfg,BASE)
            elif args.v5:
                # Independent selection, weights, optimizer, saves and random streams per mode.
                root=BASE/'overnight'
                source=args.source or root/read(root/'latest.json')['id']
                selection=source/'selection'
                mode=args.v5
                report=read(selection/f'{mode}-result.json')
                if report['mode']!=mode or read(source/'original.json')!=read(run/'original.json'):
                    raise RuntimeError('筛选结果与当前基线不匹配')
                if offset>=100000000:
                    raise RuntimeError('需重新分配 V5 种子空间')
                for name in ('finalist','baseline'):
                    shutil.copy2(selection/f'{mode}-{name}.json',run/f'{name}.json')
                cfg.update(mode=mode,pilot=args.pilot,source=str(source),test=args.pilot,
                           parent=report['holdout']['round'],baseline=report['baseline'],
                           hands=192 if args.pilot else 3072,groups=128 if args.pilot else 1024,
                           block=min(args.workers*12,64 if args.pilot else 128),seconds=1200 if args.pilot else cfg['seconds'])
            save_json(run/'config.json',cfg)
            save_json(home/'latest.json',dict(id=run.name,offset=offset))
        state = read(run/'status.json') if (run/'status.json').exists() else {}
        state.update(status='starting', updated=now())
        save_json(run/'status.json',state)
        flags = (dict(creationflags=subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP |
                      subprocess.BELOW_NORMAL_PRIORITY_CLASS) if os.name=='nt' else dict(start_new_session=True))
        with (run/'run.log').open('ab') as log:
            proc = subprocess.Popen([sys.executable,'-B','-u','training/night_worker.py'],cwd=run,
                stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,**flags)
    # Acknowledge only after the worker owns the lock and has saved its initial state.
    for _ in range(300):
        state = read(run/'status.json')
        if state['status']!='starting':
            if (run/'monitor.html').exists():
                monitor_link(home,run)
            display(run)
            if state['status'] not in ('running','done'):
                raise RuntimeError('未正常启动，检查 run.log')
            return
        if proc.poll() is not None:
            break
        time.sleep(.2)
    raise RuntimeError(f'未确认启动，先查状态及 {run / "run.log"}')


def validate_pilot(run,workers):
    """One fixed external test per completed pilot. Reuse partial blocks on restart."""
    from improve import batch
    from select_v4 import summarize
    cfg=read(run/'config.json')
    if not cfg.get('pilot') or read(run/'status.json')['status']!='done':
        raise RuntimeError('请先完成一次 V5 试训')
    mode=cfg['mode']
    model=read(run/'candidate-0001.json')
    if model['mode']!=mode or model['generation']!=5:
        raise RuntimeError('V5 权重与玩法不一致')
    seed=3109000000+cfg['offset']//10000000*1000000+MODES.index(mode)*100000
    games=[]
    with exclusive(run/'validation'):
        for i in range(4):
            out=run/f'validation-{i}.json'
            if not out.exists():
                result=batch(run/'training/strategy.js',seed+256*i,256,workers,model,
                             test=True,opponent=read(run/'baseline.json'),mode=mode)
                if len(result)!=256 or any(m!=mode for m,_ in result):
                    raise RuntimeError('验证样本不完整')
                save_json(out,[group for _,group in result])
            block=read(out)
            if len(block)!=256:
                raise RuntimeError('验证缓存不完整')
            games.extend(block)
            print(mode,len(games)*4,'/ 4096',flush=True)
        result=dict(seed=seed,baseline=cfg['baseline'],**summarize(games))
        save_json(run/'validation.json',result)
        print(result,flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action',choices=['start','status','pause','resume','check','validate'])
    parser.add_argument('--hours',type=float)
    parser.add_argument('--workers',type=int,default=6)
    parser.add_argument('--v51',action='store_true',help='仅上下翻精，固定 16 小时')
    parser.add_argument('--v5',choices=MODES,help='V5 分玩法训练')
    parser.add_argument('--source',type=Path,help='含 selection 的已完成 V4 运行目录')
    parser.add_argument('--pilot',action='store_true',help='V5 单轮试训与同牌对照')
    parser.add_argument('--smoke',action='store_true',help='隔离的小规模两轮验证')
    args = parser.parse_args()
    if args.v51 and (args.v5 or args.pilot or args.source or args.smoke or args.hours is not None or args.action=='validate'):
        parser.error('V5.1 为独立的 16 小时上下翻精计划，仅允许指定 workers')
    if args.hours is None:
        args.hours=16 if args.v51 else 8
    if not .01 <= args.hours <= 24 or not 1 <= args.workers <= 10:
        parser.error('训练时长 0.01 至 24 小时，模拟进程数 1 至 10')
    if args.pilot and not args.v5 or args.smoke and args.v5:
        parser.error('V5 短跑请用 --v5 玩法 --pilot')
    home = BASE/FOLDERS[int(args.smoke)]
    if args.v51:
        home=BASE/'v51-fanjing'
    elif args.v5:
        home=BASE/('v5-'+args.v5+('-pilot' if args.pilot else ''))
    if args.action=='check':
        if args.v51:
            with exclusive(home):
                check51(home)
        else:
            check()
        home.mkdir(parents=True,exist_ok=True)
        monitor_link(home)
    elif args.action in ('start','resume'):
        launch(home,args)
    elif not (home/'latest.json').exists():
        print('尚未启动通宵训练')
    else:
        run=home/read(home/'latest.json')['id']
        if args.action=='validate':
            if not args.pilot:
                parser.error('验证试训请用 --v5 玩法 --pilot')
            validate_pilot(run,args.workers)
            return
        if args.action=='pause' and running(home):
            (run/'pause').touch()
            print('已请求暂停，当前小批次结束后保存退出')
        display(run)


if __name__=='__main__':
    try:
        main()
    except RuntimeError as error:
        sys.exit(str(error))
