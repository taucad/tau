//! Lowest modes of K x = l M x by inverse iteration on a few vectors at once. M is any symmetric `mass`.
use crate::{fe::*,mg::*};
pub fn lowest<const D:usize,const N:usize>(s:&Solver<D,N>,mass:&dyn Fn(&[f64],&mut [f64]),m:usize,shift:f64,tol:f64)->(Vec<f64>,Vec<Vec<f64>>,usize){
    let n=s.op.len();let mut steps=0;let mut seed=12345u64;
    let mut v:Vec<Vec<f64>>=(0..m).map(|_|(0..n).map(|i|{seed=seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);if s.op.free[i]{(seed>>33) as f64/2f64.powi(31)-0.5}else{0.0}}).collect()).collect();
    let mut last=vec![0.0;m]; let _=shift;
    for round in 0..60{
        let mut x:Vec<Vec<f64>>=vec![];for i in 0..m{let mut b=vec![0.0;n];mass(&v[i],&mut b);b.iter_mut().zip(&s.op.free).for_each(|(b,f)|if !f{*b=0.0});
            let mut y:Vec<f64>=if last[i]!=0.0{v[i].iter().map(|q|q/last[i]).collect()}else{vec![0.0;n]};steps+=s.solve(&b,&mut y,1e-5);x.push(y)}
        let(mut a,mut b)=(vec![vec![0.0;m];m],vec![vec![0.0;m];m]);let mut t=vec![0.0;n];
        for i in 0..m{s.op.apply(&x[i],&mut t,false);for j in 0..m{a[i][j]=dot(&t,&x[j])}mass(&x[i],&mut t);for j in 0..m{b[i][j]=dot(&t,&x[j])}}
        // a is positive definite even when b is not (buckling): solve b y = mu a y, l = 1/mu
        let(mu,y)=small(&b,&a);let mut o:Vec<usize>=(0..m).collect();o.sort_by(|p,q|mu[*q].partial_cmp(&mu[*p]).unwrap());
        let l:Vec<f64>=o.iter().map(|i|1.0/mu[*i]).collect();
        v=o.iter().map(|c|{let mut w=vec![0.0;n];for i in 0..m{axpy(&mut w,y[i][*c],&x[i])}w}).collect();
        let done=(0..m.div_ceil(2)).all(|i|(l[i]/last[i]-1.0).abs()<tol);last=l;if done&&round>1{break}
    } (last,v,steps)
}
/// p y = mu q y for small symmetric p, positive definite q: Cholesky, then Jacobi.
fn small(p:&[Vec<f64>],q:&[Vec<f64>])->(Vec<f64>,Vec<Vec<f64>>){let m=p.len();let mut l=vec![vec![0.0;m];m];
    for i in 0..m{for j in 0..=i{let s:f64=(0..j).map(|k|l[i][k]*l[j][k]).sum();l[i][j]=if i==j{(q[i][i]-s).sqrt()}else{(q[i][j]-s)/l[j][j]}}}
    let fwd=|b:&[f64]|{let mut x=b.to_vec();for i in 0..m{for k in 0..i{x[i]-=l[i][k]*x[k]}x[i]/=l[i][i]}x};
    let c:Vec<Vec<f64>>=(0..m).map(|i|fwd(&p[i])).collect();let mut a:Vec<Vec<f64>>={let t:Vec<Vec<f64>>=(0..m).map(|j|fwd(&(0..m).map(|i|c[i][j]).collect::<Vec<_>>())).collect();t};
    let mut v=vec![vec![0.0;m];m];for i in 0..m{v[i][i]=1.0}
    for _ in 0..60{for i in 0..m{for j in i+1..m{if a[i][j].abs()<1e-300{continue}let t=(a[j][j]-a[i][i])/(2.0*a[i][j]);let t=t.signum()/(t.abs()+(t*t+1.0).sqrt());let t=if t==0.0{1.0}else{t};let cs=1.0/(t*t+1.0).sqrt();let sn=t*cs;
        for k in 0..m{let(x,y)=(a[k][i],a[k][j]);a[k][i]=cs*x-sn*y;a[k][j]=sn*x+cs*y}for k in 0..m{let(x,y)=(a[i][k],a[j][k]);a[i][k]=cs*x-sn*y;a[j][k]=sn*x+cs*y}for k in 0..m{let(x,y)=(v[k][i],v[k][j]);v[k][i]=cs*x-sn*y;v[k][j]=sn*x+cs*y}}}}
    let mu=(0..m).map(|i|a[i][i]).collect();let mut y=vec![vec![0.0;m];m];for c in 0..m{for i in (0..m).rev(){let s:f64=(i+1..m).map(|k|l[k][i]*y[k][c]).sum();y[i][c]=(v[i][c]-s)/l[i][i]}}(mu,y)}
