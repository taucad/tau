//! Small full matrices, a row after the other.

/// The sizes of a symmetric matrix and the ways that belong to them, one in each column (Jacobi).
pub(crate) fn spread_out(matrix: &[f64], n: usize) -> (Vec<f64>, Vec<f64>) {
    let mut m = matrix.to_vec();
    let mut ways: Vec<f64> = (0..n * n).map(|i| if i / n == i % n { 1.0 } else { 0.0 }).collect();
    for _ in 0..60 {
        let mut turned = false;
        for i in 0..n {
            for j in i + 1..n {
                let (a, b, off) = (m[i * n + i], m[j * n + j], m[i * n + j]);
                if off == 0.0 || off.abs() <= 1e-17 * (a.abs() + b.abs()) {
                    continue;
                }
                turned = true;
                let t = (b - a) / (2.0 * off);
                let t = if t < 0.0 { -1.0 } else { 1.0 } / (t.abs() + (t * t + 1.0).sqrt());
                let cos = 1.0 / (t * t + 1.0).sqrt();
                let sin = t * cos;
                let turn = |v: &mut [f64], p: usize, q: usize| (v[p], v[q]) = (cos * v[p] - sin * v[q], sin * v[p] + cos * v[q]);
                for k in 0..n {
                    turn(&mut m, k * n + i, k * n + j);
                }
                for k in 0..n {
                    turn(&mut m, i * n + k, j * n + k);
                    turn(&mut ways, k * n + i, k * n + j);
                }
            }
        }
        if !turned {
            break;
        }
    }
    ((0..n).map(|i| m[i * n + i]).collect(), ways)
}

/// The mixes `c` for which `top c = size * base c`, the largest size first, each with `c base c = 1`. `base` never gives
/// less than nothing, and what it hardly feels is left out, so there may be fewer than `n`.
pub(crate) fn best(top: &[f64], base: &[f64], n: usize) -> Vec<(f64, Vec<f64>)> {
    // Measured by its own diagonal first, so that no vector counts for more because it is longer.
    let scale: Vec<f64> = (0..n).map(|i| if base[i * n + i] > 0.0 { base[i * n + i].sqrt().recip() } else { 0.0 }).collect();
    let scaled = |m: &[f64]| -> Vec<f64> { (0..n * n).map(|i| m[i] * scale[i / n] * scale[i % n]).collect() };
    let (sizes, ways) = spread_out(&scaled(base), n);
    let kept: Vec<usize> = (0..n).filter(|i| sizes[*i] > 1e-10).collect();
    let many = kept.len();
    // Each kept way, made so long that the base gives 1 for it.
    let way = |i: usize, k: usize| ways[i * n + kept[k]] / sizes[kept[k]].sqrt();
    let top = scaled(top);
    let half: Vec<f64> = (0..n * many).map(|q| (0..n).map(|j| top[q / many * n + j] * way(j, q % many)).sum()).collect();
    let inner: Vec<f64> = (0..many * many).map(|q| (0..n).map(|i| way(i, q / many) * half[i * many + q % many]).sum()).collect();
    let (sizes, turns) = spread_out(&inner, many);
    let mut order: Vec<usize> = (0..many).collect();
    order.sort_by(|a, b| sizes[*b].total_cmp(&sizes[*a]));
    order
        .into_iter()
        .map(|c| (sizes[c], (0..n).map(|i| scale[i] * (0..many).map(|k| way(i, k) * turns[k * many + c]).sum::<f64>()).collect()))
        .collect()
}
