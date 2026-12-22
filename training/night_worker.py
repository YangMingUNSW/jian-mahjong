"""Runs from the immutable per-run snapshot made by night.py."""
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
import html
import math
import os
import time
import subprocess
import traceback

from night import MODES, LABELS, exclusive, telemetry, limit, now
from train import atomic, read, save_json
import fanjing51

RUN = Path(__file__).resolve().parents[1]
JS = RUN/'training/strategy.js'
CHECKPOINT = RUN/'checkpoint.pt'


def summarize(games,modes=MODES):
    # Treat the four rotations as one independent observation.
    result = {}
    for mode in modes:
        groups = [g for m,g in games if m==mode]
        means = [sum(x[0] for x in g)/4 for g in groups]
        n = len(means)
        avg = sum(means)/n
        se = math.sqrt(sum((m-avg)**2 for m in means)/(n*(n-1)))
        result[mode] = dict(hands=4*n, net=avg, se=se,
            wins=sum(x[1] for g in groups for x in g),
            deals=sum(x[2] for g in groups for x in g),
            **{key:sum(x[i] for g in groups for x in g if len(x)>i)
               for i,key in enumerate(['rewait','retreat','calls'],6)})
    return result


def passes(report, margin):
    # Equal weight per mode; reject regressions even if one mode dominates.
    if len(report)==1:
        score=next(iter(report.values()))
        return score['net']>margin*score['se']
    a,b = (report[m] for m in MODES)
    return (min(a['net'],b['net'])>=0 and
            a['net']+b['net'] > margin*math.hypot(a['se'],b['se']))


def dashboard(state,history):
    s=state
    modes=[s['mode']] if s.get('mode') else MODES
    headings=''.join('<th>'+('上下翻精' if m=='fanjing' else '博精')+'</th>' for m in modes)
    diagnostics=''
    heading='小规模验证' if s['test'] else '通宵训练'
    progress=f"本阶段 {s['position']} / {s['target']} {'局' if s['phase']=='train' else '组'}"
    extra=''
    if s.get('generation')==5.1:
        heading='V5.1 上下翻精 · '+fanjing51.LABELS.get(s['lesson'],'完成')
        if s['phase'] in ('screen','holdout'):
            progress=f"同牌筛选各 {s['screened']} 组　独立验证 {s['validated']} 组"
        extra=f"额外分支对照 {s['extraPairs']:,}　回退 {s['rollback']} 次　"
        if s.get('liveScore'):
            score=s['liveScore']
            extra+=f"独立验证 {score['net']:+.3f} ± {score['se']:.3f}"
        elif s['lr']:
            extra+=f"策略学习率 {s['lr']['routes']:.6f}　读牌学习率 {s['lr']['reader']:.6f}"
        extra+=s.get('validationNote','')+'<br>'
    if s.get('readerAudit',{}).get('n'):
        audit=s['readerAudit']
        diagnostics='<h2>读牌误差</h2><small>每批先预测再训练，Brier 分数越低越好。对照采用全部样本的平均发生率。</small>'
        diagnostics+='<table><tr><th>预测</th><th>原始</th><th>校准</th><th>对照</th></tr>'
        for i,name in enumerate(('听牌','进张','可接炮')):
            diagnostics+='<tr><td>'+name+'</td>'+''.join(f'<td>{audit[k][i]:.5f}</td>' for k in ('brier','calibratedBrier','constantBrier'))+'</tr>'
        diagnostics+='</table>'
        if s.get('pairedGain'):
            diagnostics+='<h2>同牌对照</h2><small>完整模型减去关闭对应能力后的局均净分，正值有利于完整模型。</small>'
            for k,name in [('reader','读牌'),('rewait','改口与退听')]:
                v=s['pairedGain'][k]
                diagnostics+=f"<div>{name}　{v['net']:+.3f} ± {v['se']:.3f}</div>"
    rows=[]
    for r in reversed(history[-30:]):
        values=[r['report'][m] for m in modes]
        rows.append('<tr><td>'+str(r['round'])+'</td><td>'+LABELS[r['phase']]+'</td>'+
            ''.join(f"<td>{v['net']:+.3f} ± {v['se']:.3f}<br>胡 {v['wins']/v['hands']:.1%} · 放炮 {v['deals']/v['hands']:.1%}<br>改口 {v['rewait']} · 退听 {v['retreat']} · 响应变化 {v['calls']}</td>" for v in values)+
            '<td>'+r['decision']+'</td></tr>')
    return f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="refresh" content="15"><title>吉安麻将 · 通宵训练</title>
