//! Conjugate gradients in f64, helped by a multigrid cycle in f32. Apple's GPUs have no f64, so this is the split a phone needs:
//! the cycle, nearly all of the work, can run on the GPU, and the answer is still as exact as f64 makes it.
use crate::fe::*; use rayon::prelude::*;
type F=f32;
struct Level<const D:usize,const N:usize>{op:Op<F,D,N>,top:f64,inv:Vec<F>}
pub struct Cycle<const D:usize,const N:usize>{levels:Vec<Level<D,N>>}
fn coarse_fill(g:&Grid,c:&Grid,f:&[f32])->Vec<f32>{(0..c.cells()).into_par_iter().map(|q|{let(i,j,k)=(q%c.n[0],q/c.n[0]%c.n[1],q/c.n[0]/c.n[1]);let mut s=0.0;
    for a in 0..8{let(x,y,z)=(2*i+(a&1),2*j+(a>>1&1),2*k+(a>>2));if x<g.n[0]&&y<g.n[1]&&z<g.n[2]{s+=f[g.cell(x,y,z)]}} s/8.0}).collect()}
impl<const D:usize,const N:usize> Cycle<D,N>{
    pub fn new(g:Grid,fill:&[f32],ke:&[[f64;N];N],fixed:&[bool],film:Option<&[f64]>)->Self{
        let mut film=film.map(|f|f.to_vec());let mut levels=vec![];let(mut g,mut fill,mut fixed)=(g,fill.to_vec(),fixed.to_vec());
        loop{ let mut op=Op::<F,D,N>::new(g,&fill,ke,&fixed);if let Some(f)=&film{op=op.with_film(f)} let inv:Vec<F>=op.diag.iter().zip(&op.free).map(|(d,f)|if *f{1.0/ *d}else{0.0}).collect();
            let mut v:Vec<F>=(0..op.len()).map(|i|if op.free[i]{((i*7919)%1000) as F/1000.0-0.3}else{0.0}).collect();let mut w=v.clone();let mut top=1.0;
            for _ in 0..12{op.apply(&v,&mut w,false);w.iter_mut().zip(&inv).for_each(|(w,i)|*w*=i);let m=w.iter().map(|x|(*x as f64).powi(2)).sum::<f64>().sqrt();let l=v.iter().map(|x|(*x as f64).powi(2)).sum::<f64>().sqrt();top=m/l;std::mem::swap(&mut v,&mut w);let s=(1.0/m) as F;v.iter_mut().for_each(|x|*x*=s)}
            if let Ok(t)=std::env::var("TOP"){eprintln!("power {top:.3} cells {:?}",g.n);top=t.parse::<f64>().unwrap()/1.1} levels.push(Level{op,top:top*1.1,inv});
            if g.cells()<64||levels.len()>8{break}
            let c=Grid{n:g.n.map(|x|x.div_ceil(2)),h:g.h*2.0}; let cf=coarse_fill(&g,&c,&fill); let mut cx=vec![false;c.nodes()*D];
            for k in 0..=c.n[2]{for j in 0..=c.n[1]{for i in 0..=c.n[0]{let(x,y,z)=((2*i).min(g.n[0]),(2*j).min(g.n[1]),(2*k).min(g.n[2]));for d in 0..D{cx[c.node(i,j,k)*D+d]=fixed[g.node(x,y,z)*D+d]}}}}
            if let Some(f)=&mut film{let mut o=vec![0.0;c.nodes()*D];for k in 0..=g.n[2]{for j in 0..=g.n[1]{for i in 0..=g.n[0]{let v=f[g.node(i,j,k)*D];if v!=0.0{for a in 0..8usize{let q=[i,j,k];let(mut w,mut p)=(1.0,[0;3]);for x in 0..3{if q[x]%2==0{p[x]=q[x]/2;if a>>x&1==1{w=0.0}}else{p[x]=q[x]/2+(a>>x&1);w*=0.5}}if w>0.0{for d in 0..D{o[c.node(p[0],p[1],p[2])*D+d]+=w*v}}}}}}}*f=o}
            g=c;fill=cf;fixed=cx }
        Self{levels}
    }
    fn smooth(l:&Level<D,N>,b:&[F],x:&mut [F],zero:bool,deg:usize,low:f64){ // Chebyshev over [low*top, top]
        let(t,d)=((l.top*(1.0+low))/2.0,(l.top*(1.0-low))/2.0);let s=t/d;let mut rho=1.0/s;let n=b.len();let mut r=vec![0.0;n];let mut y=vec![0.0;n];
        if zero{r.copy_from_slice(b)}else{l.op.apply(x,&mut y,false);r.par_iter_mut().zip(b).zip(&y).for_each(|((r,b),y)|*r=b-y)}
        let mut p:Vec<F>=vec![0.0;n];let c=(1.0/t) as F;p.par_iter_mut().zip(&r).zip(&l.inv).for_each(|((p,r),i)|*p=c*r*i);
        for q in 0..deg{x.par_iter_mut().zip(&p).for_each(|(x,p)|*x+=p);if q+1==deg{break}
            l.op.apply(&p,&mut y,false);r.par_iter_mut().zip(&y).for_each(|(r,y)|*r-=y);let rn=1.0/(2.0*s-rho);let(a,b2)=((rn*rho) as F,(2.0*rn/d) as F);rho=rn;p.par_iter_mut().zip(&r).zip(&l.inv).for_each(|((p,r),i)|*p=a* *p+b2*r*i)}
    }
    pub fn go(&self,q:usize,b:&[F],x:&mut Vec<F>){
        let l=&self.levels[q]; x.par_iter_mut().for_each(|x|*x=0.0);
        if q+1==self.levels.len(){Self::smooth(l,b,x,true,40,0.002);return}
        Self::smooth(l,b,x,true,3,0.1); let n=b.len();let mut y=vec![0.0;n];l.op.apply(x,&mut y,false);y.par_iter_mut().zip(b).for_each(|(y,b)|*y=b-*y);
        let(g,c)=(&l.op.g,&self.levels[q+1].op.g);let(cx,cy)=(c.n[0]+1,c.n[1]+1);let mut cb=vec![0.0;c.nodes()*D];
        let near=|i:usize|if i%2==0{[(i/2,1.0f32),(0,0.0)]}else{[(i/2,0.5),(i/2+1,0.5)]};
        // restriction, a coarse layer at a time
        cb.par_chunks_mut(cx*cy*D).enumerate().for_each(|(kk,out)|{for dk in -1i64..=1{let z=2*kk as i64+dk;if z<0||z as usize>g.n[2]{continue}let wz=if dk==0{1.0}else{0.5f32};let z=z as usize;
            for y0 in 0..=g.n[1]{for (jj,wy) in near(y0){if wy==0.0{continue}for x0 in 0..=g.n[0]{for (ii,wx) in near(x0){if wx==0.0{continue}let w=wx*wy*wz;let(s,t)=(g.node(x0,y0,z)*D,(ii+cx*jj)*D);for d in 0..D{out[t+d]+=w*y[s+d]}}}}}}});
        let fr=&self.levels[q+1].op.free;cb.iter_mut().zip(fr).for_each(|(b,f)|if !f{*b=0.0});let mut cxv=vec![0.0;cb.len()];self.go(q+1,&cb,&mut cxv);
        x.par_chunks_mut((g.n[0]+1)*(g.n[1]+1)*D).enumerate().for_each(|(k,out)|{for (kk,wz) in near(k){if wz==0.0{continue}for j in 0..=g.n[1]{for (jj,wy) in near(j){if wy==0.0{continue}for i in 0..=g.n[0]{for (ii,wx) in near(i){if wx==0.0{continue}let w=wx*wy*wz;let(t,s)=((i+(g.n[0]+1)*j)*D,(ii+cx*(jj+cy*kk))*D);for d in 0..D{out[t+d]+=w*cxv[s+d]}}}}}}});
        x.par_iter_mut().zip(&l.op.free).for_each(|(x,f)|if !f{*x=0.0});
        Self::smooth(l,b,x,false,3,0.1);
    }
    pub fn run(&self,b:&[f64],x:&mut [f64]){let s=b.par_iter().map(|x|x.abs()).reduce(||0.0,f64::max);if s==0.0{x.fill(0.0);return}let fb:Vec<F>=b.par_iter().map(|v|(v/s) as F).collect();let mut fx=vec![0.0;fb.len()];self.go(0,&fb,&mut fx);x.par_iter_mut().zip(&fx).for_each(|(x,f)|*x=*f as f64*s)}
}
pub struct Solver<const D:usize,const N:usize>{pub op:Op<f64,D,N>,pub cycle:Option<Cycle<D,N>>}
impl<const D:usize,const N:usize> Solver<D,N>{
    pub fn new(g:Grid,fill:&[f32],ke:&[[f64;N];N],fixed:&[bool])->Self{Self{op:Op::new(g,fill,ke,fixed),cycle:Some(Cycle::new(g,fill,ke,fixed,None))}}
    pub fn cooled(g:Grid,fill:&[f32],ke:&[[f64;N];N],fixed:&[bool],film:&[f64])->Self{Self{op:Op::new(g,fill,ke,fixed).with_film(film),cycle:Some(Cycle::new(g,fill,ke,fixed,Some(film)))}}
    /// Solves K x = b on the free unknowns, from the x it is given. Fixed values of x stay. Returns steps.
    pub fn solve(&self,b:&[f64],x:&mut [f64],tol:f64)->usize{
        let n=b.len();let mut r=vec![0.0;n];self.op.apply(x,&mut r,false);r.iter_mut().enumerate().for_each(|(i,r)|*r=if self.op.free[i]{b[i]-*r}else{0.0});
        let mut held:Vec<f64>=x.iter().zip(&self.op.free).map(|(x,f)|if *f{0.0}else{*x}).collect();let mut b0=vec![0.0;n];self.op.apply(&held,&mut b0,false);b0.iter_mut().enumerate().for_each(|(i,v)|*v=if self.op.free[i]{b[i]-*v}else{0.0});let goal=tol*dot(&b0,&b0).sqrt();held.clear();
        let mut z=vec![0.0;n];let mut p=vec![0.0;n];let mut q=vec![0.0;n];let mut old=vec![0.0;n];let mut rz=1.0;
        for it in 0..3000{ if dot(&r,&r).sqrt()<=goal{return it}
            match &self.cycle{Some(c)=>c.run(&r,&mut z),None=>z.par_iter_mut().enumerate().for_each(|(i,z)|*z=if self.op.free[i]{r[i]/self.op.diag[i]}else{0.0})}
            let nz=dot(&r,&z);let beta=if it==0{0.0}else{(nz-dot(&old,&z))/rz};rz=nz;p.par_iter_mut().zip(&z).for_each(|(p,z)|*p=z+beta* *p);
            self.op.apply(&p,&mut q,false);let a=rz/dot(&p,&q);old.copy_from_slice(&r);axpy(x,a,&p);axpy(&mut r,-a,&q)}
        3000
    }
}

