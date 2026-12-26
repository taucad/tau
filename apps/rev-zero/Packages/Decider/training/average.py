"""The average of several runs in full precision, to train on from. usage: average.py <folder> <folder>... <out folder>"""
import sys,shutil,glob,os
from safetensors.torch import load_file,save_file
*src,out=sys.argv[1:];shutil.copytree(src[0],out)
for f in glob.glob(out+"/**/*.safetensors",recursive=True):
    ws=[load_file(os.path.join(s,os.path.relpath(f,out))) for s in src]
    save_file({k:(sum(w[k].float() for w in ws)/len(ws)).contiguous() for k in ws[0]},f,metadata={"format":"pt"})
