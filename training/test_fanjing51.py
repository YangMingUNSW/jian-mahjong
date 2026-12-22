"""No live worker or optimizer steps. Simulate the schedule and checkpoint boundaries."""
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

import fanjing51 as plan
from train import save_json, read


class PlanTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.run=Path(self.temp.name)
        self.cfg=dict(block=4,offset=0,hands=4,groups=4)
        for name in ('initial51','legacy','pilot'):
            save_json(self.run/(name+'.json'),dict(mode='fanjing',name=name))
        self.state=dict(stats=dict(phase='train',elapsed=0,position=0,hands=0,simulation=0,
                                    round=1,arenaHands=0,target=4,champion='V3'),
                        champ={'name':'V3'},games=[],history=[],optim={})
        plan.initialize(self.run,self.state,self.cfg)
        self.calls=[]

    def clock(self,h):
        self.state['stats']['elapsed']=h*3600
        plan.transition(self.state,self.cfg,self.run)

    def step(self,score=1):
        def fake(js,seed,size,workers,model,mode,**kw):
            self.assertEqual(mode,'fanjing')
            self.calls.append(seed)
            if 'student' in kw:
                return [(mode,[])]*size
            return [(mode,[[score]+[0]*8 for _ in range(4)])]*size
        self.cfg['workers']=1
        plan.advance(self.state,self.cfg,self.run,Mock(),fake,lambda *args:None)

    def test_no_pilot_on_new_machine(self):
        with self.assertRaisesRegex(RuntimeError, 'training/README'):
            plan.configure(self.run,self.cfg,self.run)
        with self.assertRaisesRegex(RuntimeError, 'V5'):
            plan.configure(self.run,self.cfg,self.run,self.run/'missing')

    def test_schedule(self):
        for h,expected in [(0,'basic'),(4.999,'basic'),(5,'pivot'),(9,'defense'),(12,'mixed'),
                           (14,'screen'),(14.75,'holdout'),(16,'done')]:
            self.assertEqual(plan.stage(h*3600),expected)
        self.clock(0)
        first=plan.rates(self.state['stats'])
        self.clock(13.99)
        self.assertLess(plan.rates(self.state['stats'])['routes'],first['routes'])
        self.clock(14)
        self.clock(14.75)
        self.clock(16)
        self.assertEqual(self.state['stats']['champion'],'V3')
        self.assertIn('validationNote',self.state['stats'])

    def test_same_deals_resume_and_untouched_test(self):
        import torch
        self.step()
        self.step()
        self.clock(5)
        self.step()
        self.clock(14)
        self.step(1)
        stream=io.BytesIO()
        torch.save(self.state,stream)
        stream.seek(0)
        self.state=torch.load(stream,map_location='cpu',weights_only=True)
        self.step(2)
        self.assertEqual(self.calls[-1],self.calls[-2])
        self.step(99)  # partial sweep must not bias the winner
        self.assertEqual(self.state['stats']['screened'],4)
        self.clock(14.75)
        self.assertEqual(self.state['stats']['winner'],'last')
        self.cfg['block']=1024
        self.step(2)
        self.assertEqual(self.calls[-1],4007000000)
        self.assertEqual(self.state['stats']['champion'],'V3')
        self.clock(16)
        self.assertEqual(self.state['stats']['champion'],'last')
        self.assertEqual(self.state['champ'],read(self.run/'last.json'))

    def test_two_losses_and_no_promotion_on_loss(self):
        for _ in range(2):
            self.step()
            self.step(-1)
        self.assertEqual(self.state['stats']['rollback'],1)
        self.assertEqual(self.state['student'],read(self.run/'initial51.json'))
        self.clock(14)
        self.clock(14.75)
        self.cfg['block']=1024
        self.step(-1)
        self.clock(16)
        self.assertEqual(self.state['stats']['champion'],'V3')

    def test_mode_and_source_guards(self):
        with self.assertRaises(ValueError):
            plan.aggregate({},[('bojing',[[0]*9]*4)])
        with self.assertRaises(ValueError):
            plan.widen(dict(mode='bojing',generation=5))


if __name__=='__main__':
    unittest.main()
