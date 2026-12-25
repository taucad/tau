import Foundation
import MLX

/// A ModernBERT encoder of 32 million weights with one number as its answer: how well an option fits a question.
/// Four bits a weight.
struct Encoder {
    private static let heads = 6
    private static let groupSize = 64
    private static let bits = 4
    /// How far a token looks in the layers that look nearby.
    private static let reach = 64

    let tokenizer: Tokenizer
    private let weights: [String: MLXArray]
    private let layers: Int

    init(contentsOf url: URL) throws {
        var weights = try loadArrays(url: url)
        guard let bytes = weights.removeValue(forKey: "tokenizer.bytes"), let merges = weights.removeValue(forKey: "tokenizer.merges")
        else { throw DeciderError.damaged }
        tokenizer = Tokenizer(bytes: bytes.asArray(UInt16.self), merges: merges.flattened().asArray(UInt16.self))
        self.weights = weights
        layers = weights.keys.count { $0.hasPrefix("layers.") && $0.hasSuffix("attn.Wo.weight") }
        guard layers > 0 else { throw DeciderError.damaged }
        try checkedEval(Array(weights.values))
    }

    /// One score for each row of tokens. The rows may differ in length.
    func scores(_ rows: [[Int32]]) throws -> [Float] {
        let length = rows.map(\.count).max() ?? 0
        let ids = MLXArray(rows.flatMap { $0 + Array(repeating: Tokenizer.padding, count: length - $0.count) }, [rows.count, length])
        let real = MLXArray(rows.flatMap { row in (0 ..< length).map { $0 < row.count } }, [rows.count, length])
        let everywhere = real[0..., .newAxis, .newAxis, 0...]
        let place = MLXArray(0 ..< Int32(length))
        let nearby = logicalAnd(everywhere, abs(place[0..., .newAxis] - place[.newAxis, 0...]) .<= Self.reach)

        let table = "embeddings.tok_embeddings"
        var x = try dequantized(
            weight("\(table).weight")[ids], scales: weight("\(table).scales")[ids], biases: weight("\(table).biases")[ids],
            groupSize: Self.groupSize, bits: Self.bits)
        x = try norm("embeddings.norm", x)
        for layer in 0 ..< layers {
            let name = "layers.\(layer)"
            // The first layer's input is normal already.
            let input = layer == 0 ? x : try norm("\(name).attn_norm", x)
            x = try x + attention(name, input, mask: layer.isMultiple(of: 3) ? everywhere : nearby)
            let (gate, value) = try linear("\(name).mlp.Wi", norm("\(name).mlp_norm", x)).split(axis: -1)
            x = try x + linear("\(name).mlp.Wo", gelu(gate) * value)
        }
        x = try norm("final_norm", x)

        // In full precision, because half would overflow on a long text.
        let counted = real[0..., 0..., .newAxis].asType(.float32)
        x = (x * counted).sum(axis: 1) / counted.sum(axis: 1)
        x = try norm("head.norm", gelu(linear("head.dense", x)))
        let answer = try (x.asType(.float32) * weight("head.out.weight")).sum(axis: -1) + weight("head.out.bias")
        try checkedEval(answer)
        return answer.asArray(Float.self)
    }

    private func attention(_ name: String, _ x: MLXArray, mask: MLXArray) throws -> MLXArray {
        let (rows, length, width) = (x.dim(0), x.dim(1), x.dim(2))
        let size = width / Self.heads
        let parts = try linear("\(name).attn.Wqkv", x).split(parts: 3, axis: -1)
            .map { $0.reshaped(rows, length, Self.heads, size).transposed(0, 2, 1, 3) }
        func turned(_ x: MLXArray) -> MLXArray {
            MLXFast.RoPE(x, dimensions: size, traditional: false, base: 160_000, scale: 1, offset: 0)
        }
        let seen = MLXFast.scaledDotProductAttention(
            queries: turned(parts[0]), keys: turned(parts[1]), values: parts[2], scale: 1 / Float(size).squareRoot(), mask: mask)
        return try linear("\(name).attn.Wo", seen.transposed(0, 2, 1, 3).reshaped(rows, length, width))
    }

    private func linear(_ name: String, _ x: MLXArray) throws -> MLXArray {
        try quantizedMM(
            x, weight("\(name).weight"), scales: weight("\(name).scales"), biases: weight("\(name).biases"),
            transpose: true, groupSize: Self.groupSize, bits: Self.bits)
    }

    private func norm(_ name: String, _ x: MLXArray) throws -> MLXArray {
        try MLXFast.layerNorm(x, weight: weight("\(name).weight"), bias: weights["\(name).bias"], eps: 1e-5)
    }

    private func gelu(_ x: MLXArray) -> MLXArray { x * (1 + erf(x / Float(2).squareRoot())) / 2 }

    private func weight(_ name: String) throws -> MLXArray {
        guard let weight = weights[name] else { throw DeciderError.damaged }
        return weight
    }
}