<style>body{{color:#f3ead1;background:#092622;font:16px/1.7 system-ui;margin:5vh auto;padding:0 4%;max-width:960px}}
b,h1{{color:#ffd78b}} table{{width:100%;border-collapse:collapse;text-align:left}}
td,th{{padding:.65em;border-bottom:1px solid #ffffff30}}progress{{width:100%;accent-color:#efbb68}}
section{{padding:16px 24px;background:#123832;border-radius:14px}}small{{color:#accec4}}</style>
<h1>吉安麻将 · {heading}</h1>
<section><b>{s['status']}　{LABELS[s['phase']]} · 第 {s['round']} 轮</b>　{html.escape(s.get('reason',''))}
<progress max="{s['budget']}" value="{s['elapsed']}"></progress>
已用 {s['elapsed']/3600:.2f} / {s['budget']/3600:.2f} 小时　预计结束 {s['eta']}<br>
训练 {s['hands']:,} 局　决策样本 {s['samples']:,}　评测 {s['arenaHands']:,} 局　冠军 {s['champion']}<br>
V{s['generation']} 读牌样本 {s['readerSamples']:,}　对照改口 {s['explore'].get('rewait',0)}　退听 {s['explore'].get('retreat',0)}　刻子路线变化 {s['explore'].get('triples',0)}<br>
{extra}{progress}　采样 {s['rate']:.1f} 局/秒<br>
显卡 {s['temp']} °C　峰值 {s['peak']} °C　整卡占用 {s['gpuPct']}%　显存 {s['gpuMiB']:.0f} MiB　磁盘剩余 {s['freeGiB']} GiB<br>
<small>上次写入 {s['updated']}　每 15 秒刷新，按批次更新。若时间长时间不变，请检查 night:status。</small></section>
<h2>挑战冠军</h2><small>每轮轮换四座。数字为局均净分 ± 标准误。正分有利于候选模型。</small>
<table><tr><th>轮次</th><th>阶段</th>{headings}<th>结果</th></tr>{''.join(rows)}</table>{diagnostics}</html>"""


def calibrate(model,stats,p,y):
    """Measure out-of-sample error first. Fit a bounded affine correction for the NEXT block."""
    audit=stats['readerAudit']
    n=audit['n']
    gain,bias=model.get('calibration',[[1.]*3,[0.]*3])
    adjusted=(p*p.new_tensor(gain)+p.new_tensor(bias)).clamp(0,1)
    for key,values in [('brier',stats['readerBrier']), ('rate',stats['readerRates']),
                       ('calibratedBrier',((adjusted-y)**2).mean(0).tolist())]:
        audit[key]=[(prev*n+v*len(y))/(n+len(y))
                    for prev,v in zip(audit.get(key,[0.]*3),values,strict=True)]
    audit['n']+=len(y)
    audit['constantBrier']=[v*(1-v) for v in audit['rate']]
    # Track recent moments separately from the cumulative report as the reader evolves.
    history=min(16000,n)
    moments=[p.mean(0),y.mean(0),(p*p).mean(0),(p*y).mean(0)]
    memory=stats.get('moments',[[0.]*3 for _ in moments])
    stats['moments']=[[(old*history+val*len(y))/(history+len(y))
                       for old,val in zip(row,v.tolist(),strict=True)]
                      for row,v in zip(memory,moments,strict=True)]
    gain,bias=[],[]
    for mp,my,pp,py in zip(*stats['moments'],strict=True):
        slope=max(0.,min(1.,(py-mp*my)/(max(0.,pp-mp*mp)+.00001)))
        gain.append(slope)
        bias.append(my-slope*mp)
    model['calibration']=[gain,bias]


def make_net(nn,key,width,model):
    widths=(fanjing51.WIDTHS[key] if model.get('generation')==5.1 else
            (width,64,32,1) if key=='routes' else (width,24,3))
    if width!=widths[0]:
        raise ValueError(f'{key} input size {width}, expected {widths[0]}')
    layers=[]
    for n,m in zip(widths,widths[1:]):
        if layers:
            layers.append(nn.ReLU())
        layers.append(nn.Linear(n,m))
    net=nn.Sequential(*layers)
    import torch
    with torch.no_grad():
        if key in model:
            for layer,weights in zip(net[::2],model[key],strict=True):
                layer.weight.copy_(torch.tensor(weights['weight']))
                layer.bias.copy_(torch.tensor(weights['bias']))
        elif key=='routes':
            net[-1].weight.mul_(.05)
            net[-1].bias.zero_()
    return net


def train_block(data, state, torch):
    # V3 stays frozen. Learn a pairwise action value and a separate public-information reader.
    nn=torch.nn
    model=state['student']
    pairs=[r for _,group in data for r in group]
    reads=[item for r in pairs for item in r[3]]
    s=state['stats']
    extended=model.get('generation')==5.1
    v5=extended or model.get('generation')==5
    model.update(generation=model['generation'] if v5 else 4,probes=[])
    if extended:
        s['paths']=dict(Counter(s['paths'])+Counter(str(r[9]) for r in pairs))
    if v5:
        s['extraPairs']+=sum(r[9]-1 for r in pairs)
    for key,rows in [('routes',pairs),('reader',reads)]:
        if not rows:
            continue
        width=len(rows[0][0])
        if key=='routes':
            x=torch.tensor([r[:2] for r in rows],device='cuda',dtype=torch.float32)
            y=torch.tensor([r[2]/20 for r in rows],device='cuda',dtype=torch.float32)
        else:
            x=torch.tensor([r[0] for r in rows],device='cuda',dtype=torch.float32)
            y=torch.tensor([r[1] for r in rows],device='cuda',dtype=torch.float32)
        net=make_net(nn,key,width,model).to('cuda')
        lr=s['lr'][key] if extended else .0002 if v5 else .0015
        opt=torch.optim.AdamW(net.parameters(),lr=lr)
        if key in state['optim']:
            opt.load_state_dict(state['optim'][key])
            for group in opt.param_groups:
                group['lr']=lr
        if key=='reader' and key in model:
            # Evaluate on the new block BEFORE learning its hidden-hand labels.
            with torch.no_grad():
                s['readerBrier']=((net(x).sigmoid()-y)**2).mean(0).tolist()
                s['readerRates']=y.mean(0).tolist()
                if v5:
                    calibrate(model,s,net(x).sigmoid(),y)
        for _ in range(2 if v5 else 4):
            for idx in torch.randperm(len(rows),device='cuda').split(256):
                pred=net(x[idx])
                if key=='routes':
                    loss=(pred[:,1,0]-pred[:,0,0]-y[idx]).square().mean()
                else:
                    loss=nn.functional.binary_cross_entropy_with_logits(pred,y[idx])
                opt.zero_grad()
                loss.backward()
                nn.utils.clip_grad_norm_(net.parameters(),10,error_if_nonfinite=True)
                opt.step()
        state['optim'][key]=opt.state_dict()
        model[key]=[dict(weight=l.weight.tolist(),bias=l.bias.tolist()) for l in net[::2]]
        with torch.no_grad():
            probes=x.reshape(-1,width)[:4]
            model['probes'].extend([key,a,b] for a,b in zip(probes.tolist(),net(probes).tolist()))
    s['samples']+=len(pairs)
    s['readerSamples']+=len(reads)
    s['explore']=dict(Counter(s['explore'])+Counter(r[6] for r in pairs))
    s['jing']=dict(Counter(s['jing'])+Counter(v for r in pairs for v in r[4:6] if v))


def v5_student(parent,mode):
    if parent.get('generation')!=4 or mode not in MODES:
        raise ValueError('Expected V4 finalist and one mode')
    # New inputs initially make zero contribution. Preserve the V4 output and
    # extend its cross-runtime probes so width mistakes fail before sampling.
    for row in parent['routes'][0]['weight']:
        row.extend([0.]*7)
    for key,x,_ in parent['probes']:
        if key=='routes':
            x.extend([0.]*7)
    parent.update(mode=mode,generation=5)
    return parent


def stream(cfg,phase):
    if not cfg.get('mode'):
        if phase=='train':
            return 50000000 if cfg['test'] else 100000000+cfg['offset']
        return 60000000 if cfg['test'] else 2000000000+cfg['offset']
    index=2*MODES.index(cfg['mode'])+int(phase!='train')
    return (3200000000 if cfg['pilot'] else 3600000000)+100000000*index+cfg['offset']


def paired_gain(games,control):
    # Same deals, same seat rotations. One paired difference per deal.
    diffs=[sum(x[0]-y[0] for x,y in zip(g,h,strict=True))/4
           for (m,g),(k,h) in zip(games,control,strict=True) if m==k and len(g)==4]
    if len(diffs)!=len(games) or len(diffs)<2:
        raise ValueError('Missing paired games')
    avg=sum(diffs)/len(diffs)
    return dict(net=avg,se=math.sqrt(sum((v-avg)**2 for v in diffs)/(len(diffs)*(len(diffs)-1))),
                changedGroups=sum(v!=0 for v in diffs))


def advance(state,cfg,torch,batch):
    s=state['stats']
    phase=s['phase']
    opts={'mode':cfg['mode']} if cfg.get('mode') else {}
    size=min(cfg['block'],s['target']-s['position'])
    if phase=='train':
        seed=stream(cfg,phase)+s['hands']
        start=time.monotonic()
        data=batch(JS,seed,size,cfg['workers'],state['champ'],student=state['student'],**opts)
        s['simulation']+=time.monotonic()-start
        torch.manual_seed(seed)
        train_block(data,state,torch)
        s['hands']+=size
        s['rate']=round(s['hands']/s['simulation'],2)
    else:
        seed=stream(cfg,phase)+s['arenaHands']//4
        games=batch(JS,seed,size,cfg['workers'],state['student'],test=True,opponent=state['champ'],**opts)
        if cfg.get('pilot'):
            for variant in ('reader','rewait'):
                control=dict(state['student'],ablation=variant)
                sample=batch(JS,seed,size,cfg['workers'],control,test=True,opponent=state['champ'],**opts)
                state['controls'][variant].extend(sample)
                s['controlHands']+=4*size
        s['arenaHands']+=size*4
        state['games'].extend(games)
    s['position']+=size
    if s['position']<s['target']:
        return
    s['position']=0
    if phase=='train':
        save_json(RUN/f"candidate-{s['round']:04d}.json",state['student'])
        s.update(phase='arena',target=cfg['groups'])
        return
    report=summarize(state['games'],[cfg['mode']] if opts else MODES)
    if cfg.get('pilot'):
        s['pairedGain']={k:paired_gain(state['games'],v) for k,v in state['controls'].items()}
    state['games']=[]
    accept=passes(report,1 if phase=='arena' else 2)
    decision=('进入复测' if phase=='arena' else '晋级') if accept else '保留冠军'
    record=dict(round=s['round'],phase=phase,report=report,decision=decision,against=s['champion'])
    if cfg.get('pilot'):
        record.update(decision='试训完成，不晋级',pairedGain=s['pairedGain'])
        accept=False
    state['history'].append(record)
    s['latest']=record
    print(now(),record,flush=True)
    if accept and phase=='arena':
        s.update(phase='confirm',target=cfg['groups']*2)
        return
    if accept:
        import copy
        state['champ']=copy.deepcopy(state['student'])
        s['champion']=f"candidate-{s['round']:04d}"
    s.update(phase='train',target=cfg['hands'],round=s['round']+1)


def run(cfg):
    import torch
    import copy
    from improve import batch
    torch.set_num_threads(1)
    if CHECKPOINT.exists():
        state=torch.load(CHECKPOINT,map_location='cpu',weights_only=True)
    else:
        initial=read(RUN/'original.json')
        stats=dict(test=cfg['test'],budget=cfg['seconds'],elapsed=0,round=1,phase='train',
                   hands=0,samples=0,arenaHands=0,position=0,target=cfg['hands'],simulation=0,
                   champion='V3',peak=0,rate=0,jing={},readerSamples=0,explore={},generation=4)
        state=dict(stats=stats,champ=initial,student=copy.deepcopy(initial),optim={},history=[],games=[])
        if cfg.get('version')=='5.1':
            fanjing51.initialize(RUN,state,cfg)
        elif cfg.get('mode'):
            champ=read(RUN/'baseline.json')
            student=v5_student(read(RUN/'finalist.json'),cfg['mode'])
            stats.update(generation=5,mode=cfg['mode'],parent=cfg['parent'],extraPairs=0,
                         champion='V3' if cfg['baseline']=='V3' else f"V4-{cfg['baseline']}",
                         controlHands=0,readerAudit=dict(n=0,brier=[0.]*3,rate=[0.]*3))
            state.update(champ=champ,student=student,controls=dict(reader=[],rewait=[]))
    s=state['stats']
    previous=s['elapsed']
    begin=time.monotonic()
    s.update(pid=os.getpid(),started=cfg['started'],device=torch.cuda.get_device_name(0))
    print(now(),'worker',s['pid'],s['device'],cfg,flush=True)
    while True:
        # Don't lose the completed block on a transient driver query error.
        try:
            s.update(telemetry(RUN))
            reason=limit(s)
        except (OSError,ValueError,subprocess.SubprocessError) as exc:
            s.update(temp=0, gpuPct=0, gpuMiB=0, freeGiB=0)
            reason=f'无法获取设备状态，暂停等待检查 ({type(exc).__name__})'
        s['elapsed']=round(previous+time.monotonic()-begin,2)
        if cfg.get('version')=='5.1':
            fanjing51.transition(state,cfg,RUN)
        left=s['budget']-s['elapsed']
        status='running'
        if left<=0 or (cfg['test'] and s['round']>(1 if cfg.get('pilot') else 2)):
            status='done'
        elif reason or (RUN/'pause').exists():
            status='paused'
            reason=reason or '按请求暂停'
        if max(s['hands'],s['arenaHands']//4)>=9990000:
            status,reason='done','已用完本任务种子范围'
        eta=(datetime.now()+timedelta(seconds=left)).strftime('%m-%d %H:%M') if status=='running' else '—'
        s.update(updated=now(),status=status,reason=reason,eta=eta,peak=max(s['peak'],s['temp']))
        atomic(CHECKPOINT,lambda tmp:torch.save(state,tmp))
        save_json(RUN/'champion.json',state['champ'])
        save_json(RUN/'history.json',state['history'])
        atomic(RUN/'monitor.html',lambda tmp:tmp.write_text(dashboard(s,state['history']),encoding='utf8'))
        save_json(RUN/'status.json',s)
        print(now(),status,s['phase'],s['round'],s['position'],s['hands'],s['arenaHands'],s['temp'],flush=True)
        if status!='running':
            break
        if cfg.get('version')=='5.1':
            fanjing51.advance(state,cfg,RUN,torch,batch,train_block)
        else:
            advance(state,cfg,torch,batch)


if __name__=='__main__':
    with exclusive(RUN.parent):
        try:
            run(read(RUN/'config.json'))
        except Exception as exc:
            traceback.print_exc()
            s=read(RUN/'status.json')
            s.update(status='error',reason=str(exc)[:320],updated=now())
            save_json(RUN/'status.json',s)
            if 'eta' in s:
                s['eta']='—'
                (RUN/'monitor.html').write_text(dashboard(s,read(RUN/'history.json')),encoding='utf8')
            raise
