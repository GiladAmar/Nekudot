"""Build model/nekudot.onnx: Nekudot's BiLSTM as an ONNX graph, weight for weight.

Weight sources (same architecture, same Keras weight layout):
* a tfjs layers-model directory (the pre-2.1 extension model), or
* Nakdimon v1's NakdimonV1.onnx (github.com/elazarg/nakdimon,
  spec/fixtures/NakdimonV1.onnx, MIT), the weights the extension ships.
  Its tf2onnx initializers are stored in Keras layout, so they are read
  by name (kernel, recurrent, bias numbered _3/_4/_5, _15/_16/_17, ...);
  swapping kernel and recurrent kernel would give garbage.

The graph is built by hand with ONNX ops: Gather, LSTM, MatMul and ArgMax.
No TensorFlow install is needed, and every op maps one-to-one onto the Keras
layer it replaces. That keeps parity auditable. Two architectures are supported:

Architecture: Embedding(mask_zero) -> 2x BiLSTM(merge=sum) -> Dense -> heads N/D/S.
Keras masking becomes per-row ``sequence_lens`` (count of non-zero ids). Rows are
right-padded, so this matches Keras' masked forward and backward passes exactly.

Outputs are int32 class ids (ArgMax inside the graph), so JS never copies logits.

Weights are stored as float16 and Cast to float32 inside the graph by default.
ORT constant-folds the Cast at session creation, so compute stays fp32. The file
is half the size, and the weights are bit-identical to the fp16 copy the
extension already ships (scripts/quantize_model.mjs rounds the same way).

--int8 additionally applies ORT dynamic int8 quantization (LSTM -> DynamicQuantizeLSTM,
MatMul -> MatMulInteger, per-tensor int8 weights) to the fp32 graph. On tests/new this is
2x faster in onnxruntime-web WASM and half the size, with WOR 89.59 vs 89.54 for fp32.

Usage: python -I scripts/tfjs_to_onnx.py <tfjs_model_dir | NakdimonV1.onnx> <out.onnx> [--fp32 | --int8]
Shipped model: python -I scripts/tfjs_to_onnx.py NakdimonV1.onnx model/nekudot.onnx --int8
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

OPSET = 17


def load_nakdimon_v1_weights(path: Path) -> dict[str, np.ndarray]:
    """Read NakdimonV1.onnx initializers (data only, no model code) under the Keras weight names."""
    W = {i.name: numpy_helper.to_array(i) for i in onnx.load(path).graph.initializer}

    def cell(prefix: str, k: int, r: int, b: int) -> dict[str, np.ndarray]:
        base = f"Func/model/{prefix}/PartitionedCall/input/_"
        return {"kernel": W[f"{base}{k}:0"], "recurrent_kernel": W[f"{base}{r}:0"], "bias": W[f"{base}{b}:0"]}

    weights = {f"{h}/{p}": W[f"model/{h}/{op}/ReadVariableOp:0"]
               for h in ("N", "D", "S", "dense") for p, op in (("kernel", "Tensordot"), ("bias", "BiasAdd"))}
    weights["embedding/embeddings"] = W["model/embedding/embedding_lookup/7339:0"]
    for name, args in {"bidirectional/forward_lstm/lstm_cell": ("bidirectional/forward_lstm", 3, 4, 5),
                       "bidirectional/backward_lstm/lstm_cell": ("bidirectional/backward_lstm", 15, 16, 17),
                       "bidirectional_1/forward_lstm_1/lstm_cell": ("bidirectional_1/forward_lstm_1", 27, 28, 29),
                       "bidirectional_1/backward_lstm_1/lstm_cell": ("bidirectional_1/backward_lstm_1", 39, 40, 41)}.items():
        for p, a in cell(*args).items():
            weights[f"{name}/{p}"] = a
    return {k: np.asarray(v, np.float32) for k, v in weights.items()}


def load_tfjs_weights(model_dir: Path) -> tuple[dict, dict[str, np.ndarray]]:
    """Read model.json and its float32 weight shards into named numpy arrays."""
    spec = json.loads((model_dir / "model.json").read_text())
    weights: dict[str, np.ndarray] = {}
    for group in spec["weightsManifest"]:
        buf = b"".join((model_dir / p).read_bytes() for p in group["paths"])
        offset = 0
        for w in group["weights"]:
            if w.get("quantization"):
                raise ValueError(f"{w['name']} is quantized; convert from the float32 source model")
            dtype = {"float32": np.float32, "int32": np.int32}[w["dtype"]]
            n = int(np.prod(w["shape"])) if w["shape"] else 1
            weights[w["name"]] = np.frombuffer(buf, dtype, n, offset).reshape(w["shape"])
            offset += n * np.dtype(dtype).itemsize
    return spec, weights


class GraphBuilder:
    """Tiny helper that accumulates ONNX nodes and initializers."""

    def __init__(self, fp16_storage: bool) -> None:
        self.nodes: list[onnx.NodeProto] = []
        self.inits: list[onnx.TensorProto] = []
        self.fp16 = fp16_storage
        self._n = 0

    def name(self, hint: str) -> str:
        """Return a fresh tensor name."""
        self._n += 1
        return f"{hint}_{self._n}"

    def const(self, hint: str, arr: np.ndarray) -> str:
        """Add a weight; float tensors are stored fp16 + Cast when fp16 storage is on."""
        arr = np.asarray(arr)
        if arr.dtype == np.float32 and self.fp16:
            raw = self.name(hint + "_f16")
            self.inits.append(numpy_helper.from_array(arr.astype(np.float16), raw))
            return self.op("Cast", [raw], hint, to=TensorProto.FLOAT)
        nm = self.name(hint)
        self.inits.append(numpy_helper.from_array(arr, nm))
        return nm

    def op(self, op_type: str, inputs: list[str], hint: str, n_out: int = 1, **attrs) -> str | list[str]:
        """Append a node and return its output name(s)."""
        outs = [self.name(hint) for _ in range(n_out)]
        self.nodes.append(helper.make_node(op_type, inputs, outs, **attrs))
        return outs[0] if n_out == 1 else outs


def keras_lstm_to_onnx(fw: tuple[np.ndarray, ...], bw: tuple[np.ndarray, ...]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Map Keras (kernel, recurrent, bias) pairs to ONNX bidirectional W, R, B.

    Keras orders gates i, f, c, o along the 4H axis; ONNX wants i, o, f, c.
    Keras has a single bias, so ONNX's recurrent bias half is zero.
    """
    def reorder(m: np.ndarray) -> np.ndarray:  # m: [..., 4H] in Keras order
        i, f, c, o = np.split(m, 4, axis=-1)
        return np.concatenate([i, o, f, c], axis=-1)

    W = np.stack([reorder(k).T for k, _, _ in (fw, bw)])              # [2, 4H, I]
    R = np.stack([reorder(r).T for _, r, _ in (fw, bw)])              # [2, 4H, H]
    B = np.stack([np.concatenate([reorder(b), np.zeros_like(b)]) for _, _, b in (fw, bw)])  # [2, 8H]
    return W.astype(np.float32), R.astype(np.float32), B.astype(np.float32)


