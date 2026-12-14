---
tscircuit: minor
---

Eight footprinter parts whose tscircuit body was the wrong kind of part now render with a KiCad pack model, reached by kind, name and pad fit: a non-polarised `radial` capacitor shows a ceramic disc (`radial_p2.5mm` the 2.5 mm one), a polarised `radial` or `electrolytic_p5mm_d10mm` a 10 mm can, `axial` on a resistor an upright banded resistor, `melf` a MELF diode with its band on the cathode, `led5050` an RGB 5050 LED, `cap1206_polarized` a tantalum capacitor and `to92` a TO-92 transistor. A capacitor's polarity is read from footprinter's parser three ways, so `<capacitor polarized footprint='electrolytic_p2mm'>` takes the polarised can footprinter's parse dropped its polarity from, and a non-polarised capacitor never takes a polarised model. An LED or diode with more than two pads pairs its model by pin number. The KiCad pack is 2026.12.7 and grows by about 0.5 MB, so cached board renders are converted again.
