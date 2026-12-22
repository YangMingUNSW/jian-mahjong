"""Rank an existing V4 run by mode. Screen finalists on shared deals, then test once on fresh deals."""
import argparse
import csv
import math
import shutil
from pathlib import Path

from night import BASE, MODES, exclusive
from train import read, save_json


def summarize(groups):
    means=[sum(x[0] for x in group)/4 for group in groups]
    n=len(means)
    if n<2 or any(len(g)!=4 for g in groups):
        raise ValueError('Expected complete seat rotations')
    mean=sum(means)/n
    se=math.sqrt(sum((x-mean)**2 for x in means)/(n*(n-1)))
    return dict(hands=4*n,net=mean,se=se,**{
        key:sum(x[i] for group in groups for x in group)
        for i,key in enumerate(['wins','deals','discard','hu','zimo','rewait','retreat','calls'],1)})


def rank(history,mode):
    # Keep one equal-sized arena per candidate. Previous conditional retests are not holdouts.
    rows=[dict(round=r['round'],**r['report'][mode]) for r in history if r['phase']=='arena']
    if not rows or len({r['hands'] for r in rows})!=1 or len({r['round'] for r in rows})!=len(rows):
        raise ValueError('Inconsistent historical results')
    return sorted(rows,key=lambda r:r['net']-r['se'],reverse=True)


def screen(run,out,workers):
    from improve import batch
    history=read(run/'history.json')
    if any(r['against']!='V3' for r in history):
        raise ValueError('Requires a common V3 baseline')
    js=run/'training/strategy.js'
    base=read(run/'original.json')
    def path(i):
        return run/f'candidate-{i:04d}.json'
    for mode in MODES:
        rows=rank(history,mode)
        for r in rows:
            model=read(path(r['round']))
            if model.get('generation')!=4 or any(model[k]!=base[k] for k in ['discard','win']):
                raise ValueError('Candidate mismatch')
        with (out/f'{mode}.csv').open('w',newline='',encoding='utf-8-sig') as f:
            writer=csv.DictWriter(f,fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        print(mode,len(rows),'ranked', [r['round'] for r in rows[:5]],flush=True)
    for m,mode in enumerate(MODES):
        rows=rank(history,mode)
        def evaluate(i,stage,first,n):
            target=out/f'{mode}-{stage}-{i:04d}.json'
            if target.exists():
                cached=read(target)
                if (cached['round'],cached['seed'],cached['hands'])!=(i,first,4*n):
                    raise ValueError('Selection cache has different parameters')
                return cached
            model=read(path(i))
            games=batch(js,first,n,workers,model,test=True,opponent=base,mode=mode)
            if len(games)!=n or any(k!=mode for k,_ in games):
                raise ValueError('Unexpected games')
            result=dict(round=i,seed=first,**summarize([g for _,g in games]))
            save_json(target,result)
            print(mode,stage,result,flush=True)
            return result
        seed=3100000000+m*100000
        # Include previous independent contenders even if their first score was weak.
        ids=list(dict.fromkeys([r['round'] for r in rows[:4]]+
                               [r['round'] for r in history if r['phase']=='confirm']))
        trials=[evaluate(i,'screen',seed,256) for i in ids]
        best=max(trials,key=lambda r:r['net']-r['se'])
        i=best['round']
        test=evaluate(i,'holdout',seed+10000,1024)
        approved=test['net']>2*test['se']
        shutil.copyfile(path(i),out/f'{mode}-finalist.json')
        shutil.copyfile(path(i) if approved else run/'original.json',out/f'{mode}-baseline.json')
        save_json(out/f'{mode}-result.json',dict(mode=mode,count=len(rows),screen=trials,
                   holdout=test,approved=approved,baseline=i if approved else 'V3'))
        print(mode,'approved',approved,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--run',type=Path)
    parser.add_argument('--workers',type=int,default=6)
    args=parser.parse_args()
    if not 1<=args.workers<=10:
        parser.error('Use 1 to 10 workers')
    home=BASE/'overnight'
    run=args.run or home/read(home/'latest.json')['id']
    if read(run/'status.json')['status']!='done':
        parser.error('Choose a completed run')
    out=run/'selection'
    with exclusive(out):
        screen(run,out,args.workers)
