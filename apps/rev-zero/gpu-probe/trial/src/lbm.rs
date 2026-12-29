//! Flow by lattice Boltzmann: D3Q19, two relaxation times (magic 3/16), walls half way between cells.
use rayon::prelude::*;
pub const C:[[i32;3];19]=[[0,0,0],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],[1,1,0],[-1,-1,0],[1,-1,0],[-1,1,0],[1,0,1],[-1,0,-1],[1,0,-1],[-1,0,1],[0,1,1],[0,-1,-1],[0,1,-1],[0,-1,1]];
pub const W:[f32;19]=[1./3.,1./18.,1./18.,1./18.,1./18.,1./18.,1./18.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.];
pub const fn opp(q:usize)->usize{if q==0{0}else if q%2==1{q+1}else{q-1}}
#[derive(Clone,Copy,PartialEq)] pub enum Cell{Fluid,Wall,Body,Inlet,Outlet}
pub struct Flow{pub n:[usize;3],pub kind:Vec<Cell>,f:Vec<f32>,g:Vec<f32>,pub tau:f32,pub inlet:Vec<[f32;3]>,pub push:[f32;3],pub periodic:[bool;3],pub force:[f64;3]}
impl Flow{
    pub fn new(n:[usize;3],tau:f32)->Self{let c=n[0]*n[1]*n[2];let mut f=vec![0.0;c*19];f.par_chunks_mut(19).for_each(|f|f.copy_from_slice(&W));Self{n,kind:vec![Cell::Fluid;c],g:f.clone(),f,tau,inlet:vec![[0.0;3];n[1]*n[2]],push:[0.0;3],periodic:[false;3],force:[0.0;3]}}
    /// Starts everything moving at u, so that no knock runs through the box.
    pub fn start(&mut self,u:[f32;3]){let uu:f32=u.iter().map(|x|x*x).sum();for f in [&mut self.f,&mut self.g]{f.par_chunks_mut(19).for_each(|f|for q in 0..19{let cu:f32=(0..3).map(|a|C[q][a] as f32*u[a]).sum();f[q]=W[q]*(1.0+3.0*cu+4.5*cu*cu-1.5*uu)})}}
    pub fn at(&self,i:usize,j:usize,k:usize)->usize{i+self.n[0]*(j+self.n[1]*k)}
    pub fn moments(&self,c:usize)->(f32,[f32;3]){let f=&self.f[c*19..c*19+19];let mut r=0.0;let mut m=[0.0;3];for q in 0..19{r+=f[q];for a in 0..3{m[a]+=f[q]*C[q][a] as f32}}(r,std::array::from_fn(|a|(m[a]+0.5*self.push[a])/r))}
    pub fn step(&mut self){
        let(n,tau)=(self.n,self.tau);let(wp,lm)=(1.0/tau,(3.0/16.0)/(tau-0.5)+0.5);let wm=1.0/lm;let(f,kind,push,inlet,per)=(&self.f,&self.kind,self.push,&self.inlet,self.periodic);
        self.force=self.g.par_chunks_mut(19*n[0]*n[1]).enumerate().map(|(k,out)|{let mut force=[0.0f64;3];
            for j in 0..n[1]{for i in 0..n[0]{let c=i+n[0]*(j+n[1]*k);if kind[c]!=Cell::Fluid{continue}let me=&f[c*19..c*19+19];let mut v=[0.0f32;19];
                for q in 0..19{let mut p=[i as i32-C[q][0],j as i32-C[q][1],k as i32-C[q][2]];let mut out_of=false;for a in 0..3{if p[a]<0||p[a]>=n[a] as i32{if per[a]{p[a]=p[a].rem_euclid(n[a] as i32)}else{out_of=true}}}
                    let s=if out_of{usize::MAX}else{p[0] as usize+n[0]*(p[1] as usize+n[1]*p[2] as usize)};
                    let t=if out_of{Cell::Wall}else{kind[s]};
                    v[q]=match t{Cell::Fluid=>f[s*19+q],Cell::Wall=>me[opp(q)],
                        Cell::Body=>{let r=me[opp(q)];for a in 0..3{force[a]-=2.0*(r as f64-W[q] as f64)*C[q][a] as f64}r}
                        Cell::Inlet=>{let u=inlet[p[1] as usize+n[1]*p[2] as usize];me[opp(q)]+6.0*W[q]*(0..3).map(|a|C[q][a] as f32*u[a]).sum::<f32>()}
                        Cell::Outlet=>{let(mut r,mut m)=(0.0,[0.0f32;3]);for z in 0..19{r+=me[z];for a in 0..3{m[a]+=me[z]*C[z][a] as f32}}let u=m.map(|x|x/r);let cu:f32=(0..3).map(|a|C[q][a] as f32*u[a]).sum();let uu:f32=u.iter().map(|x|x*x).sum();-me[opp(q)]+2.0*W[q]*(1.0+4.5*cu*cu-1.5*uu)}}}
                let mut r=0.0;let mut m=[0.0f32;3];for q in 0..19{r+=v[q];for a in 0..3{m[a]+=v[q]*C[q][a] as f32}}let u:[f32;3]=std::array::from_fn(|a|(m[a]+0.5*push[a])/r);let uu:f32=u.iter().map(|x|x*x).sum();
                let o=&mut out[(i+n[0]*j)*19..(i+n[0]*j)*19+19];let fp=1.0-0.5*wp;let fm=1.0-0.5*wm;let up:f32=(0..3).map(|a|u[a]*push[a]).sum();
                o[0]=v[0]-wp*(v[0]-W[0]*r*(1.0-1.5*uu))-fp*W[0]*3.0*up;
                let mut q=1;while q<19{let p=q+1;let cu:f32=(0..3).map(|a|C[q][a] as f32*u[a]).sum();let cp:f32=(0..3).map(|a|C[q][a] as f32*push[a]).sum();
                    let ep=W[q]*r*(1.0+4.5*cu*cu-1.5*uu);let em=W[q]*r*3.0*cu;let(sp,sm)=(0.5*(v[q]+v[p]),0.5*(v[q]-v[p]));let dp=wp*(sp-ep)-fp*W[q]*(9.0*cu*cp-3.0*up);let dm=wm*(sm-em)-fm*W[q]*3.0*cp;o[q]=v[q]-dp-dm;o[p]=v[p]-dp+dm;q+=2}
            }}force}).reduce(||[0.0;3],|a,b|[a[0]+b[0],a[1]+b[1],a[2]+b[2]]);
        std::mem::swap(&mut self.f,&mut self.g);
    }
}
