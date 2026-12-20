const {sample,arena,score,kongSample} = require(process.argv[2]);
const {start,end,model,test,stress} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
if (model) for (const [key,x,y] of model.checks ?? []) {
  if (Math.abs(score(model[key],x)-y)>1e-3) throw Error('Export mismatch');
}
for (let i=start;i<end;i++) {
  const mode = i%2 ? 'bojing' : 'fanjing';
  const result = test ? arena(i,mode,model) : stress ? kongSample(i,mode,model) : sample(i,mode,model);
  console.log(JSON.stringify([mode,result]));
}
