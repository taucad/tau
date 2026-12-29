use trial::{*,lbm::*}; use std::time::Instant;
fn main(){ if std::env::args().nth(1).as_deref()==Some("ball"){return ball()}
    // round pipe, pushed: mean speed = push R^2 / 8 nu
    for r in [8.0f64,16.0]{let n=(2.0*r) as usize+4;let tau=0.8f32;let nu=(tau as f64-0.5)/3.0;let um=0.04;let push=4.0*nu*um/(r*r);let mut f=Flow::new([4,n,n],tau);f.periodic=[true;3];f.push=[push as f32,0.,0.];let c=n as f64/2.0;
        for k in 0..n{for j in 0..n{if (j as f64+0.5-c).hypot(k as f64+0.5-c)>r{for i in 0..4{let q=f.at(i,j,k);f.kind[q]=Cell::Wall}}}}
        for _ in 0..(6.0*r*r/nu/5.78) as usize{f.step()}let mut s=0.0;let mut a=0;for k in 0..n{for j in 0..n{let q=f.at(1,j,k);if f.kind[q]==Cell::Fluid{s+=f.moments(q).1[0] as f64;a+=1}}}
        report(&format!("flow through a round pipe, {} cubes across",2.0*r),s/a as f64,push*r*r/8.0/nu,"")}
    // Schaefer and Turek 2D-1: cylinder of 0.1 in a channel 2.2 x 0.41, Re 20. Drag 5.5795, lift 0.0106 (a slice, periodic in depth)
    for d in [20usize]{let s=d as f64;let n=[(2.2/0.1*s) as usize,(4.1*s) as usize,1];let um=0.05f64;let mean=um*2.0/3.0;let nu=mean*s/20.0;let tau=(3.0*nu+0.5) as f32;let mut f=Flow::new(n,tau);f.periodic=[false,false,true];
        for j in 0..n[1]{let y=(j as f64+0.5)/n[1] as f64;f.inlet[j]=[(4.0*um*y*(1.0-y)) as f32,0.,0.];let a=f.at(0,j,0);f.kind[a]=Cell::Inlet;let b=f.at(n[0]-1,j,0);f.kind[b]=Cell::Outlet;
            for i in 1..n[0]-1{if (i as f64-0.5-2.0*s).hypot(j as f64+0.5-2.0*s)<=0.5*s{let q=f.at(i,j,0);f.kind[q]=Cell::Body}}}
        let t=Instant::now();let steps=(12.0*n[0] as f64/mean/4.0) as usize;for _ in 0..steps{f.step()}let e=t.elapsed().as_secs_f64();let cells=(n[0]*n[1]) as f64;
        report(&format!("drag of a cylinder, {d} cubes across, tau {tau:.3}, {:.0} M cubes/s",cells*steps as f64/e/1e6),2.0*f.force[0]/(mean*mean*s),5.5795,"");println!("    lift {:.4} (0.0106)",2.0*f.force[1]/(mean*mean*s));
        if d==20{save("cylinder",&[n[1],n[0],2],&(0..n[0]*n[1]).flat_map(|c|{let (_,u)=f.moments(c);let k=f.kind[c]==Cell::Body;[if k{f32::NAN}else{u[0]},if k{f32::NAN}else{u[1]}]}).collect::<Vec<_>>())}}
    ball()
}
fn ball(){
    // sphere at Re 100 in a wide stream: drag about 1.09
    {let d=12.0f64;let n=[(9.0*d) as usize,(6.0*d) as usize,(6.0*d) as usize];let u=0.05;let nu=u*d/100.0;let tau=(3.0*nu+0.5) as f32;let mut f=Flow::new(n,tau);f.periodic=[false,true,true];for a in &mut f.inlet{*a=[u as f32,0.,0.]}
        for k in 0..n[2]{for j in 0..n[1]{let a=f.at(0,j,k);f.kind[a]=Cell::Inlet;let b=f.at(n[0]-1,j,k);f.kind[b]=Cell::Outlet;for i in 1..n[0]-1{let p=[i as f64+0.5-3.0*d,j as f64+0.5-3.0*d,k as f64+0.5-3.0*d];if p.iter().map(|x|x*x).sum::<f64>()<=d*d/4.0{let q=f.at(i,j,k);f.kind[q]=Cell::Body}}}}
        f.start([u as f32,0.,0.]);let t=Instant::now();let steps=4000;for q in 0..steps{f.step();if q%800==799{println!("    after {} steps {:.3}",q+1,2.0*f.force[0]/(u*u*std::f64::consts::PI*d*d/4.0))}}let e=t.elapsed().as_secs_f64();report(&format!("drag of a ball, 12 cubes across, tau {tau:.3}, {:.0} M cubes/s, {e:.0} s",(n[0]*n[1]*n[2]) as f64*steps as f64/e/1e6),2.0*f.force[0]/(u*u*std::f64::consts::PI*d*d/4.0),1.09,"")}
}
