//! The matrices of one cube of side 1. Every cube is alike, so there is one of each for a material.
pub type M24=[[f64;24];24]; pub type M8=[[f64;8];8];
pub const CORNER:[[usize;3];8]=[[0,0,0],[1,0,0],[0,1,0],[1,1,0],[0,0,1],[1,0,1],[0,1,1],[1,1,1]];
/// Gradient of corner i's shape function at p in [-1,1]^3, for a cube of side 1.
pub fn grad(i:usize,p:[f64;3])->[f64;3]{
    let s:[f64;3]=std::array::from_fn(|a| if CORNER[i][a]==1 {1.0} else {-1.0});
    let l:[f64;3]=std::array::from_fn(|a| 0.5*(1.0+s[a]*p[a]));
    [s[0]*l[1]*l[2], l[0]*s[1]*l[2], l[0]*l[1]*s[2]]
}
pub fn gauss()->Vec<[f64;3]>{let g=1.0/3f64.sqrt();let mut v=vec![];for z in [-g,g]{for y in [-g,g]{for x in [-g,g]{v.push([x,y,z])}}}v}
/// Stress from strain (xx,yy,zz,yz,zx,xy; engineering shear).
pub fn hooke(e:f64,nu:f64)->[[f64;6];6]{
    let l=e*nu/((1.0+nu)*(1.0-2.0*nu)); let m=e/(2.0*(1.0+nu)); let mut d=[[0.0;6];6];
    for i in 0..3{for j in 0..3{d[i][j]=l+if i==j{2.0*m}else{0.0}} d[i+3][i+3]=m} d
}
pub fn bmat(g:[f64;3])->[[f64;3];6]{[[g[0],0.,0.],[0.,g[1],0.],[0.,0.,g[2]],[0.,g[2],g[1]],[g[2],0.,g[0]],[g[1],g[0],0.]]}
/// Stiffness. With `bubbles`, three inner modes for each direction (Wilson, Taylor) are worked out and
/// removed again: without them a cube cannot bend, and one layer of cubes is far too stiff.
pub fn elastic(e:f64,nu:f64,bubbles:bool)->M24{
    let d=hooke(e,nu); let n=if bubbles{33}else{24}; let mut k=vec![vec![0.0;n];n];
    for p in gauss(){
        let mut b=vec![[0.0;6];n];
        for i in 0..8{let m=bmat(grad(i,p));for c in 0..3{for r in 0..6{b[3*i+c][r]=m[r][c]}}}
        if bubbles{for a in 0..3{let mut g=[0.0;3];g[a]=-4.0*p[a];let m=bmat(g);for c in 0..3{for r in 0..6{b[24+3*a+c][r]=m[r][c]}}}}
        for i in 0..n{for j in 0..n{let mut s=0.0;for r in 0..6{for t in 0..6{s+=b[i][r]*d[r][t]*b[j][t]}} k[i][j]+=s/8.0}}
    }
    for q in (24..n).rev(){let piv=k[q][q];for i in 0..q{let f=k[i][q]/piv;for j in 0..q{let v=k[q][j];k[i][j]-=f*v}}}
    std::array::from_fn(|i|std::array::from_fn(|j|k[i][j]))
}
pub fn scalar()->M8{ let mut k=[[0.0;8];8];
    for p in gauss(){for i in 0..8{for j in 0..8{let(a,b)=(grad(i,p),grad(j,p));k[i][j]+=(a[0]*b[0]+a[1]*b[1]+a[2]*b[2])/8.0}}} k}
/// d N_i/d x_a * d N_j/d x_b, for the geometric stiffness.
pub fn pairs()->[[M8;3];3]{ let mut k=[[[[0.0;8];8];3];3];
    for p in gauss(){for i in 0..8{for j in 0..8{let(u,v)=(grad(i,p),grad(j,p));for a in 0..3{for b in 0..3{k[a][b][i][j]+=u[a]*v[b]/8.0}}}}} k}
