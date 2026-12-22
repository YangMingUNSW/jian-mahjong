"""Paired Monte Carlo policy improvement on the local engine."""
from collections import Counter
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

import torch
from torch import nn

ROOT = Path(__file__).resolve().parents[1]
HOME = Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'JianMahjongAI' / 'strategies'


def batch(js, first, count, workers, model=None, test=False, stress=False, opponent=None, student=None, mode=None):
    def part(i):
        job = dict(start=first+i*count//workers, end=first+(i+1)*count//workers,
                   model=model, test=test, stress=stress, opponent=opponent, student=student, mode=mode)
        data = subprocess.check_output(['node', 'training/pair.cjs', js],
                                       input=json.dumps(job,allow_nan=False).encode(), cwd=ROOT, timeout=240)
        return [json.loads(line) for line in data.splitlines()]
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        return [item for group in pool.map(part, range(workers)) for item in group]


def fit(data, device):
    model = dict(version=3, margin=1.0, conservative=True, checks=[])
    for key in ('discard', 'win'):
        rows = [(x,y) for _,group in data for head,x,y,*_ in group if head==key]
        if len(rows)<32:
            raise ValueError('Too few examples for '+key)
        x = torch.tensor([r[0] for r in rows], device=device, dtype=torch.float32)
        y = torch.tensor([r[1] for r in rows], device=device, dtype=torch.float32)
        net = nn.Sequential(nn.Linear(x.size(1),64), nn.ReLU(), nn.Linear(64,32),
                            nn.ReLU(), nn.Linear(32,1)).to(device)
        opt = torch.optim.AdamW(net.parameters(), lr=.003)
        for _ in range(24):
            for idx in torch.randperm(len(y),device=device).split(256):
                loss = (net(x[idx]).flatten()-y[idx]).square().mean()
                opt.zero_grad()
                loss.backward()
                opt.step()
        model[key] = [dict(weight=l.weight.tolist(),bias=l.bias.tolist())
                      for l in net if isinstance(l,nn.Linear)]
        with torch.no_grad():
            model['checks'].extend([key,a,b] for a,b in zip(x[:8].tolist(),net(x[:8]).flatten().tolist()))
        print(key,len(y),'paired examples')
    return model


def evaluate(data):
    report = {}
    for mode in ('fanjing','bojing'):
        games = torch.tensor([g for m,g in data if m==mode],dtype=torch.float64)
        means = games[:,:,0].mean(1)
        report[mode] = dict(hands=games.size(0)*4, net=means.mean().item(),
                            se=means.std().item()/len(means)**.5,
                            wins=int(games[:,:,1].sum()), deals=int(games[:,:,2].sum()),
                            changes=games[:,:,3:6].sum((0,1)).int().tolist())
    return report


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--hands',type=int,default=4096)
    p.add_argument('--groups',type=int,default=512)
    p.add_argument('--workers',type=int,default=6)
    p.add_argument('--rounds',type=int,default=1)
    p.add_argument('--seed',type=int,default=3100000)
    p.add_argument('--kongs',type=int,default=0)
    p.add_argument('--parent',type=Path)
    p.add_argument('--evaluate',action='store_true')
    args = p.parse_args()
    if args.evaluate and not args.parent:
        p.error('--evaluate requires --parent')
    if not (0<=args.kongs<=128 and 128<=args.hands<=20000 and 4<=args.groups<=10000 and 1<=args.workers<=16
            and 1<=args.rounds<=20 and 0<=args.seed<1000000000):
        p.error('Invalid simulation size')
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    print(device,torch.cuda.get_device_name() if device=='cuda' else '')
    folder = HOME / str(time.time_ns())
    folder.mkdir(parents=True)
    print(folder)
    model = json.loads(args.parent.read_text()) if args.parent else None
    (folder/'args.json').write_text(json.dumps(vars(args),default=str))
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['node','node_modules/typescript/bin/tsc','--ignoreConfig','--strict',
                        '--skipLibCheck','--target','es2022','--module','commonjs',
                        '--outDir',tmp,'training/strategy.ts'],cwd=ROOT,check=True)
        js = Path(tmp)/'training/strategy.js'
        if args.evaluate:
            model['conservative'] = True
            games = batch(js,args.seed+1000000,args.groups,args.workers,model,True)
            report = evaluate(games)
            print(report)
            (folder/'report.json').write_text(json.dumps(report))
            (folder/'policy.json').write_text(json.dumps(model))
            return
        for i in range(args.rounds):
            first = args.seed+i*args.hands
            torch.manual_seed(first)
            print('round',i+1, 'first seed', first)
            data = batch(js,first,args.hands,args.workers,model)
            if args.kongs:
                extra = batch(js,i*128,args.kongs,args.workers,model,stress=True)
                data.extend(extra)
                print('additional kong deals',len(extra))
            print('decisions', {a:sum(t==a for _,rows in data for _,_,_,t,*_ in rows)
                                for a in ('discard','hu','zimo')})
            outcomes = {m:dict(Counter(v for mode,rows in data if mode==m
                        for row in rows for v in row[4:] if v)) for m in ('fanjing','bojing')}
            print('wild discards',outcomes)
            (folder/f'jing-{i+1}.json').write_text(json.dumps(outcomes))
            model = fit(data,device)
            games = batch(js,args.seed+1000000,args.groups,args.workers,model,True)
            report = evaluate(games)
            print(report)
            (folder/f'report-{i+1}.json').write_text(json.dumps(report))
            (folder/f'policy-{i+1}.json').write_text(json.dumps(model))


if __name__=='__main__':
    main()
