How `Sources/Decider/decider.safetensors` was made. Nothing here is part of the app. [docs/decider.md](../../../docs/decider.md) explains it.

```sh
pip install torch transformers sentence-transformers datasets 'mlx[cpu]'
cargo build --release --example adjust --example command --manifest-path ../../../core/Cargo.toml
export ADJUST=../../../core/target/release/examples/adjust   # the app's own readers, which write the questions
export COMMAND=../../../core/target/release/examples/command
python adjust.py > adjustments.jsonl
python commands.py > commands.jsonl
python train.py cross-encoder/ettin-reranker-32m-v1 out 9000 6000 13000 9000 1 4 5e-5   # 45 minutes on four cores
python convert.py out ../Sources/Decider/decider.safetensors 4
```
