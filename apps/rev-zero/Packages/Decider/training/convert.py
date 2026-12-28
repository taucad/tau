"""PyTorch cross-encoder to one quantised MLX file with its tokenizer inside. usage: convert.py <folder>[,<folder>...] <out.safetensors> <bits>
Several folders are runs from the same start, and their weights are averaged."""
import sys,json,numpy as np,mlx.core as mx
from safetensors import safe_open
src,out,bits=sys.argv[1],sys.argv[2],int(sys.argv[3])
srcs=src.split(",");src=srcs[0];w={}
for f,p in (("model","") ,("2_Dense/model","head.dense."),("3_LayerNorm/model","head.norm."),("4_Dense/model","head.out.")):
    for one in srcs:
        with safe_open(f"{one}/{f}.safetensors","np") as s:
            for k in s.keys():
                n=k.replace("model.","",1) if p=="" else p+k.split(".")[-1]
                w[n]=w.get(n,0)+s.get_tensor(k).astype(np.float32)/len(srcs)
a={}
for k,v in w.items():
    x=mx.array(v.astype(np.float32));n=k.removesuffix(".weight")
    if x.ndim==2 and min(x.shape)>1:
        q,s,b=mx.quantize(x,group_size=64,bits=bits);a[n+".weight"],a[n+".scales"],a[n+".biases"]=q,s.astype(mx.float16),b.astype(mx.float16)
    else: a[k]=x.astype(mx.float16)
t=json.load(open(f"{src}/tokenizer.json"))["model"];V=t["vocab"]
bs=list(range(33,127))+list(range(161,173))+list(range(174,256));cs=bs[:];n=0
for b in range(256):
    if b not in bs: bs.append(b);cs.append(256+n);n+=1
m={b:chr(c) for b,c in zip(bs,cs)}
a["tokenizer.bytes"]=mx.array([V.get(m[i],50280) for i in range(256)],mx.uint16)
P=[p if isinstance(p,list) else p.split(" ") for p in t["merges"]]
a["tokenizer.merges"]=mx.array([[V[x],V[y],V[x+y]] for x,y in P],mx.uint16)
mx.save_safetensors(out,a,metadata={"bits":str(bits)});import os;print(out,os.path.getsize(out)/1e6,"MB")