def bilstm(g: GraphBuilder, x: str, w: dict[str, np.ndarray], prefix: str, seq_lens: str | None) -> str:
    """Emit a bidirectional ONNX LSTM over time-major x [T,B,I]; returns Y [T,2,B,H]."""
    def part(direction: str, p: str) -> np.ndarray:
        """Weight `p` of the forward/backward cell; cell names vary (lstm_cell, lstm_cell_4, ...)."""
        [key] = [k for k in w if k.startswith(f"{prefix}/{direction}_") and k.split("/")[-1] == p]
        return w[key]

    fw = tuple(part("forward", p) for p in ("kernel", "recurrent_kernel", "bias"))
    bw = tuple(part("backward", p) for p in ("kernel", "recurrent_kernel", "bias"))
    W, R, B = keras_lstm_to_onnx(fw, bw)
    hidden = R.shape[-1]
    attrs: dict = {"direction": "bidirectional", "hidden_size": hidden}
    inputs = [x, g.const(prefix + "_W", W), g.const(prefix + "_R", R), g.const(prefix + "_B", B)]
    if seq_lens:
        inputs.append(seq_lens)
    return g.op("LSTM", inputs, prefix + "_Y", **attrs)


def build_nekudot(w: dict[str, np.ndarray], g: GraphBuilder) -> tuple[list, list]:
    """Embedding(mask) -> 2x BiLSTM(sum) -> Dense -> N/D/S argmax heads."""
    ids = "input"
    emb = g.op("Gather", [g.const("emb", w["embedding/embeddings"]), ids], "emb_out")
    x = g.op("Transpose", [emb], "x_tbi", perm=[1, 0, 2])
    # sequence_lens = number of non-pad ids per row (rows are right-padded); at least 1.
    nz = g.op("Cast", [g.op("Greater", [ids, g.const("zero", np.array(0, np.int32))], "nz")], "nzi", to=TensorProto.INT32)
    lens = g.op("ReduceSum", [nz, g.const("ax1", np.array([1], np.int64))], "lens", keepdims=0)
    lens = g.op("Max", [lens, g.const("one", np.array(1, np.int32))], "lens1")
    for layer in ("bidirectional", "bidirectional_1"):
        y = bilstm(g, x, w, layer, lens)
        x = g.op("ReduceSum", [y, g.const("ax_dir", np.array([1], np.int64))], layer + "_sum", keepdims=0)  # merge_mode=sum
    h = g.op("Transpose", [x], "h_bth", perm=[1, 0, 2])
    h = g.op("Add", [g.op("MatMul", [h, g.const("dense_k", w["dense/kernel"])], "d"), g.const("dense_b", w["dense/bias"])], "dense")
    outputs = []
    for head in ("N", "D", "S"):
        logits = g.op("Add", [g.op("MatMul", [h, g.const(head + "_k", w[f"{head}/kernel"])], head + "_m"),
                              g.const(head + "_b", w[f"{head}/bias"])], head + "_logits")
        am = g.op("ArgMax", [logits], head + "_am", axis=-1, keepdims=0)
        g.nodes.append(helper.make_node("Cast", [am], [head], to=TensorProto.INT32))
        outputs.append(helper.make_tensor_value_info(head, TensorProto.INT32, ["batch", "time"]))
    inputs = [helper.make_tensor_value_info("input", TensorProto.INT32, ["batch", "time"])]
    return inputs, outputs


def main(argv: list[str]) -> None:
    """CLI entry point."""
    src, dst = Path(argv[0]), Path(argv[1])
    w = load_nakdimon_v1_weights(src) if src.suffix == ".onnx" else load_tfjs_weights(src)[1]
    int8 = "--int8" in argv
    g = GraphBuilder(fp16_storage="--fp32" not in argv and not int8)
    inputs, outputs = build_nekudot(w, g)
    graph = helper.make_graph(g.nodes, "nekudot", inputs, outputs, g.inits)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", OPSET)], producer_name="tfjs_to_onnx.py")
    model.ir_version = 8  # loadable by onnxruntime-web >= 1.14
    onnx.checker.check_model(model, full_check=True)
    onnx.save(model, dst)
    if int8:
        from onnxruntime.quantization import QuantType, quantize_dynamic
        quantize_dynamic(dst, dst, op_types_to_quantize=["LSTM", "MatMul"], weight_type=QuantType.QInt8)
    print(f"{dst}: {dst.stat().st_size / 1e6:.2f} MB, {len(g.nodes)} nodes")


if __name__ == "__main__":
    main(sys.argv[1:])
