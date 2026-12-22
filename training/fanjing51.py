"""Sixteen-hour 上下翻精 plan. All durations use accumulated worker time."""
import copy
import math
import random
import shutil

from train import read, save_json

MODE='fanjing'
PLAN=[(5,'basic','基础策略'),(9,'pivot','动态转型'),(12,'defense','读牌与防守'),
      (14,'mixed','综合自对弈'),(14.75,'screen','同牌筛选'),(16,'holdout','独立验证')]
LABELS={key:label for _,key,label in PLAN}
WIDTHS={'routes':(118,160,96,48,1),'reader':(34,64,32,3)}


def stage(seconds):
    return next((key for end,key,_ in PLAN if seconds<end*3600),'done')


def widen(parent):
    """Keep the old path intact. New units start with zero outgoing contribution."""
    if parent.get('mode')!=MODE or parent.get('generation')!=5:
        raise ValueError('Expected the fanjing V5 pilot')
    model=copy.deepcopy(parent)
    rng=random.Random(510)
    for key,widths in WIDTHS.items():
        old=parent[key]
        before=len(old[0]['weight'][0])
        if before!={'reader':22,'routes':103}[key]:
            raise ValueError('Unexpected V5 input width')
        layers=[]
        for i,(n,m) in enumerate(zip(widths,widths[1:])):
            scale=1/math.sqrt(n)
            layer=dict(weight=[[rng.uniform(-scale,scale) for _ in range(n)] for _ in range(m)],
                       bias=[0.]*m)
            if i==len(old)-1:
                # Insert an identity followed by ReLU after the old last ReLU.
                for j in range(len(old[-1]['weight'][0])):
                    layer['weight'][j]=[0.]*n
                    layer['weight'][j][j]=1.
            else:
                source=old[min(i,len(old)-1)]
                for j,row in enumerate(source['weight']):
                    layer['weight'][j]=row+[0.]*(n-len(row))
                    layer['bias'][j]=source['bias'][j]
            layers.append(layer)
        model[key]=layers
        for head,x,_ in model['probes']:
            if key==head:
                x.extend([0.]*(widths[0]-before))
    model.update(generation=5.1,lesson='basic')
    return model


def configure(run,cfg,base,pilot=None):
    home=base/'v5-fanjing-pilot'
    if pilot is None:
        if not (home/'latest.json').is_file():
            raise RuntimeError('尚无上下翻精 V5 试训。请按 training/README.md 完成 V4 筛选、V5 试训和独立验证。')
        pilot=home/read(home/'latest.json')['id']
    if not (pilot/'status.json').is_file():
        raise RuntimeError('找不到 V5 试训记录，请检查训练目录并重新自检。')
    status=read(pilot/'status.json')
    if status['status']!='done' or status.get('mode')!=MODE or not (pilot/'validation.json').exists():
        raise RuntimeError('需要已完成独立验证的上下翻精 V5 试训')
    if read(pilot/'original.json')!=read(run/'original.json'):
        raise RuntimeError('试训与游戏 V3 基线不同')
    if cfg['offset']>=290000000:
        raise RuntimeError('V5.1 种子范围不足')
    parent=read(pilot/'candidate-0001.json')
    model=widen(parent)
    save_json(run/'initial51.json',model)
    shutil.copy2(pilot/'candidate-0001.json',run/'pilot.json')
    shutil.copy2(pilot/'finalist.json',run/'legacy.json')
    cfg.update(mode=MODE,version='5.1',source=str(pilot),seconds=57600,
               hands=1536,groups=256,block=min(64,6*cfg['workers']),plan=[list(part) for part in PLAN],
               params={key:sum((len(l['weight'][0])+1)*len(l['bias']) for l in model[key])
                       for key in ('routes','reader','win','discard')})


def initialize(run,state,cfg):
    state.update(student=read(run/'initial51.json'),best=[],streak=0,
                 archive={},pending=[],holdout={})
    state['stats'].update(generation=5.1,mode=MODE,lesson='basic',extraPairs=0,
        readerAudit=dict(n=0,brier=[0.]*3,rate=[0.]*3),rollback=0,partners={},
        paths={},lr={},seedBase=4000000000+cfg['offset'],reviewed=0,screened=0,validated=0)


def rates(s):
    fraction=min(1,s['elapsed']/(14*3600))
    decay=.25+.75*(1+math.cos(math.pi*fraction))/2
    return dict(routes=.00018*decay,reader=.00028*decay*(1.5 if s['lesson']=='defense' else 1))


