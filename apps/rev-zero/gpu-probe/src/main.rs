#[path="../../core/src/field_passes.rs"] mod field_passes;
#[path="../../core/src/field_work.rs"] #[allow(dead_code)] mod field_work;
uniffi::setup_scaffolding!();
use field_work::*; use std::{io::{Read,Write},process::*,time::Instant};
fn main(){let a:Vec<String>=std::env::args().collect();for (mm,batch) in [(1.0,"1"),(1.0,"4"),(1.0,"16"),(0.5,"4"),(0.25,"2")]{let t=Instant::now();let w=field_bench(mm).unwrap();let l=w.lists().unwrap();println!("{mm} mm: {} unknowns, set up in {:.3} s, batches of {batch}",w.unknowns(),t.elapsed().as_secs_f64());
 let mut child=Command::new(&a[1]).args([&a[2],batch]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();let mut i=child.stdin.take().unwrap();let mut o=child.stdout.take().unwrap();
 let mut m:Vec<u8>=vec![];macro_rules! n{($v:expr)=>{{m.extend(($v as u32).to_le_bytes());}}}macro_rules! d{($v:expr)=>{{n!($v.len());m.extend(&$v);}}}
 n!(l.unknowns);n!(l.levels.len());for v in &l.levels{n!(v.points);d!(v.cubes);d!(v.around);d!(v.inverse);d!(v.film);d!(v.parents);d!(v.children);d!(v.matrices)}n!(l.passes.len());for p in &l.passes{n!(p.kernel);n!(p.level);m.extend(p.a.to_le_bytes());m.extend(p.b.to_le_bytes());n!(p.is_swapped)}i.write_all(&m).unwrap();
 for good in [1e-3,1e-6]{let t=Instant::now();w.begin(good).unwrap();let(mut total,mut rounds)=(0,0);while let Some(r)=w.round().unwrap(){i.write_all(&(r.share as f32).to_le_bytes()).unwrap();i.write_all(&(r.is_fresh as u32).to_le_bytes()).unwrap();i.write_all(&(r.right.len() as u32).to_le_bytes()).unwrap();i.write_all(&r.right).unwrap();i.flush().unwrap();let mut n=[0u8;4];o.read_exact(&mut n).unwrap();let mut b=vec![0u8;r.right.len()];o.read_exact(&mut b).unwrap();let s=u32::from_le_bytes(n);total+=s;rounds+=1;w.take(b,s).unwrap()}
  println!("  to {good}: {total} steps, {rounds} rounds, {:.3} s, {:.9} mm",t.elapsed().as_secs_f64(),w.gives().unwrap());if batch=="4"{let t=Instant::now();w.solve_here(good).unwrap();println!("  processor alone: {:.3} s, {:.9} mm",t.elapsed().as_secs_f64(),w.gives().unwrap())}}
 let _=child.kill();let _=child.wait();}}
