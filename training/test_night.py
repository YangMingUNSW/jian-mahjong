import unittest
from night import limit
from night_worker import advance, summarize, passes, stream, paired_gain, calibrate
from select_v4 import rank


class OvernightTest(unittest.TestCase):
    def test_rotations(self):
        rows = [('fanjing', [[v,0,0] for v in values])
                for values in ([20, -10, -10, 0], [8, -3, 0, 3])]
        report = summarize(rows+[('bojing',g) for _,g in rows])
        self.assertEqual(report['fanjing']['se'],1)
        self.assertEqual(report['bojing']['net'],1)
        self.assertFalse(passes(report,2))

    def test_guards(self):
        self.assertTrue(limit(dict(temp=82,freeGiB=20)))
        self.assertTrue(limit(dict(temp=55,freeGiB=3)))
        self.assertFalse(limit(dict(temp=65,freeGiB=40)))

    def test_challenge(self):
        for result in ['better','regression','draw']:
            student={'win':[2]}
            stats=dict(phase='arena',position=0,target=4,arenaHands=0,champion='V3',round=1)
            state=dict(stats=stats,champ={'win':[1]},student=student,games=[],history=[])
            cfg=dict(test=False,offset=0,workers=1,hands=64,groups=4,block=4)
            seeds=[]
            def simulated(js,seed,size,workers,model,test,opponent):
                self.assertEqual(model,student)
                self.assertEqual(opponent,{'win':[1]})
                self.assertTrue(test)
                seeds.extend(range(seed,seed+size))
                def score(i):
                    if stats['phase']=='arena' or result=='better':
                        return 1
                    if result=='draw':
                        return 0
                    return -1 if i%2 else 10
                return [('bojing' if i%2 else 'fanjing',[[score(i),0,0]]*4) for i in range(size)]
            advance(state,cfg,None,simulated)
            self.assertEqual(stats['phase'],'confirm')
            self.assertEqual(stats['champion'],'V3')
            for _ in range(2):
                advance(state,cfg,None,simulated)
            self.assertEqual(len(set(seeds)),12)
            self.assertEqual(stats['arenaHands'],48)
            self.assertEqual(stats['champion'],'candidate-0001' if result=='better' else 'V3')
            student['win'][0]=3
            self.assertEqual(state['champ']['win'][0],2 if result=='better' else 1)

    def test_separate_streams(self):
        streams=set()
        for pilot in (False,True):
            for mode in ('fanjing','bojing'):
                for offset in (0,10000000):
                    for phase in ('train','arena'):
                        cfg=dict(mode=mode,pilot=pilot,offset=offset)
                        stream_id=stream(cfg,phase)
                        self.assertNotIn(stream_id,streams)
                        self.assertLess(stream_id+9999999,2**32)
                        streams.add(stream_id)

    def test_specialist_and_paired_scores(self):
        groups=[('bojing',[[v,0,0]]*4) for v in (10,12)]
        report=summarize(groups,['bojing'])
        self.assertTrue(passes(report,2))
        self.assertEqual(paired_gain(groups,groups)['se'],0)
        self.assertEqual(paired_gain(groups,groups[::-1])['se'],2)
        with self.assertRaises(ValueError):
            paired_gain(groups,[('fanjing',g) for _,g in groups])
        report['bojing']['net']=2
        self.assertFalse(passes(report,2))

    def test_v4_screen(self):
        history=[dict(phase=phase,round=i,report={'bojing':dict(hands=512,net=net,se=err)})
                 for phase,i,net,err in [('arena',1,5,4),('arena',2,4,1),('confirm',1,7,2)]]
        self.assertEqual([r['round'] for r in rank(history,'bojing')],[2,1])

    def test_reader_calibration_is_out_of_sample(self):
        import torch
        model={}
        stats=dict(readerAudit=dict(n=0,brier=[0.]*3,rate=[0.]*3),readerBrier=[1.]*3,readerRates=[0.]*3)
        p=torch.ones((50,3))
        calibrate(model,stats,p,torch.zeros_like(p))
        self.assertEqual(stats['readerAudit']['calibratedBrier'],[1.]*3)
        self.assertEqual(model['calibration'][0],[0.]*3)
        calibrate(model,stats,p,torch.zeros_like(p))
        self.assertEqual(stats['readerAudit']['calibratedBrier'],[.5]*3)


if __name__=='__main__':
    unittest.main()