def partner(state,run,cfg):
    s=state['stats']
    # V3 at ordinary speed, historical policies, and occasional self-play.
    pool=['V3','V3','V5','V3','V4','V3','self','best']
    if s['lesson']=='mixed':
        pool=['best','V5','self','V4','V3','self','best','V5']
    name=pool[(s['hands']//cfg['block'])%len(pool)]
    if name=='best':
        name=state['best'][0]['name'] if state['best'] else 'V5'
    if name=='V3':
        return name,state['champ']
    if name=='self':
        return name,state['student']
    return name,read(run/({'V5':'pilot','V4':'legacy'}.get(name,name)+'.json'))


def aggregate(total,groups):
    # Each seed contributes the mean over four rotations, not four independent samples.
    for mode,g in groups:
        if mode!=MODE or len(g)!=4:
            raise ValueError('Invalid fanjing rotation')
        x=sum(row[0] for row in g)/4
        for k,value in [('n',1),('sum',x),('ss',x*x)]:
            total[k]=total.get(k,0)+value
        for key,i in [('wins',1),('deals',2),('rewait',6),('retreat',7),('calls',8)]:
            total[key]=total.get(key,0)+sum(row[i] for row in g)


def report(total):
    n=total['n']
    mean=total['sum']/n
    se=math.sqrt(max(0,total['ss']-n*mean**2)/(n*(n-1)))
    return dict(hands=n*4,net=mean,se=se,**{k:total[k] for k in ('wins','deals','rewait','retreat','calls')})


def record(state,name,phase,metrics,decision):
    s=state['stats']
    row=dict(round=name,phase=phase,report={MODE:metrics},decision=decision,against='V3')
    state['history'].append(row)
    s['latest']=row
    print(row,flush=True)


def ranked(metrics):
    return metrics['net']-metrics['se']


def transition(state,cfg,run):
    """Called before every checkpoint, including at time expiry and on resume."""
    s=state['stats']
    lesson=stage(s['elapsed'])
    if lesson==s['lesson']:
        return
    if lesson=='done':
        if s['validated']>=1024:
            scores=report(state['holdout'])
            name=s['winner']
            if scores['net']>2*scores['se']:
                state['champ']=read(run/(name+'.json'))
                s['champion']=name
            record(state,name,'holdout',scores,'晋级' if s['champion']==name else '保留 V3')
        else:
            s['validationNote']='独立验证不足 1024 组，保留 V3'
        s['lesson']='done'
        return
    if lesson in ('screen','holdout'):
        if not state['archive']:
            # Always include the last student, even if the last review was interrupted.
            save_json(run/'last.json',state['student'])
            names=[r['name'] for r in state['best'][:3]]
            if s['phase']=='train' and s['position']==0 and names:
                last=f"candidate-{s['round']-1:04d}"
                if last not in names:
                    names.append(last)
            else:
                names.append('last')
            state['archive']={name:{} for name in names}
            state['games']=[]
        if lesson=='holdout':
            # An incomplete round-robin is excluded from selection.
            state['pending']=[]
            scores={name:report(t) for name,t in state['archive'].items() if t.get('n',0)>=2}
            s['winner']=max(scores,key=lambda k:ranked(scores[k])) if scores else next(iter(state['archive']))
            for name,metrics in scores.items():
                record(state,name,'screen',metrics,'进入独立验证' if name==s['winner'] else '未入选')
        s.update(phase=lesson,position=0,target=0,lr={})
    s['lesson']=lesson


def advance(state,cfg,run,torch,batch,train_block):
    s=state['stats']
    seed=s['seedBase']
    block=cfg['block']
    phase=s['phase']
    js=run/'training/strategy.js'
    if phase=='train':
        import time
        size=min(block,s['target']-s['position'])
        name,policy=partner(state,run,cfg)
        student=state['student']
        student['lesson']=s['lesson']
        first=seed+s['hands']
        if first+size>seed+3000000:
            raise RuntimeError('Training seed range exhausted')
        start=time.monotonic()
        data=batch(js,first,size,cfg['workers'],policy,student=student,mode=MODE)
        if len(data)!=size or any(m!=MODE for m,_ in data):
            raise ValueError('Unexpected training mode')
        s['simulation']+=time.monotonic()-start
        s['lr']=rates(s)
        torch.manual_seed(first)
        train_block(data,state,torch)
        s['hands']+=size
        s['position']+=size
        s['rate']=round(s['hands']/max(.001,s['simulation']),2)
        s['partners'][name]=s['partners'].get(name,0)+size
        if s['position']==s['target']:
            save_json(run/f"candidate-{s['round']:04d}.json",student)
            s.update(phase='arena',position=0,target=cfg['groups'])
        return

    size=min(block,s['target']-s['position']) if phase=='arena' else block
    if phase=='arena':
        first=seed+3000000+s['reviewed']
        model=state['student']
    elif phase=='screen':
        first=seed+5000000+s['screened']
        name=list(state['archive'])[len(state['pending'])]
        model=read(run/(name+'.json'))
    elif phase=='holdout':
        first=seed+7000000+s['validated']
        model=read(run/(s['winner']+'.json'))
    else:
        raise ValueError(phase)
    if max(s['reviewed'],s['screened'],s['validated'])+size>2000000:
        raise RuntimeError('Validation seed range exhausted')
    games=batch(js,first,size,cfg['workers'],model,test=True,opponent=state['champ'],mode=MODE)
    if len(games)!=size:
        raise ValueError('Missing games')
    s['arenaHands']+=4*size
    s['position']+=size
    if phase=='holdout':
        aggregate(state['holdout'],games)
        s['validated']+=size
        s['liveScore']=report(state['holdout'])
    elif phase=='screen':
        state['pending'].append(games)
        if len(state['pending'])==len(state['archive']):
            for total,rows in zip(state['archive'].values(),state['pending'],strict=True):
                aggregate(total,rows)
            s['screened']+=size
            state['pending']=[]
    else:
        state['games'].extend(games)
        s['reviewed']+=size
        if s['position']<s['target']:
            return
        total={}
        aggregate(total,state['games'])
        state['games']=[]
        scores=report(total)
        name=f"candidate-{s['round']:04d}"
        state['best'].append(dict(name=name,score=ranked(scores)))
        state['best']=sorted(state['best'],key=lambda r:-r['score'])[:3]
        state['streak']=state['streak']+1 if scores['net'] < -2*scores['se'] else 0
        decision='阶段评估'
        if state['streak']>=2:
            best=state['best'][0]
            source=best['name'] if best['score']>0 else 'initial51'
            state['student']=read(run/(source+'.json'))
            state['optim']={}
            s.pop('moments',None)
            state['streak']=0
            s['rollback']+=1
            decision='回退至 '+source
        record(state,name,'arena',scores,decision)
        s.update(phase='train',target=cfg['hands'],position=0,round=s['round']+1)
