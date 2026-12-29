// Answers one question: does MuJoCo work here?
#include <math.h>
#include <setjmp.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <mujoco/mujoco.h>
static jmp_buf out; static char said[1024];
static void caught(const char* m){ snprintf(said,sizeof said,"%s",m); longjmp(out,1); }
static double now(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec+t.tv_nsec*1e-9; }
static mjModel* load(const char* x){
  char e[1000]=""; mjVFS v; mj_defaultVFS(&v);
  mj_addBufferVFS(&v,"m.xml",x,(int)strlen(x));
  mjModel* m=mj_loadXML("m.xml",&v,e,sizeof e); mj_deleteVFS(&v);
  if(!m) printf("  refused: %s\n",e);
  return m;
}
static const char* finger="<mujoco><option timestep='0.002' integrator='discrete'/><worldbody>"
"<site name='a0' pos='-0.03 0 -0.008'/><site name='a1' pos='-0.005 0 -0.008'/>"
"<body><joint axis='0 1 0' range='-5 95' limited='true' damping='0.002' stiffness='0.02'/><geom type='capsule' fromto='0 0 0 0.045 0 0' size='0.008' density='1100'/><site name='b0' pos='0.01 0 -0.009'/><site name='b1' pos='0.038 0 -0.009'/>"
"<body pos='0.045 0 0'><joint axis='0 1 0' range='0 100' limited='true' damping='0.001' stiffness='0.015'/><geom type='capsule' fromto='0 0 0 0.027 0 0' size='0.007' density='1100'/><site name='c0' pos='0.007 0 -0.008'/><site name='c1' pos='0.021 0 -0.008'/>"
"<body pos='0.027 0 0'><joint axis='0 1 0' range='0 80' limited='true' damping='0.0005' stiffness='0.01'/><geom type='capsule' fromto='0 0 0 0.02 0 0' size='0.006' density='1100'/><site name='d0' pos='0.006 0 -0.007'/></body></body></body>"
"</worldbody><tendon><spatial name='t'><site site='a0'/><site site='a1'/><site site='b0'/><site site='b1'/><site site='c0'/><site site='c1'/><site site='d0'/></spatial></tendon>"
"<actuator><motor tendon='t' gear='-1' ctrlrange='0 60'/></actuator></mujoco>";
static const char* spring="<mujoco><option timestep='0.001' gravity='0 0 0' integrator='discrete'/><worldbody><body><joint type='slide' axis='0 0 1' stiffness='500' springyield='0.01' damping='2'/><geom size='0.01' mass='0.05'/></body></worldbody></mujoco>";
static const char* block="<mujoco><option timestep='0.001' integrator='discrete' solver='CG' iterations='100'/><size memory='200M'/><default><geom solref='0.004 1'/></default><worldbody>"
"<geom type='plane' size='1 1 .1'/><body pos='0 0 .0472'><joint name='z' type='slide' axis='0 0 1'/><geom type='box' size='.06 .06 .005' mass='0.5'/></body>"
"<flexcomp name='k' type='grid' count='5 5 5' cellcount='2 2 2' spacing='.01 .01 .01' pos='0 0 .0205' dim='3' radius='.0005' mass='.08' dof='quadratic'><contact selfcollide='none' condim='3' solref='0.004 1'/><edge equality='false'/><elasticity young='2e6' poisson='.4' damping='.005' yield='0.01'/></flexcomp>"
"</worldbody><actuator><position joint='z' kp='200000' kv='2000'/></actuator></mujoco>";
static double tall(mjModel* m,mjData* d){ double a=1e9,b=-1e9; for(int i=0;i<m->nflexvert;i++){double z=d->flexvert_xpos[3*i+2]; a=fmin(a,z); b=fmax(b,z);} return (b-a)*1000; }
int main(void){
  setvbuf(stdout,0,_IONBF,0);
  mju_user_error=caught;
  printf("MuJoCo %s\n",mj_versionString());
  int bad=0;
  mjModel* m=load(finger); if(!m) return 1; mjData* d=mj_makeData(m);
  for(double f=0;f<=6;f+=3){ d->ctrl[0]=f; double t=now(); for(int i=0;i<1000;i++) mj_step(m,d);
    t=now()-t; printf("finger, pull %.0f N: %.1f %.1f %.1f degrees, %.1f us a step\n",f,d->qpos[0]*57.29578,d->qpos[1]*57.29578,d->qpos[2]*57.29578,t*1e3); }
  if(fabs(d->qpos[0]*57.29578-72.0)>.2||fabs(d->qpos[1]*57.29578-77.6)>.2||fabs(d->qpos[2]*57.29578-76.3)>.2) bad=1;
  mj_deleteData(d); mj_deleteModel(m);
  m=load(spring); if(!m) return 1; d=mj_makeData(m);
  double fs[4]={-3,0,-12,0}; int ns[4]={1500,1500,60,1500}; for(int k=0;k<4;k++){ d->qfrc_applied[0]=fs[k]; if(k==2&&fabs(d->qpos[0])>1e-5) bad=1; for(int i=0;i<ns[k];i++) mj_step(m,d); printf("spring, %.0f N: %.2f mm\n",fs[k],d->qpos[0]*1000);} 
  if(d->qpos[0]>-0.001) bad=1;
  mj_deleteData(d); mj_deleteModel(m);
  m=load(block); if(!m) return 1; d=mj_makeData(m); mj_forward(m,d); double h0=tall(m,d),h1=0; double t=now(); int n=1200;
  for(int i=0;i<n;i++){ double s=(double)i/n; d->ctrl[0]= s<.5 ? -.012*fmin(1,s/.45) : -.012+.032*fmin(1,(s-.5)/.2); mj_step(m,d); if(i==n/2-1) h1=tall(m,d);} 
  t=now()-t; double h2=tall(m,d); printf("soft block: %.2f mm, pressed %.2f, left %.2f, %.0f us a step\n",h0,h1,h2,t/n*1e6);
  if(fabs(h2-38.35)>.05) bad=1;
  mj_deleteData(d); mj_deleteModel(m);
  puts("nonsense:"); if(load("<mujoco><worldbody><body><geom size='-1'/></body></worldbody></mujoco>")) bad=1;
  if(load("not xml")) bad=1;
  if(setjmp(out)==0){ mju_error("on purpose"); bad=1; } else printf("  an error came back: %s\n",said);
  puts(bad?"WRONG":"ALL GOOD"); return bad;
}
