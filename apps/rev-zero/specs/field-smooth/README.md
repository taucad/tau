# One cube bounds the whole grid

The solver's smoother (`App/Analysis/Metal/Field.metal`, and `Cpu` in `core/analysis`) must know a number that the largest eigenvalue of `D⁻¹K` does not pass, `K` being the stiffness of the grid and `D` its diagonal blocks. Too small a number and it makes errors grow. `Smooth.lean` proves that the number for a single full cube is one for every grid.

| Theorem             | In plain words                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `bounded`           | If a cube's work is at most `most` times that of its own diagonal, the same holds for any sum of cubes, each as full as it likes |
| `bounded_with_film` | The same with a film on the surface, which is in the diagonal whole                                                              |

It assumes that the bound holds for the one cube. The core checks that for each material by elimination, and adds a thousandth for single precision. That is a calculation, not a proof. That the sums in the shaders are the sums in the file was checked by reading, not by a tool.

## Run it

```sh
scripts/specs.sh quick
```
