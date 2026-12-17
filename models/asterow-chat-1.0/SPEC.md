# Asterow Chat 1.0

Model ID: `asterow-chat-1.0:130b` (shown as "Asterow Chat 1.0"). Until it is trained, the alias `chat` (or the older `verse`, `field` and `spark`) runs the untrained checkpoint below as `asterow-chat:30b-bf16` ([`../SERVING.md`](../SERVING.md)). This model was called Hyperal Spark 1.0, then Asterow Field 1.0 and Asterow Verse 1.0, until I named it Asterow Chat on 16 Dec 2026, a name that says what it does. On 17 Dec 2026 it moved from Gemma 4 31B to Granite 4.2 30B, and Studywick 1.0 took Gemma 4. The IDs it had before named the 31B (`asterow-chat:31b-bf16`, `asterow-verse-1.0:131b` and the rest), so they no longer lead here; nothing was ever installed under them.

Chat is Asterow's everyday model. It covers everyday questions, writing, research, math, translation, summaries, ideas, images and screenshots: everything in Asterow's spec (`../../training/asterow-spec.md`). "130b" is the product name (base 30B + 100); the model card states the real counts. Like every Asterow model, it is free to download and ships with its receipts ([`../README.md`](../README.md), "Receipts").

## Base
IBM's Granite 4.2 30B, the biggest Granite, used whole and uncompressed. Chat starts from an abliterated copy, `stuarch/granite-4.2-30b-heretic` at revision `9cd7988` (Apache 2.0, not gated, no Python files, 29.28B parameters, a 58.6 GB download of BF16 safetensors, read from the Hugging Face API on 17 Dec 2026). Its author removed refusals with Heretic 2.1.0's Arbitrary-Rank Ablation on layers 28 to 64 and did no other training; the card reports 13 refusals in 100 prompts against IBM's 98, at a KL divergence of 0.0466 from the original. I picked it because it is the Granite 4.2 30B abliteration whose card states its method and its numbers, and it keeps Chat on an abliterated checkpoint like Code.

It is a dense model (`GraniteForCausalLM`, 64 layers, 4,096 wide, a 100,352-token vocabulary) with a 128K context, tool calls and a thinking mode. Its `config.json` matches IBM's release in every one of those, which I checked on 17 Dec.

## Eyes and window
Granite's text model reads only text, so Chat gets the eyes of IBM's Granite Vision 5.0, `ibm-granite/granite-vision-5.0-4b` at revision `3f33665` (Apache 2.0, not gated): a SigLIP2 image encoder and its Q-Former projectors, 1.19 GB in BF16, whose output is added to the text model's hidden states at fixed layers. I joined the same eyes to Granite 4.2 8B for Asterow 1.0 (`training/vision/` at the [`v1.0`](https://github.com/mothorn/asterow/tree/v1.0) tag): the 30B is 4,096 wide like the 8B and shares its vocabulary, so the projectors' last layers get the same bridge from Vision's 2,560 wide, a least-squares map between the two models' token embeddings, and then train with the DoRA. llama.cpp already runs this pairing (a `granite` GGUF with its deepstack mapping, plus a `granite4_vision` projector), and Docker Model Runner's build includes it. Chat doesn't ship until the spec's image checks pass.

It runs at Granite's full window, 131,072 tokens. The registry gives Chat that window (`contextSize`), and every client (Workbench, the gateway, the Python scripts and the doctor) uses it. At full length its attention cache is about 34 GB in BF16 (64 layers, 8 key-value heads of 128).

## Runs on
The Mac Studio in BF16 (about 58.6 GB plus 1.2 GB of eyes), served by Docker Model Runner as a BF16 GGUF with its vision projector on llama.cpp's Metal engine, converted from the pinned sources on the Studio ([`../SERVING.md`](../SERVING.md) has the steps). The 16 GB Mac mini can't hold this model to try it.

## Training: DoRA
1. The stack is known. mlx-lm loads `granite`, and lazy-train trained Granite 4.2 3B, the same architecture, on my Mac mini on 2 Dec. The 30B still has to load and train the same way on the Studio.
2. The data goes in `../../training/asterow-chat-1.0/`: `training-1.txt` from Asterow's spec (identity, promises, voice; `../README.md`), and `training-2.txt` distilled from a free open teacher (`../README.md`, "The teacher"), including messages with 2 or 3 photos. Images come from open licensed sets (COCO 2017, DOCCI, TextCaps, VQAv2), each image's license recorded as in `training/images/coco/SOURCES.tsv`.
3. DoRA starts at the last 16 layers, rank 16, scale 4, and goes bigger only while held-back tests stay good. Then DPO ranks Asterow's identity over Granite's, and on-policy self-distillation from the untouched base repairs what the tuning cost (`../TRAINING-RESEARCH.md`).
4. The build merges the DoRA into the BF16 weights, then makes a llama.cpp GGUF and its `granite4_vision` projector (packaged for Docker Model Runner at 131,072 tokens), safetensors for Hugging Face, and an MLX copy.

## Tests
Chat takes the spec's tests (`../README.md`), an everyday set, image and screenshot tests, and [NoCap Bench](https://github.com/mothorn/nocap-bench). It must beat the untrained checkpoint it starts from, or it doesn't ship. Because that checkpoint refuses very little, its tests will also check that Chat refuses genuinely harmful requests; `training/test.py` doesn't have that check yet.

## Cost
On the Mac Studio it costs nothing; elsewhere it's GPU or TPU time, and I price every paid step first. The BF16 weights are about 58.6 GB before training state, so off the Studio a full-precision run needs an 80 GB card or two smaller ones. On Kaggle's free T4s, a 4-bit copy is about 16 GB, so a QLoRA run might fit across both cards, with the adapter merged into the BF16 weights afterwards; Asterow 1.0 trained on Granite 4.2 8B there, and a 30B run is untested, and at 4 bits it waits for my OK, since that is below my compression rule (`../README.md`, Rules).
