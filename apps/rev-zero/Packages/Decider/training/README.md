How `Sources/Decider/decider.safetensors` was made. Nothing here is part of the app. [docs/decider.md](../../../docs/decider.md) explains it.

```sh
pip install torch transformers sentence-transformers datasets 'mlx[cpu]'
cargo build --release --example adjust --example command --manifest-path ../../../core/Cargo.toml
export ADJUST=../../../core/target/release/examples/adjust   # the app's own readers, which write the questions
export COMMAND=../../../core/target/release/examples/command
python adjust.py > adjustments.jsonl
python commands.py > commands.jsonl
python kernel_choice.py > kernel_choice.jsonl
python examples.py > examples.jsonl
python meant.py > meant.jsonl
python train.py cross-encoder/ettin-reranker-32m-v1 one 1 4 5e-5 data=9000 public=6000 adjust=13000 commands=9000                  # 45 minutes on four cores
python train.py cross-encoder/ettin-reranker-32m-v1 two 1 4 5e-5 data=12000 public=6000 adjust=13000 commands=12000   # 55 minutes
python train.py one,two three 1 4 2e-5 data=3000 public=1800 adjust=3500 commands=3500 kernel_choice=4500       # adds the kernel question
python train.py three-early,three four 1 4 2e-5 data=3500 public=1800 adjust=3500 commands=3500 kernel_choice=2500 meant=6500 examples=4500
python train.py four five 1 4 1.5e-5 data=3500 public=1800 adjust=4500 commands=3500 kernel_choice=2500 meant=8000 examples=3500   # 30 minutes
python convert.py five-early,five ../Sources/Decider/decider.safetensors 4
```

`train.py` takes a share of rows for every set, and also saves its state after two thirds of the way as `<out>-early`. `convert.py` averages the runs it is given: a late state and the last one were often better together than either alone. Every run in an average must have seen every set, because weights that never saw one spoil it. A run that adds a question starts from weights that knew the others, so a small share of each keeps them.

The weights in the app were made in these steps, but not to the letter: the training texts were improved between the runs, `three-early` was its state after 900 steps, and the shares of `four` are about right. A repeat will differ a little.
