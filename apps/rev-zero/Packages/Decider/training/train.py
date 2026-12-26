"""usage: train.py <base> <out> <epochs> <threads> <learning rate> <set>=<rows> …, with a set for each file here that has `questions`"""
import sys,time,random,importlib,numpy as np,torch,torch.nn.functional as F
from evalset import *;import data,adjust,errands
from sentence_transformers import CrossEncoder
name,out,ep,th,lr=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),float(sys.argv[5])
sets={k:int(n) for k,n in (x.split("=") for x in sys.argv[6:])};nr,npub=sets.pop("data"),sets.pop("public")
torch.set_num_threads(th);torch.manual_seed(1)
rows=data.rev(nr);pub=data.public(npub) if npub else [];random.Random(3).shuffle(pub);hold=pub[:300];rows=rows+pub[300:];held=data.rev(300)
for k,n in sets.items():rows+=importlib.import_module(k).questions(n)
m=CrossEncoder(name,device="cpu");net=m;tok=m.tokenizer
def score(rows):
    P=[(q,o) for q,os,_ in rows for o in os]
    e=tok([p[0] for p in P],[p[1] for p in P],padding=True,truncation="only_first",max_length=256,return_tensors="pt")
    s=net(dict(e))["scores"].view(-1).float();return torch.split(s,[len(r[1]) for r in rows])
def acc(rows):
    net.eval();h=[];
    with torch.no_grad():
        for i in range(0,len(rows),32):
            for r,s in zip(rows[i:i+32],score(rows[i:i+32])):h.append((s.argmax().item()==r[2],F.log_softmax(s,0)[r[2]].item()))
    net.train();h=np.array(h);return round(h[:,0].mean(),3),round(-h[:,1].mean(),3)
def choose(pairs):
    out=[None]*len(pairs);order=sorted(range(len(pairs)),key=lambda i:len(pairs[i][0]))
    with torch.no_grad():
        for i in range(0,len(order),16):
            for k,s in zip(order[i:i+16],score([(*pairs[k],0) for k in order[i:i+16]])):out[k]=s.softmax(0).tolist()
    return out
# Written by hand. The training text was improved by looking at the first ones only, and the last ones are not asked here.
FIRST={adjust:(5,3),errands:(4,2)}
def hand(show=False):
    net.eval();r=[]
    for k,(first,last) in FIRST.items():
        cs=k.cases();names=list(dict.fromkeys(c["model"] for c in cs));look,rest=names[:first],names[first:-last]
        r.append((k.__name__,k.measure(choose,[c for c in cs if c["model"] in look],show),k.measure(choose,[c for c in cs if c["model"] in rest])))
    net.train();return r
ev=[(Q+" "+c+" The person says: "+r,list(OPT.values()),"qsd".index(l)) for c,r,l in E]
print("params",sum(p.numel() for p in net.parameters()),"start",acc(ev),acc(hold) if hold else"",flush=True)
opt=torch.optim.AdamW(net.parameters(),lr=lr,weight_decay=.01)
B=16;steps=ep*len(rows)//B;sch=torch.optim.lr_scheduler.LambdaLR(opt,lambda s:min((s+1)/100,max(0,1-s/steps)))
t=time.time();st=0
for e in range(ep):
    random.shuffle(rows);chunks=[sorted(rows[i:i+B*20],key=lambda r:len(r[0])) for i in range(0,len(rows),B*20)]
    bs=[c[i:i+B] for c in chunks for i in range(0,len(c),B)]
    for b in bs:
        loss=sum(F.cross_entropy(s[None],torch.tensor([r[2]]),label_smoothing=.03) for r,s in zip(b,score(b)))/len(b)
        loss.backward();torch.nn.utils.clip_grad_norm_(net.parameters(),1.);opt.step();sch.step();opt.zero_grad();st+=1
        if st%200==0:print(st,steps,round(loss.item(),3),round(time.time()-t),"eval",acc(ev),hand() if st%2000==0 else "",flush=True)
m.save_pretrained(out);print(hand(True));print("done",name,"eval",acc(ev),"template",acc(held),"public",acc(hold) if hold else"",round(time.time()-t))
