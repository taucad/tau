How `Sources/Decider/decider.safetensors` was made. Nothing here is part of the app. [docs/decider.md](../../../docs/decider.md) explains it.

```sh
pip install torch transformers sentence-transformers datasets 'mlx[cpu]'
cargo build --release --example adjust --example command --manifest-path ../../../core/Cargo.toml
export ADJUST=../../../core/target/release/examples/adjust   # the app's own readers, which write the questions
export COMMAND=../../../core/target/release/examples/command
python adjust.py > adjustments.jsonl
python commands.py > commands.jsonl
python kernel_choice.py > kernel_choice.jsonl
python train.py cross-encoder/ettin-reranker-32m-v1 one 9000 6000 13000 9000 0 1 4 5e-5     # 45 minutes on four cores
python train.py cross-encoder/ettin-reranker-32m-v1 two 12000 6000 13000 12000 0 1 4 5e-5   # 55 minutes
python average.py one two start
python train.py start three 3000 1800 3500 3500 4500 1 4 2e-5                             # adds the kernel question
python convert.py three-900,three ../Sources/Decider/decider.safetensors 4
```

`convert.py` averages the runs it is given. The average had more right on every set than the second run alone. Every run in an average must have seen every set: weights that never saw the commands spoil them. `three` starts from weights that knew every other set, so a small share of each keeps them. `train.py` saves its state every 300 steps; the average of the state after 900 and the last one was the best of six averages. `commands.py` was improved between the two runs, so a repeat of the first will differ a little.
