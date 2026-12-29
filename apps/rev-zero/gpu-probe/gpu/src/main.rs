#[path="../../trial/src/bin/split.rs"] #[allow(dead_code)] mod split;
mod plan; use plan::*; use trial::{element::*,fe::*,mg::*}; use std::{ffi::c_void,time::Instant};
unsafe extern "C"{fn run_pass(u:u32,k:u32,n:u32,b:*mut *mut c_void);}
struct Gpu{p:Plan,nodes:Vec<u32>,x:Vec<Vec<f32>>,r:Vec<Vec<f32>>,s:Vec<Vec<f32>>,q:Vec<Vec<f32>>,ans:Vec<f32>,miss:Vec<f32>,way:Vec<f32>,push:Vec<f32>,sums:Vec<f32>,tally:[f32;5]}
impl Gpu{
 fn new((p,nodes):(Plan,Vec<u32>))->Self{let z=||p.levels.iter().map(|l|vec![0.0;l.inverse.len()]).collect::<Vec<_>>();let o=||vec![0.0;p.levels[0].inverse.len()];Self{x:z(),r:z(),s:z(),q:z(),ans:o(),miss:o(),way:o(),push:o(),sums:vec![0.0;2*nodes.len()],tally:[0.0;5],nodes,p}}
 fn correct(&mut self,res:&[f32],by:f64)->(usize,Vec<f32>){self.miss.copy_from_slice(res);self.r[0].copy_from_slice(res);for v in [&mut self.ans,&mut self.way,&mut self.push]{v.fill(0.0)}self.tally=[0.0;5];
  let r0:f64=res.iter().map(|x|(*x as f64).powi(2)).sum();let mut groups=self.nodes.len() as u32; // one thread a group here
  for step in 1..=200{ for pass in &self.p.passes{let l=pass.level as usize;let lv=&self.p.levels[l];let mut t=[pass.a,pass.b];macro_rules! p{($v:expr)=>{$v.as_ptr() as *mut c_void}}
    let(s,q)=if pass.swapped{(&self.q[l],&self.s[l])}else{(&self.s[l],&self.q[l])};
    let mut b=[std::ptr::null_mut();12];b[0]=p!(lv.around);b[1]=p!(lv.cubes);b[2]=t.as_mut_ptr() as *mut c_void;b[3]=p!(self.r[l]);b[4]=p!(lv.inverse);b[5]=p!(self.x[l]);b[6]=p!(s);b[7]=p!(q);b[8]=p!(self.sums);b[9]=p!(self.p.matrices);b[10]=p!(lv.film);
    match pass.kernel{Kernel::First|Kernel::Turn|Kernel::Rest=>{} Kernel::Down=>{b[0]=p!(lv.children);b[5]=p!(self.r[l-1])} Kernel::Up=>{b[0]=p!(lv.parents);b[3]=p!(self.x[l+1])}
     k=>{b[3]=p!(self.miss);b[6]=p!(self.way);b[7]=p!(self.push);if k==Kernel::Go{b[2]=p!(self.ans);b[4]=p!(self.r[0])} if k==Kernel::Total{b[0]=&mut groups as *mut u32 as *mut c_void} if k!=Kernel::Across{b[9]=p!(self.tally)}}}
    unsafe{run_pass(self.p.unknowns as u32,pass.kernel as u32,(lv.inverse.len()/self.p.unknowns) as u32,b.as_mut_ptr())}}
   if (self.tally[3] as f64)<=by*by*r0{return(step,self.ans.clone())}}
  (200,self.ans.clone())}
}
fn most<const N:usize>(ke:&[[f64;N];N])->f64{let mut v:[f64;N]=std::array::from_fn(|i|(i as f64*1.7+0.3).sin());let mut m=0.0;for _ in 0..3000{let w:[f64;N]=std::array::from_fn(|i|(0..N).map(|j|ke[i][j]*v[j]).sum::<f64>()/ke[i][i]);let n=|v:&[f64;N]|v.iter().map(|x|x*x).sum::<f64>().sqrt();m=n(&w)/n(&v);let l=n(&w);v=w.map(|x|x/l)}m}
fn solve<const D:usize,const N:usize>(s:&Solver<D,N>,g:&mut impl Runs,b:&[f64],tol:f64)->Vec<f64>{let n=b.len();let mut x=vec![0.0;n];let goal=tol*dot(b,b).sqrt();let mut total=0;for round in 0..12{let mut y=vec![0.0;n];s.op.apply(&x,&mut y,false);let r:Vec<f64>=(0..n).map(|i|if s.op.free[i]{b[i]-y[i]}else{0.0}).collect();let l=dot(&r,&r).sqrt();println!("  round {round}, {total} steps, residual {:.2e}",l/goal*tol);if l<=goal{break}let sc=r.iter().fold(0.0f64,|a,b|a.max(b.abs()));let f:Vec<f32>=g.nodes().iter().flat_map(|p|(0..D).map(move|u|*p as usize*D+u)).map(|i|(r[i]/sc) as f32).collect();let(k,c)=g.correct(&f,(1e-2f64).max(0.5*goal/l));total+=k;for(k,p) in g.nodes().iter().enumerate(){for u in 0..D{x[*p as usize*D+u]+=c[k*D+u] as f64*sc}}}x}
struct Mac{child:std::process::Child,nodes:Vec<u32>}
fn bytes<T>(v:&[T])->&[u8]{unsafe{std::slice::from_raw_parts(v.as_ptr() as *const u8,std::mem::size_of_val(v))}}
impl Mac{
 fn new((p,nodes):(Plan,Vec<u32>),batch:&str)->Self{use std::{io::Write,process::*};let host=std::env::var("HOST_APP").unwrap();let lib=std::env::var("METALLIB").unwrap();let mut child=Command::new(host).args([&lib,batch]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();let mut o=std::io::BufWriter::new(child.stdin.as_mut().unwrap());
  macro_rules! n{($v:expr)=>{o.write_all(&($v as u32).to_le_bytes()).unwrap()}} macro_rules! d{($v:expr)=>{{let b=bytes(&$v);n!(b.len());o.write_all(b).unwrap()}}}
  n!(p.unknowns);d!(p.matrices);n!(p.levels.len());for l in &p.levels{n!(l.around.len()/8);d!(l.cubes);d!(l.around);d!(l.inverse);d!(l.film);d!(l.parents);d!(l.children)}
  n!(p.passes.len());for q in &p.passes{n!(q.kernel);n!(q.level);o.write_all(bytes(&[q.a,q.b])).unwrap();n!(q.swapped)}drop(o);Self{child,nodes}}
}
impl Runs for Mac{fn nodes(&self)->&[u32]{&self.nodes} fn correct(&mut self,res:&[f32],by:f64)->(usize,Vec<f32>){use std::io::{Read,Write};let i=self.child.stdin.as_mut().unwrap();i.write_all(bytes(&[by as f32])).unwrap();i.write_all(&((res.len()*4) as u32).to_le_bytes()).unwrap();i.write_all(bytes(res)).unwrap();i.flush().unwrap();
  let o=self.child.stdout.as_mut().unwrap();let mut n=[0u8;4];o.read_exact(&mut n).unwrap();let mut b=vec![0u8;res.len()*4];o.read_exact(&mut b).unwrap();(u32::from_le_bytes(n) as usize,b.chunks_exact(4).map(|c|f32::from_le_bytes(c.try_into().unwrap())).collect())}}
trait Runs{fn nodes(&self)->&[u32];fn correct(&mut self,r:&[f32],by:f64)->(usize,Vec<f32>);}
impl Runs for Gpu{fn nodes(&self)->&[u32]{&self.nodes} fn correct(&mut self,r:&[f32],by:f64)->(usize,Vec<f32>){Gpu::correct(self,r,by)}}
fn mac(){let(e,nu)=(68.9e3,0.33);let ke=elastic(e,nu,true);let m=most(&ke)*1.0001;for h in [1.0,0.5]{let g=Grid{n:[60.0,40.0,60.0].map(|x:f64|(x/h) as usize),h};let fill=g.fill(4,split::bracket(6.0));let fixed=split::hold(&g);let b=split::load(&g,&fill);let s=Solver::<3,24>{op:Op::new(g,&fill,&ke,&fixed),cycle:None};let mut kh=ke;kh.iter_mut().flatten().for_each(|v|*v*=h);
  for batch in ["1","4","16"]{let t=Instant::now();let p=plan(g.n,&fill,kh.as_flattened(),&fixed,None,m);println!("{h} mm, {} points, plan {:.3} s, batches of {batch}",p.1.len(),t.elapsed().as_secs_f64());let mut mac=Mac::new(p,batch);for tol in [1e-3,1e-6]{let t=Instant::now();let x=solve(&s,&mut mac,&b,tol);println!("  to {tol:e}: {:.3} s in all, sinks {:.6} mm",t.elapsed().as_secs_f64(),x.iter().fold(0.0f64,|a,b|a.max(-b)))}let _=mac.child.kill();let _=mac.child.wait();if h<1.0{break}}}}
fn main(){ if std::env::var("HOST_APP").is_ok(){return mac()}
 let(e,nu)=(68.9e3,0.33);let ke=elastic(e,nu,true);let g=Grid{n:[60,40,60],h:1.0};let fill=g.fill(4,split::bracket(6.0));let fixed=split::hold(&g);let b=split::load(&g,&fill);
 let s=Solver::<3,24>::new(g,&fill,&ke,&fixed);let mut want=vec![0.0;b.len()];println!("trial: {} steps",s.solve(&b,&mut want,1e-8));
 let t=Instant::now();let p=plan(g.n,&fill,ke.as_flattened(),&fixed,None,most(&ke)*1.0001);println!("plan {:.3}s, {} levels, {} passes, {:?}",t.elapsed().as_secs_f64(),p.0.levels.len(),p.0.passes.len(),p.0.levels.iter().map(|l|(l.cubes.len(),l.around.len()/8)).collect::<Vec<_>>());
 let t=Instant::now();let got=solve(&s,&mut Gpu::new(p),&b,1e-6);println!("{:.2}s, differs by {:.2e} of {:.4} mm",t.elapsed().as_secs_f64(),got.iter().zip(&want).fold(0.0f64,|m,(a,b)|m.max((a-b).abs())),want.iter().fold(0.0f64,|m,a|m.max(a.abs())));
 // a fin in air: one unknown, with a film
 let g=Grid{n:[4,81,60],h:0.5};let fill=vec![1.0;g.cells()];let mut k=scalar();k.iter_mut().flatten().for_each(|v|*v*=0.167*0.5);let mut film=vec![0.0;g.nodes()];g.each_node(|n,q|if q[0]==0.0||q[0]==2.0{film[n]=1e-3*0.25});let mut b=vec![0.0;g.nodes()];g.each_node(|n,q|if q[2]==0.0{b[n]=0.01});let fixed=vec![false;b.len()];
 let mut kh=scalar();kh.iter_mut().flatten().for_each(|v|*v*=0.167);let s=Solver::<1,8>::cooled(g,&fill,&kh,&fixed,&film);let mut want=vec![0.0;b.len()];println!("fin, trial: {} steps",s.solve(&b,&mut want,1e-9));let mut gp=Gpu::new(plan(g.n,&fill,k.as_flattened(),&fixed,Some(&film),most(&k)*1.0001));let got=solve(&s,&mut gp,&b,1e-6);println!("differs by {:.2e} of {:.4}",got.iter().zip(&want).fold(0.0f64,|m,(a,b)|m.max((a-b).abs())),want.iter().fold(0.0f64,|m,a|m.max(*a)));
}
