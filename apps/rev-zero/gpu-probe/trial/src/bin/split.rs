use trial::{*,element::*,fe::*,mg::*}; use std::time::Instant;
type S=Solver<3,24>; const E:f64=68.9e3; const NU:f64=0.33; // aluminium 6061-T6
pub fn bracket(hole:f64)->impl Fn([f64;3])->bool+Sync{move|p|{let(x,y,z)=(p[0],p[1],p[2]); // wall at x=0, shelf on top, a rib under it
    let plate=x<5.0; let shelf=z>55.0; let rib=(y-20.0).abs()<2.5&&(60.0-x)+0.0>=(55.0-z)*1.09;
    if !(plate||shelf||rib){return false} let screw=|a:f64,b:f64|(y-a).hypot(z-b)<2.75;
    if plate&&(screw(8.0,12.0)||screw(32.0,12.0)||screw(8.0,44.0)||screw(32.0,44.0)){return false} !(shelf&&(x-45.0).hypot(y-20.0)<hole)}}
pub fn hold(g:&Grid)->Vec<bool>{let mut f=vec![false;g.nodes()*3];g.each_node(|n,p|{if p[0]==0.0{for (a,b) in [(8.0,12.0),(32.0,12.0),(8.0,44.0),(32.0,44.0)]{if (p[1]-a as f64).hypot(p[2]-b as f64)<5.5{for d in 0..3{f[3*n+d]=true}}}}});f}
pub fn load(g:&Grid,fill:&[f32])->Vec<f64>{let mut b=vec![0.0;g.nodes()*3];let k=g.n[2]-1;let mut a=0.0;for j in 0..g.n[1]{for i in 0..g.n[0]{if i as f64*g.h>=35.0{let f=fill[g.cell(i,j,k)] as f64;a+=f;for c in 4..8{b[3*g.node(i+CORNER[c][0],j+CORNER[c][1],k+1)+2]-=f/4.0}}}}b.iter_mut().for_each(|x|*x*=300.0/a);b}

pub fn lam(ke:&M24)->f64{let mut v:[f64;24]=std::array::from_fn(|i|(i as f64*1.7).sin());let mut m=0.0;for _ in 0..3000{let w:[f64;24]=std::array::from_fn(|i|(0..24).map(|j|ke[i][j]*v[j]).sum::<f64>()/ke[i][i]);m=w.iter().map(|x|x*x).sum::<f64>().sqrt()/v.iter().map(|x|x*x).sum::<f64>().sqrt();let l=w.iter().map(|x|x*x).sum::<f64>().sqrt();v=w.map(|x|x/l)}m}
pub fn main(){let ke=elastic(E,NU,true);println!("one cube's bound: {:.4}",lam(&ke));
 for h in [1.0]{let g=Grid{n:[60,40,60].map(|x|(x as f64/h) as usize),h};let fill=g.fill(4,bracket(6.0));let fixed=hold(&g);let b=load(&g,&fill);let active=(0..g.nodes()).count();
 let s=S::new(g,&fill,&ke,&fixed);println!("{h} mm, {} nodes, active {}",active,s.op.diag.iter().step_by(3).filter(|d|**d>0.0).count());
 let mut u=vec![0.0;b.len()];let t=Instant::now();println!("trial's split: {} steps {:.2}s",s.solve(&b,&mut u,1e-6),t.elapsed().as_secs_f64());
 let op=Op::<f32,3,24>::new(g,&fill,&ke,&fixed);for inner in [1e-2,1e-3,1e-4]{let mut x=vec![0.0;b.len()];let r=refined(&s,&op,&b,&mut x,1e-6,inner);let e=x.iter().zip(&u).fold(0.0f64,|m,(a,b)|m.max((a-b).abs()));println!("inner {inner:e}: {r:?}, differs {e:.2e} mm of {:.4}",u.iter().fold(0.0f64,|m,x|m.max(x.abs())))}}}
