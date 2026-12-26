How `Sources/Decider/decider.safetensors` was made. Nothing here is part of the app. [docs/decider.md](../../../docs/decider.md) explains it.

```sh
pip install torch transformers sentence-transformers datasets 'mlx[cpu]'
cargo build --release --example adjust --manifest-path ../../../core/Cargo.toml
export ADJUST=../../../core/target/release/examples/adjust   # the app's own reader, which writes the questions
python adjust.py > adjustments.jsonl
python train.py cross-encoder/ettin-reranker-32m-v1 out 9000 6000 13000 1 4 5e-5   # 45 minutes on four cores
python convert.py out ../Sources/Decider/decider.safetensors 4
```
