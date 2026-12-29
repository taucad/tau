use trial::{*,element::*,fe::*,mg::*,eigen::*}; use std::{f64::consts::PI,time::Instant};
fn beam(nz:usize,bubbles:bool)->(f64,f64,usize,usize,f64){ // steel, 100 x 10 x 10, 100 N down at the end
    let h=10.0/nz as f64;let g=Grid{n:[10*nz,nz,nz],h};let fill=vec![1.0;g.cells()];let(e,nu)=(210e3,0.3);let mut fixed=vec![false;g.nodes()*3];let mut b=vec![0.0;g.nodes()*3];
    let w=100.0/(nz*nz) as f64;g.each_node(|n,p|{if p[0]==0.0{fixed[3*n]=true;fixed[3*n+1]=true;fixed[3*n+2]=true} if (p[0]-100.0).abs()<1e-9{let s=|x:f64|if x<1e-9||x>10.0-1e-9{0.5}else{1.0};b[3*n+2]=-w*s(p[1])*s(p[2])}});
    let t=Instant::now();let s=Solver::<3,24>::new(g,&fill,&elastic(e,nu,bubbles),&fixed);let mut u=vec![0.0;b.len()];let it=s.solve(&b,&mut u,1e-8);let tip=-u[3*g.node(g.n[0],nz/2,nz/2)+2];
    let i=1e4/12.0;(tip,100.0*1e6/(3.0*e*i)+100.0*100.0/(5.0/6.0*e/2.6*100.0),it,b.len(),t.elapsed().as_secs_f64())}
