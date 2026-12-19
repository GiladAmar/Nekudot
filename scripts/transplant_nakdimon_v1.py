"""Transplant Nakdimon v1 weights into the extension's tfjs model format.

The extension's model has exactly the Nakdimon architecture (43-token embedding,
two summed BiLSTM(400) layers, Dense(400), heads N/16, D/3, S/4) but older,
weaker weights. Nakdimon v1 ships as ONNX (github.com/elazarg/nakdimon,
spec/fixtures/NakdimonV1.onnx, MIT). Its initializers are stored in Keras
layout, so this is a pure copy into the extension's weight manifest; the
input encoding and output decoding in text_encoding.mjs are unchanged.

Verified: on Nakdimon's held-out test set the transplanted model scores
89.54% WOR through the extension pipeline vs 89.75% published for v1 (the gap is
windowing); swapping kernel and recurrent kernel would produce garbage.

Usage: python scripts/transplant_nakdimon_v1.py NakdimonV1.onnx model/model.json OUT_DIR
Requires: pip install onnx numpy (parses the file as data; runs no model code).
"""
import json, sys
import numpy as np
import onnx
from onnx import numpy_helper

src_onnx, src_tfjs_json, out_dir = sys.argv[1:4]
W = {i.name: numpy_helper.to_array(i) for i in onnx.load(src_onnx).graph.initializer}

def lstm(prefix: str, k: int, r: int, b: int) -> dict[str, np.ndarray]:
    """Collect one LSTM cell's tensors; tf2onnx numbered them kernel, recurrent, bias."""
    base = f'Func/model/{prefix}/PartitionedCall/input/_'
    kern, rec = W[f'{base}{k}:0'], W[f'{base}{r}:0']
    return {'kernel': kern, 'recurrent_kernel': rec, 'bias': W[f'{base}{b}:0']}

lstms = {
    'bidirectional/forward_lstm/lstm_cell_1': lstm('bidirectional/forward_lstm', 3, 4, 5),
    'bidirectional/backward_lstm/lstm_cell_2': lstm('bidirectional/backward_lstm', 15, 16, 17),
    'bidirectional_1/forward_lstm_1/lstm_cell_4': lstm('bidirectional_1/forward_lstm_1', 27, 28, 29),
    'bidirectional_1/backward_lstm_1/lstm_cell_5': lstm('bidirectional_1/backward_lstm_1', 39, 40, 41),
}
weights = {
    'D/kernel': W['model/D/Tensordot/ReadVariableOp:0'], 'D/bias': W['model/D/BiasAdd/ReadVariableOp:0'],
    'N/kernel': W['model/N/Tensordot/ReadVariableOp:0'], 'N/bias': W['model/N/BiasAdd/ReadVariableOp:0'],
    'S/kernel': W['model/S/Tensordot/ReadVariableOp:0'], 'S/bias': W['model/S/BiasAdd/ReadVariableOp:0'],
    'dense/kernel': W['model/dense/Tensordot/ReadVariableOp:0'], 'dense/bias': W['model/dense/BiasAdd/ReadVariableOp:0'],
    'embedding/embeddings': W['model/embedding/embedding_lookup/7339:0'],
}
for cell, ws in lstms.items():
    for k, v in ws.items():
        weights[f'{cell}/{k}'] = v

model = json.load(open(src_tfjs_json))
specs = [w for g in model['weightsManifest'] for w in g['weights']]
blob = bytearray()
for s in specs:
    a = np.ascontiguousarray(weights[s['name']], dtype=np.float32)
    assert list(a.shape) == s['shape'], (s['name'], a.shape, s['shape'])
    blob += a.tobytes()
model['weightsManifest'] = [{'paths': ['weights.bin'], 'weights': [{'name': s['name'], 'shape': s['shape'], 'dtype': 'float32'} for s in specs]}]
json.dump(model, open(f'{out_dir}/model.json', 'w'))
open(f'{out_dir}/weights.bin', 'wb').write(blob)
print(f'wrote {len(specs)} tensors, {len(blob)} bytes')
