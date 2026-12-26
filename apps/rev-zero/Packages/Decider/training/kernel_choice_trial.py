"""Trains on the kernel choice alone, to see what it can learn. It never writes the weights of the app.

usage: kernel_choice_trial.py <kernel rows> <work rows> <out folder>"""
import os,sys,time,random,torch,torch.nn.functional as F
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import data,kernel_choice as kernels
from evalset import *
from sentence_transformers import CrossEncoder
nk,nr,out=int(sys.argv[1]),int(sys.argv[2]),sys.argv[3]
torch.set_num_threads(4);torch.manual_seed(1)
m=CrossEncoder("cross-encoder/ettin-reranker-32m-v1",device="cpu");tok=m.tokenizer
rows=kernels.questions(nk)+data.rev(nr);random.Random(1).shuffle(rows)
def score(rows):
    P=[(q,o) for q,os,_ in rows for o in os]
    e=tok([p[0] for p in P],[p[1] for p in P],padding=True,truncation="only_first",max_length=256,return_tensors="pt")
    return torch.split(m(dict(e))["scores"].view(-1).float(),[len(r[1]) for r in rows])
hand=[kernels.row(w,k) for w,k in kernels.cases()];check=[kernels.row(w,k) for w,k in kernels.cases(kernels.SETS[1])]
work=[(Q+" "+c+" The person says: "+r,list(OPT.values()),"qsd".index(l)) for c,r,l in E]
def probs(rows):
    m.eval()
    with torch.no_grad(): r=[s.softmax(0).tolist() for i in range(0,len(rows),30) for s in score(rows[i:i+30])]
    m.train();return r
def right(rows): return sum(max(range(3),key=p.__getitem__)==r[2] for p,r in zip(probs(rows),rows))
print("start",right(hand),right(work),flush=True)
opt=torch.optim.AdamW(m.parameters(),lr=5e-5,weight_decay=.01);B=16;steps=len(rows)//B
sch=torch.optim.lr_scheduler.LambdaLR(opt,lambda s:min((s+1)/40,max(0,1-s/steps)));t=time.time()
for st in range(steps):
    b=rows[st*B:st*B+B]
    loss=sum(F.cross_entropy(s[None],torch.tensor([r[2]]),label_smoothing=.03) for r,s in zip(b,score(b)))/B
    loss.backward();torch.nn.utils.clip_grad_norm_(m.parameters(),1.);opt.step();sch.step();opt.zero_grad()
    if st%50==49: print(st+1,steps,round(loss.item(),3),round(time.time()-t),flush=True)
def sure(rows): d=[(0 if p[0]>=.8 and p[1]<.2 else 1 if p[1]>=.8 and p[0]<.2 else None,r[2]) for p,r in zip(probs(rows),rows)];return f"decided {sum(a is not None for a,_ in d)}, wrongly {sum(a is not None and a!=b for a,b in d)}"
print("hand",right(hand),"of",len(hand),sure(hand),"check",right(check),"of",len(check),sure(check),"work",right(work),"of",len(work))
for p,r in zip(probs(hand),hand):
    if max(p[:2])<.8 and r[2]<2 or max(range(3),key=p.__getitem__)!=r[2]: print(r[2],[round(x,2) for x in p],r[0][43:])
m.save_pretrained(out)