fn main(){
    println!("{:<58} {:>12} {:>12} {:<7} {:>8}","what","measured","known","unit","off");
    for (nz,b) in [(1,false),(2,false),(4,false),(1,true),(2,true),(4,true),(8,true),(16,true)]{let(x,y,it,n,t)=beam(nz,b);report(&format!("bending, {nz} cubes thick{}, {n} unknowns, {it} steps, {t:.2} s",if b{""}else{" (plain cubes)"}),x,y,"mm")}
    // hole in a wide plate: 120 x 60, hole 12, thick 3, pulled at 100 MPa. d/W=0.2: Kt gross 3.14 (Howland)
    for h in [1.5,0.75,0.375]{let g=Grid{n:[(120.0/h) as usize,(60.0/h) as usize,(3.0/h) as usize],h};let fill=g.fill(6,|p|(p[0]-60.0).hypot(p[1]-30.0)>6.0);let mut fixed=vec![false;g.nodes()*3];let mut b=vec![0.0;g.nodes()*3];
        g.each_node(|n,p|{let e=|x:f64,m:f64|if x<1e-9||x>m-1e-9{0.5}else{1.0};let f=100.0*h*h*e(p[1],60.0)*e(p[2],3.0);if p[0]<1e-9{b[3*n]=-f}if p[0]>120.0-1e-9{b[3*n]=f}
            if p[2]<1e-9&&(p[1]<1e-9&&(p[0]<1e-9||p[0]>120.0-1e-9)){fixed[3*n+2]=true;fixed[3*n+1]=true;if p[0]<1e-9{fixed[3*n]=true}}if p[0]<1e-9&&p[1]>60.0-1e-9&&p[2]<1e-9{fixed[3*n+2]=true}});
        let t=Instant::now();let s=Solver::<3,24>::new(g,&fill,&elastic(210e3,0.3,true),&fixed);let mut u=vec![0.0;b.len()];let it=s.solve(&b,&mut u,1e-8);let st=stress(&g,&fill,210e3,0.3,&u,None);
        let c=(g.n[0]/2,(24.0/h) as usize,g.n[2]/2);let raw=(0..c.1).map(|j|(st[g.cell(c.0,j,c.2)][0],fill[g.cell(c.0,j,c.2)])).filter(|x|x.1>0.99).map(|x|x.0).fold(0.0,f64::max);
        // straight line through the last two full cubes, taken to the edge
        let j=c.1-1;let(s1,s2,s3)=(st[g.cell(c.0,j,c.2)][0],st[g.cell(c.0,j-1,c.2)][0],st[g.cell(c.0,j-2,c.2)][0]);let edge=1.875*s1-1.25*s2+0.375*s3;
        report(&format!("hole in a plate, cube {h} mm, {it} steps, {:.2} s: middle of cube",t.elapsed().as_secs_f64()),raw/100.0,3.14,"x");report("    the same, carried on to the edge",edge/100.0,3.14,"x");
        if h==0.375{save("hole",&[g.n[1],g.n[0]],&(0..g.n[0]*g.n[1]).map(|c|mises(&st[c+g.n[0]*g.n[1]*(g.n[2]/2)]) as f32).collect::<Vec<_>>())}}
    // heat through a pipe wall: r 10..20, 100 K; and the same sum gives a capacitor
    for h in [1.0,0.5,0.25]{let n=(44.0/h) as usize;let g=Grid{n:[n,n,2],h};let r=|p:[f64;3]|(p[0]-22.0).hypot(p[1]-22.0);let fill=g.fill(6,|p|r(p)<20.0+1.5*h&&r(p)>10.0-1.5*h);
        let mut fixed=vec![false;g.nodes()];let mut x=vec![0.0;g.nodes()];g.each_node(|m,p|{let q=r(p);if q<=10.0{fixed[m]=true;x[m]=100.0*(20f64/q.max(1.0)).ln()/2f64.ln()}else if q>=20.0{fixed[m]=true;x[m]=100.0*(20.0/q).ln()/2f64.ln()}});
        // the walls are held on the nearest nodes at the value the field has there; flow is the reaction
        let s=Solver::<1,8>::new(g,&fill,&scalar(),&fixed);let b=vec![0.0;x.len()];let it=s.solve(&b,&mut x,1e-9);let mut y=vec![0.0;x.len()];s.op.apply(&x,&mut y,true);
        // through a circle at r=15: from the solution itself
        let mut q=0.0;let m=720;for a in 0..m{let t=2.0*PI*a as f64/m as f64;let at=|r:f64|{let p=[(22.0+r*t.cos())/h,(22.0+r*t.sin())/h];let(i,j)=(p[0] as usize,p[1] as usize);let(u,v)=(p[0]-i as f64,p[1]-j as f64);x[g.node(i,j,1)]*(1.-u)*(1.-v)+x[g.node(i+1,j,1)]*u*(1.-v)+x[g.node(i,j+1,1)]*(1.-u)*v+x[g.node(i+1,j+1,1)]*u*v};q-=(at(16.0)-at(14.0))/2.0*15.0*2.0*PI/m as f64}
        report(&format!("heat through a pipe wall, cube {h} mm, {it} steps"),q,2.0*PI*100.0/2f64.ln(),"W/m k")}
    // held at both ends and warmed by 50 K: aluminium
    {let g=Grid{n:[40,8,8],h:1.0};let fill=vec![1.0;g.cells()];let(e,nu,al)=(68.9e3,0.33,23.6e-6);let mut fixed=vec![false;g.nodes()*3];g.each_node(|n,p|{if p[0]==0.0||p[0]==40.0{fixed[3*n]=true}if p[1]==0.0{fixed[3*n+1]=true}if p[2]==0.0{fixed[3*n+2]=true}});
        let th=vec![50.0;g.nodes()];let b=expansion(&g,&fill,e,nu,al,&th);let s=Solver::<3,24>::new(g,&fill,&elastic(e,nu,true),&fixed);let mut u=vec![0.0;b.len()];s.solve(&b,&mut u,1e-9);let st=stress(&g,&fill,e,nu,&u,Some((&th,al)));report("held bar warmed by 50 K, stress",-st[g.cell(20,4,4)][0],e*al*50.0,"MPa")}
    // how it rings: steel strip 100 x 10 x 5 held at one end
    for nz in [2,4]{let h=5.0/nz as f64;let g=Grid{n:[20*nz,2*nz,nz],h};let fill=vec![1.0;g.cells()];let(e,nu,rho)=(210e3,0.3,7.85e-9);let mut fixed=vec![false;g.nodes()*3];g.each_node(|n,p|if p[0]==0.0{for d in 0..3{fixed[3*n+d]=true}});
        let s=Solver::<3,24>::new(g,&fill,&elastic(e,nu,true),&fixed);let mut m=vec![0.0;g.nodes()];for k in 0..g.n[2]{for j in 0..g.n[1]{for i in 0..g.n[0]{for c in CORNER{m[g.node(i+c[0],j+c[1],k+c[2])]+=rho*h*h*h/8.0}}}}
        let t=Instant::now();let(l,_,it)=lowest(&s,&|x,y|{for i in 0..x.len(){y[i]=x[i]*m[i/3]}},5,0.0,1e-7);let f=|q:f64,t:f64|q*q/(2.0*PI)*(e*t*t/(12.0*rho*1e8)).sqrt();
        report(&format!("rings, first, {nz} cubes thick, {it} steps, {:.2} s",t.elapsed().as_secs_f64()),l[0].sqrt()/2.0/PI,f(1.8751,5.0),"Hz");report("    sideways",l[1].sqrt()/2.0/PI,f(1.8751,10.0),"Hz");report("    second",l[2].sqrt()/2.0/PI,f(4.6941,5.0),"Hz")}
    // when it buckles: steel strut 100 x 4 x 2, one end free
    {let nz=4;let h=0.5;let g=Grid{n:[200,8,nz],h};let fill=vec![1.0;g.cells()];let(e,nu)=(210e3,0.3);let mut fixed=vec![false;g.nodes()*3];let mut b=vec![0.0;g.nodes()*3];g.each_node(|n,p|{let s=|x:f64,m:f64|if x<1e-9||x>m-1e-9{0.5}else{1.0};if p[0]==0.0{for d in 0..3{fixed[3*n+d]=true}}if p[0]>99.99{b[3*n]=-s(p[1],4.0)*s(p[2],2.0)/32.0}});
        let t=Instant::now();let s=Solver::<3,24>::new(g,&fill,&elastic(e,nu,true),&fixed);let mut u=vec![0.0;b.len()];s.solve(&b,&mut u,1e-8);let st=stress(&g,&fill,e,nu,&u,None);let pr=pairs();
        let geo=|x:&[f64],y:&mut [f64]|{y.fill(0.0);for k in 0..g.n[2]{for j in 0..g.n[1]{for i in 0..g.n[0]{let q=st[g.cell(i,j,k)];let sg=[[q[0],q[5],q[4]],[q[5],q[1],q[3]],[q[4],q[3],q[2]]];let ns:[usize;8]=std::array::from_fn(|a|{let c=CORNER[a];g.node(i+c[0],j+c[1],k+c[2])});
            for a in 0..8{for c in 0..8{let mut w=0.0;for r in 0..3{for t in 0..3{w-=sg[r][t]*pr[r][t][a][c]*h}}for d in 0..3{y[3*ns[a]+d]+=w*x[3*ns[c]+d]}}}}}}};
        let(l,_,it)=lowest(&s,&geo,3,0.0,1e-6);report(&format!("buckles, {it} steps, {:.2} s",t.elapsed().as_secs_f64()),l[0],PI*PI*e*(4.0*8.0/12.0)/(4.0*1e4),"N")}
    // a closed box of air: 200 x 100 x 100 mm, first tones
    {let g=Grid{n:[40,20,20],h:5.0};let mut fill=vec![1.0;g.cells()];fill[0]=1.0;let mut fixed=vec![false;g.nodes()];g.each_node(|n,p|if p[0]==0.0{fixed[n]=true});let s=Solver::<1,8>::new(g,&fill,&scalar(),&fixed);let mut m=vec![0.0;g.nodes()];for k in 0..20{for j in 0..20{for i in 0..40{for c in CORNER{m[g.node(i+c[0],j+c[1],k+c[2])]+=125.0/8.0}}}}
        let(l,_,_)=lowest(&s,&|x,y|{for i in 0..x.len(){y[i]=x[i]*m[i]}},4,0.0,1e-7);report("tone of a box of air open at one side (quarter wave)",l[0].sqrt()*343e3/2.0/PI,343e3/800.0,"Hz")}
}
