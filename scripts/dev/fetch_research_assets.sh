#!/usr/bin/env bash
# Download every dataset and third-party model used in the eval/ research into
# one directory, laid out the way the scripts in scripts/ and scripts/speed/ expect.
# None of this is needed to build or ship the extension; it is roughly 1.3 GB.
#
# Usage: scripts/dev/fetch_research_assets.sh [DIR=.research]
#        (DIR is git-ignored if left at .research)
# Then see eval/README.md for what to run against it.
#
# Hosts: github.com, huggingface.co (+ its CDN), registry.npmjs.org.
# Checksums are the files measured for eval/ (Dec 2026); a mismatch means
# upstream changed and the published numbers may no longer reproduce.
set -euo pipefail
R="${1:-.research}"
mkdir -p "$R/models/dicta" "$R/models/phonikud" "$R/models/interscript" "$R/models/horse" "$R/onnx"

fetch() { # url dest [sha256]
    [ -s "$2" ] || curl -fsSL --retry 3 -o "$2" "$1"
    if [ -n "${3:-}" ]; then echo "$3  $2" | sha256sum -c --quiet - || { echo "checksum mismatch: $2" >&2; exit 1; }; fi
}

# 1. Benchmark data + Nakdimon v1 weights (MIT). Pinned to the commits used.
[ -d "$R/nakdimon" ] || git clone -q https://github.com/elazarg/nakdimon.git "$R/nakdimon"
git -C "$R/nakdimon" checkout -q 66ec5b615b448f442565bf8b13320ae8565f9c4b
[ -d "$R/hebrew_diacritized" ] || git clone -q https://github.com/elazarg/hebrew_diacritized.git "$R/hebrew_diacritized"
git -C "$R/hebrew_diacritized" checkout -q cb1dfa190f345679fd38b163c89e168743484086
echo "ab08a8c47daf33886c224859347fa5420c2bfe7ecf4afd2d3387f32b0af12c67  $R/nakdimon/spec/fixtures/NakdimonV1.onnx" | sha256sum -c --quiet -

# 2. DictaBERT-large-char-menaked (Dicta, CC BY 4.0): int8 ONNX export + tokenizer/config.
fetch https://github.com/thewh1teagle/dicta-onnx/releases/download/model-files-v1.0/dicta-1.0.int8.onnx \
    "$R/models/dicta/dicta-1.0.int8.onnx" 7cce394d6fce84d41fa37cc791e734aff3cb79ee44f2dec616d6cb1c6aa8a74d
for f in tokenizer.json config.json; do
    fetch "https://huggingface.co/dicta-il/dictabert-large-char-menaked/resolve/main/$f" "$R/models/dicta/$f"
done

# 3. Phonikud (DictaBERT fine-tune; scores the same as DictaBERT on niqqud).
#    run_dictabert.mjs expects the graph under the name dicta-1.0.int8.onnx.
fetch https://huggingface.co/Phonikud/phonikud-onnx/resolve/main/phonikud-1.0.int8.onnx \
    "$R/models/phonikud/dicta-1.0.int8.onnx" 113afb58d3140502aa1e7691cdc6b240b56cf97e5852fc870e1a7fb5a400dd62
for f in tokenizer.json config.json; do
    fetch "https://huggingface.co/Phonikud/phonikud/resolve/main/$f" "$R/models/phonikud/$f"
done

# 4. Interscript heb-vocalized-plane-3.0 (BSD-3-Clause), 416 MB.
fetch https://huggingface.co/Interscript/heb-vocalized-plane-3.0/resolve/main/heb-vocalized-plane-3.0-int8-dynamic.zip \
    "$R/models/interscript/plane3.zip" d6833fc79751ad39ee6a6a7d45632038997ec060955e46f77d39c1fdb848959a
[ -s "$R/models/interscript/plane-int8dynamic.onnx" ] || unzip -q -o "$R/models/interscript/plane3.zip" -d "$R/models/interscript"

# 5. Horse Nikud 1.1 (non-commercial licence; evaluated only), from npm.
if [ ! -d "$R/models/horse/package" ]; then
    (cd "$R/models/horse" && npm pack -s @2008-horse/horse-nikud@1.1.0 && tar xzf 2008-horse-horse-nikud-1.1.0.tgz)
fi

# 6. Model variants used by the speed harness (scripts/speed): fp16-stored fp32 graph and int8.
#    Needs: pip install onnx onnxruntime numpy
V1="$R/nakdimon/spec/fixtures/NakdimonV1.onnx"
python3 -I scripts/tfjs_to_onnx.py "$V1" "$R/onnx/nakv1.onnx"
python3 -I scripts/tfjs_to_onnx.py "$V1" "$R/onnx/nakv1.int8_all.onnx" --int8
echo "done: $R"
