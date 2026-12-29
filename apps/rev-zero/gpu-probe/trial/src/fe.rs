use crate::element::*; use rayon::prelude::*;
pub trait Real: Copy+Send+Sync+Default+std::ops::Add<Output=Self>+std::ops::Mul<Output=Self>+std::ops::Sub<Output=Self>+std::ops::AddAssign+'static{fn of(x:f64)->Self;fn to(self)->f64;}
impl Real for f32{fn of(x:f64)->f32{x as f32} fn to(self)->f64{self as f64}} impl Real for f64{fn of(x:f64)->f64{x} fn to(self)->f64{self}}
#[derive(Clone,Copy,PartialEq,Debug)] pub struct Grid{pub n:[usize;3],pub h:f64}
impl Grid{
    pub fn cells(&self)->usize{self.n[0]*self.n[1]*self.n[2]} pub fn nodes(&self)->usize{(self.n[0]+1)*(self.n[1]+1)*(self.n[2]+1)}
    pub fn cell(&self,i:usize,j:usize,k:usize)->usize{i+self.n[0]*(j+self.n[1]*k)} pub fn node(&self,i:usize,j:usize,k:usize)->usize{i+(self.n[0]+1)*(j+(self.n[1]+1)*k)}
    /// How full each cube is, by asking `inside` at s^3 points of it.
    pub fn fill(&self,s:usize,inside:impl Fn([f64;3])->bool+Sync)->Vec<f32>{
        (0..self.cells()).into_par_iter().map(|c|{let(i,j,k)=(c%self.n[0],c/self.n[0]%self.n[1],c/self.n[0]/self.n[1]);let mut t=0;
            for a in 0..s*s*s{let o=[a%s,a/s%s,a/s/s];let p=std::array::from_fn(|x|([i,j,k][x] as f64+(o[x] as f64+0.5)/s as f64)*self.h);if inside(p){t+=1}} t as f32/(s*s*s) as f32}).collect()
    }
    pub fn each_node(&self,mut f:impl FnMut(usize,[f64;3])){for k in 0..=self.n[2]{for j in 0..=self.n[1]{for i in 0..=self.n[0]{f(self.node(i,j,k),[i as f64*self.h,j as f64*self.h,k as f64*self.h])}}}}
}
#[derive(Clone,Copy)] struct Ptr<T>(*mut T); unsafe impl<T> Sync for Ptr<T>{} unsafe impl<T> Send for Ptr<T>{} impl<T> Ptr<T>{fn at(self,i:usize)->*mut T{unsafe{self.0.add(i)}}}
/// K, never assembled. D unknowns a node, N=8*D; K = sum over cubes of fill * unit matrix * h.
pub struct Op<T:Real,const D:usize,const N:usize>{pub g:Grid,pub fill:Vec<T>,pub ke:Box<[[T;N];N]>,pub free:Vec<bool>,pub diag:Vec<T>,pub film:Vec<T>}
impl<T:Real,const D:usize,const N:usize> Op<T,D,N>{
    pub fn new(g:Grid,fill:&[f32],ke:&[[f64;N];N],fixed:&[bool])->Self{
        let ke:Box<[[T;N];N]>=Box::new(std::array::from_fn(|i|std::array::from_fn(|j|T::of(ke[i][j]*g.h))));
        let mut diag=vec![0.0f64;g.nodes()*D];
        for k in 0..g.n[2]{for j in 0..g.n[1]{for i in 0..g.n[0]{let f=fill[g.cell(i,j,k)] as f64;if f>0.0{for (a,c) in CORNER.iter().enumerate(){let n=g.node(i+c[0],j+c[1],k+c[2]);for d in 0..D{diag[n*D+d]+=f*ke[a*D+d][a*D+d].to()}}}}}}
        let free=(0..g.nodes()*D).map(|i|!fixed[i]&&diag[i]>0.0).collect();
        Self{g,fill:fill.iter().map(|f|T::of(*f as f64)).collect(),ke,free,diag:diag.iter().map(|d|T::of(*d)).collect(),film:vec![]}
    }
    /// Something that holds each unknown back by itself, such as air that cools a face.
    pub fn with_film(mut self,f:&[f64])->Self{self.film=f.iter().map(|x|T::of(*x)).collect();self.diag.iter_mut().zip(f).for_each(|(d,f)|*d=T::of(d.to()+f));self}
    pub fn len(&self)->usize{self.free.len()}
    /// y = K x on the free unknowns; `all` keeps the forces on the fixed ones too.
    pub fn apply(&self,x:&[T],y:&mut [T],all:bool){
        let g=&self.g; y.par_chunks_mut(65536).for_each(|c|c.fill(T::default())); let p=Ptr(y.as_mut_ptr()); let(sx,sy)=(g.n[0]+1,(g.n[0]+1)*(g.n[1]+1));
        let off:[usize;8]=std::array::from_fn(|a|CORNER[a][0]+sx*CORNER[a][1]+sy*CORNER[a][2]);
        for parity in 0..2{(0..g.n[2]).into_par_iter().filter(|k|k%2==parity).for_each(|k|{let p=p; // two layers apart share no node
            for j in 0..g.n[1]{for i in 0..g.n[0]{let f=self.fill[g.cell(i,j,k)]; if f.to()==0.0{continue}
                let n0=g.node(i,j,k); let mut u=[T::default();N]; for a in 0..8{for d in 0..D{u[a*D+d]=f*x[(n0+off[a])*D+d]}}
                let mut r=[T::default();N]; for c in 0..N{let uc=u[c];let col=&self.ke[c];for q in 0..N{r[q]+=col[q]*uc}} // symmetric: a column is a row
                for a in 0..8{for d in 0..D{unsafe{*p.at((n0+off[a])*D+d)+=r[a*D+d]}}}
            }}})}
        if !self.film.is_empty(){y.par_iter_mut().zip(x).zip(&self.film).for_each(|((y,x),f)|*y+=*f* *x)}
        if !all{y.par_iter_mut().zip(&self.free).for_each(|(v,f)|if !f{*v=T::default()})}
    }
}
pub fn dot(a:&[f64],b:&[f64])->f64{a.par_chunks(65536).zip(b.par_chunks(65536)).map(|(a,b)|a.iter().zip(b).map(|(x,y)|x*y).sum::<f64>()).sum()}
pub fn axpy(y:&mut [f64],a:f64,x:&[f64]){y.par_iter_mut().zip(x).for_each(|(y,x)|*y+=a*x)}
/// Stress at the middle of each cube (xx,yy,zz,yz,zx,xy), less the free expansion `alpha*dT`.
pub fn stress(g:&Grid,fill:&[f32],e:f64,nu:f64,u:&[f64],warm:Option<(&[f64],f64)>)->Vec<[f64;6]>{
    let d=hooke(e,nu); (0..g.cells()).into_par_iter().map(|c|{ if fill[c]==0.0{return [0.0;6]}
        let(i,j,k)=(c%g.n[0],c/g.n[0]%g.n[1],c/g.n[0]/g.n[1]); let mut eps=[0.0;6]; let mut t=0.0;
        for (a,o) in CORNER.iter().enumerate(){let n=g.node(i+o[0],j+o[1],k+o[2]);let b=bmat(grad(a,[0.0;3]));for r in 0..6{for q in 0..3{eps[r]+=b[r][q]*u[3*n+q]/g.h}} if let Some((th,_))=warm{t+=th[n]/8.0}}
        if let Some((_,al))=warm{for r in 0..3{eps[r]-=al*t}}
        std::array::from_fn(|r|(0..6).map(|s|d[r][s]*eps[s]).sum())}).collect()
}
pub fn mises(s:&[f64;6])->f64{(0.5*((s[0]-s[1]).powi(2)+(s[1]-s[2]).powi(2)+(s[2]-s[0]).powi(2))+3.0*(s[3]*s[3]+s[4]*s[4]+s[5]*s[5])).sqrt()}
/// Nodal forces of a free expansion alpha*dT.
pub fn expansion(g:&Grid,fill:&[f32],e:f64,nu:f64,al:f64,th:&[f64])->Vec<f64>{
    let m=e/(1.0-2.0*nu)*al; let mut f=vec![0.0;g.nodes()*3];
    for k in 0..g.n[2]{for j in 0..g.n[1]{for i in 0..g.n[0]{let w=fill[g.cell(i,j,k)] as f64;if w==0.0{continue}
        let ns:[usize;8]=std::array::from_fn(|a|{let c=CORNER[a];g.node(i+c[0],j+c[1],k+c[2])});
        for p in gauss(){let mut t=0.0;for a in 0..8{let l:f64=(0..3).map(|x|0.5*(1.0+(if CORNER[a][x]==1{p[x]}else{-p[x]}))).product();t+=l*th[ns[a]]}
            for a in 0..8{let gr=grad(a,p);for q in 0..3{f[3*ns[a]+q]+=w*m*t*gr[q]*g.h*g.h/8.0}}}}}} f
}
