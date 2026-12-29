//! A trial of one engine for fields inside a part: a grid of cubes, no mesh, no assembled matrix.
//! Shapes enter only as "how full is each cube". Millimetres, newtons, megapascals, tonnes, seconds, kelvin.
pub mod element; pub mod fe; pub mod mg; pub mod eigen; pub mod lbm;
use std::io::Write;
pub fn save(name:&str, shape:&[usize], v:&[f32]) { // .npy, C order
    std::fs::create_dir_all("out").unwrap();
    let dims=shape.iter().map(|d|d.to_string()).collect::<Vec<_>>().join(",");
    let mut h=format!("{{'descr':'<f4','fortran_order':False,'shape':({dims},),}}");
    while (h.len()+11)%64!=0 {h.push(' ')} h.push('\n');
    let mut f=std::io::BufWriter::new(std::fs::File::create(format!("out/{name}.npy")).unwrap());
    f.write_all(b"\x93NUMPY\x01\x00").unwrap(); f.write_all(&(h.len() as u16).to_le_bytes()).unwrap(); f.write_all(h.as_bytes()).unwrap();
    for x in v {f.write_all(&x.to_le_bytes()).unwrap()}
}
pub fn report(what:&str, got:f64, want:f64, unit:&str) {
    println!("{what:<58} {got:>12.5} {want:>12.5} {unit:<7} {:>+7.2}%", 100.0*(got/want-1.0));
}
