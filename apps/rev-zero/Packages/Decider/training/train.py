import sys,time,random,json,numpy as np,torch,torch.nn.functional as F
from evalset import *;import data,adjust,commands,kernel_choice
from sentence_transformers import CrossEncoder
name,out,nr,npub,na,nc,nk,ep,th,lr=sys.argv[1],sys.argv[2],*map(int,sys.argv[3:10]),float(sys.argv[10])
torch.set_num_threads(th);torch.manual_seed(1)
rows=data.rev(nr);pub=data.public(npub) if npub else [];random.Random(3).shuffle(pub);hold=pub[:300];rows=rows+pub[300:];held=data.rev(300);rows+=adjust.questions(na)+commands.questions(nc)+kernel_choice.questions(nk)
m=CrossEncoder(name,device="cpu");net=m;tok=m.tokenizer
def score(rows):
    P=[(q,o) for q,os,_ in rows for o in os]
    e=tok([p[0] for p in P],[p[1] for p in P],padding=True,truncation="only_first",max_length=256,return_tensors="pt")
    # Half precision is twice as fast where the processor has instructions for it, and as good.
    with torch.autocast("cpu",torch.bfloat16,enabled=torch.cpu._is_avx512_bf16_supported()): s=net(dict(e))["scores"]
    s=s.view(-1).float();return torch.split(s,[len(r[1]) for r in rows])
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
# Written by hand. The training text was improved by looking at the first five models only.
cs=adjust.cases();look=[c for c in cs if c["model"] in ("mug","shelf bracket","plant pot","name sign","gear")];rest=[c for c in cs if c not in look]
def adj(show=False):
    net.eval();r=(adjust.measure(choose,look,show),adjust.measure(choose,rest));net.train();return r
asked=commands.cases()
def com(show=False):
    net.eval();r=commands.measure(choose,asked,show);net.train();return r
def ker():
    net.eval();r=[kernel_choice.measure(choose,path) for path in kernel_choice.SETS];net.train();return r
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
        if st%300==0:m.save_pretrained(f"{out}-{st}")
        if st%100==0:print(st,steps,round(loss.item(),3),round(time.time()-t),"eval",acc(ev),(adj(),com(),ker()) if st%300==0 else "",flush=True)
m.save_pretrained(out);print(adj(True));print(com(True));print(ker());print("done",name,"eval",acc(ev),"template",acc(held),"public",acc(hold) if hold else"",round(time.time()-t))
