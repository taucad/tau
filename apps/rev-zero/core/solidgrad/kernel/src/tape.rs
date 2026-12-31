//! A record of linear steps, run forwards for rates or backwards for gradients.

/// A weighted sum of earlier values.
pub(crate) type Terms = Vec<(u32, f64)>;

/// Values `0..inputs` are given. Every row adds one more.
#[derive(Clone, Debug, Default)]
pub(crate) struct Tape {
    pub inputs: usize,
    ends: Vec<usize>,
    terms: Vec<(u32, f64)>,
}

/// Three sums, one for each axis.
pub(crate) type Terms3 = [Terms; 3];

impl Tape {
    pub fn new(inputs: usize) -> Self {
        Tape {
            inputs,
            ..Default::default()
        }
    }

    /// Record a sum and return where its value is kept.
    pub fn push(&mut self, sum: &[(u32, f64)]) -> u32 {
        self.terms.extend(sum.iter().filter(|t| t.1 != 0.0));
        self.ends.push(self.terms.len());
        (self.inputs + self.ends.len() - 1) as u32
    }

    pub fn push3(&mut self, sums: &Terms3) -> [u32; 3] {
        [0, 1, 2].map(|i| self.push(&sums[i]))
    }

    fn row(&self, i: usize) -> &[(u32, f64)] {
        let start = if i == 0 { 0 } else { self.ends[i - 1] };
        &self.terms[start..self.ends[i]]
    }

    /// Every value from the inputs.
    pub fn forward(&self, inputs: &[f64]) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.inputs + self.ends.len());
        out.extend_from_slice(inputs);
        for i in 0..self.ends.len() {
            let sum = self.row(i).iter().map(|(k, w)| w * out[*k as usize]).sum();
            out.push(sum);
        }
        out
    }

    /// Gradient in the inputs from the gradient in every value.
    pub fn backward(&self, mut bar: Vec<f64>) -> Vec<f64> {
        bar.resize(self.inputs + self.ends.len(), 0.0);
        for i in (0..self.ends.len()).rev() {
            let g = bar[self.inputs + i];
            if g != 0.0 {
                for (k, w) in self.row(i) {
                    bar[*k as usize] += w * g;
                }
            }
        }
        bar.truncate(self.inputs);
        bar
    }

    pub fn len(&self) -> usize {
        self.inputs + self.ends.len()
    }
}