/// Conjugate gradients in f32 round the cycle, and only the residual in f64.
pub fn refined(s:&Solver<3,24>,op:&Op<f32,3,24>,b:&[f64],x:&mut [f64],tol:f64,inner:f64)->(usize,usize){
    let n=b.len();let c=s.cycle.as_ref().unwrap();let goal=tol*dot(b,b).sqrt();let mut total=0;let mut outer=0;
    loop{ let mut y=vec![0.0;n];s.op.apply(x,&mut y,false);let r64:Vec<f64>=(0..n).map(|i|if s.op.free[i]{b[i]-y[i]}else{0.0}).collect();let l=dot(&r64,&r64).sqrt();eprintln!("outer {outer} total {total} residual {:.2e}",l/goal*tol);if l<=goal||outer>12{return(total,outer)}
        outer+=1; let sc=r64.iter().fold(0.0f64,|a,b|a.max(b.abs()));let mut r:Vec<f32>=r64.iter().map(|v|(v/sc) as f32).collect();let d=|a:&[f32],b:&[f32]|a.iter().zip(b).map(|(a,b)|*a as f64* *b as f64).sum::<f64>();
        let r0=d(&r,&r).sqrt();let want=(inner*r0).max(0.5*goal/sc);let mut u=vec![0.0f32;n];let mut z=vec![0.0f32;n];let mut p=z.clone();let mut q=z.clone();let(mut rz,mut a)=(1.0f64,0.0f64);
        for it in 0..200{c.go(0,&r,&mut z);let nz=d(&r,&z);let beta=if it==0{0.0}else{-a*d(&q,&z)/rz};rz=nz;for i in 0..n{p[i]=z[i]+beta as f32*p[i]}op.apply(&p,&mut q,false);a=rz/d(&p,&q);for i in 0..n{u[i]+=a as f32*p[i];r[i]-=a as f32*q[i]}total+=1;if d(&r,&r).sqrt()<=want{break}}
        for i in 0..n{x[i]+=u[i] as f64*sc}
    }}
