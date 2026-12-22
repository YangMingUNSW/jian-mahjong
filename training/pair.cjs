const {sample,arena,score,kongSample,adaptiveSample,forward} = require(process.argv[2]);
const {start,end,model,test,stress,opponent,student,mode:fixed} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
if (model) for (const [key,x,y] of model.checks ?? []) {
  if (Math.abs(score(model[key],x)-y)>1e-3) throw Error('Export mismatch');
}
for (const policy of [model,student]) for (const [key,x,y] of policy?.probes ?? []) {
  const out=forward(policy[key],x);
  if (out.length!==y.length || out.some((v,i)=>Math.abs(v-y[i])>1e-3)) throw Error('V4 export mismatch');
}
for (let i=start;i<end;i++) {
  const mode = fixed ?? (i%2 ? 'bojing' : 'fanjing');
  const result = student ? adaptiveSample(i,mode,model,student) : test ? arena(i,mode,model,opponent) : stress ? kongSample(i,mode,model) : sample(i,mode,model);
  console.log(JSON.stringify([mode,result]));
}
