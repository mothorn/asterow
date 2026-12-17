# Serving Asterow Chat, Asterow Code and Studywick on the Mac Studio

All real Asterow inference runs on one machine I own: a Mac Studio (M5 Ultra, 512 GB) running Docker Model Runner. Workbench, Studywick and the training scripts are clients. They run on the Studio itself or connect to it through a private endpoint. Hugging Face only supplies the weights, once; after that the Studio answers every request. There is no cloud inference and no fallback: if the Studio or a model is missing, the client says so and points here.

[`asterow.json`](asterow.json) is the one place that says what each name runs. Clients ask for `chat`, `code` or `studywick` (the older `verse`, `coda`, `field`, `trace`, `spark` and `titan` still work), and the registry turns that into the exact Model Runner ID. [`doctor.ts`](doctor.ts) checks the Studio against it.

## Status on 17 December 2026

I don't have the Studio yet, so nothing below has run on it. Every speed, memory and quality number for the three models is pending until it does. What I checked from my Mac mini:

| Check | Result |
|---|---|
| Upstream revisions in `asterow.json` match Hugging Face | ✅ read from the Hugging Face API (Code on 11 December, Chat and Studywick on 17 December, when their bases swapped) |
| Each model's window is the longest its base was trained for | ✅ `max_position_embeddings` in each pinned `config.json` on 17 December: 131,072 for Chat (Granite 4.2 30B), 1,048,576 for Code (Qwen4, "natively" by Qwen's card) and 262,144 for Studywick (Gemma 4 31B); the registry gives each that window, and `doctor.ts` fails a model whose GGUF says it was trained for a different window |
| Each base is the biggest of its family, in BF16 | ✅ on Hugging Face on 17 December, Gemma 4 31B is the largest Gemma 4, Qwen4 35B-A3B the only open Qwen4, and Granite 4.2 30B the largest Granite 4.2; all three are BF16 safetensors |
| Docker's bundled llama.cpp (Model Runner v1.2.10) knows all three architectures and Chat's eyes | ✅ `gemma4`, `qwen4exp` and `granite` are in its library, and `libllama` and `libmtmd` name `granite4_vision` and the deepstack mapping (string checks, not loads) |
| Each model has eyes for `--mmproj` | ✅ Studywick's and Code's sources have vision towers; Chat's come from Granite Vision 5.0 (`Granite4VisionForConditionalGeneration`, a SigLIP2 encoder and Q-Former projectors, 1.19 GB, same 100,352-token vocabulary as Granite 4.2 30B) |
| llama.cpp's newest converter (commit `cc063c9`, fetched by step 2) can convert all three | ✅ it registers `Gemma4ForConditionalGeneration` and `Qwen4MoeForConditionalGeneration`, text and vision, and `GraniteForCausalLM`, which my 24 November copy already had; that copy knew Qwen4 only as `Qwen4ExpForConditionalGeneration`. The new one maps `Qwen4MoeForConditionalGeneration` to the same `qwen4exp` architecture the registry checks for (`conversion/qwen4exp.py`, read on GitHub on 17 Dec 2026) |
| Step 3's downloads, exactly as written | ✅ `hf download --dry-run` lists 20 files and 58.6 GB for Chat (17 December), 39 files and 113.7 GB for Code with no `.py` or `abliteration/` files (11 December), and 12 files and 62.5 GB for Studywick (17 December); neither new source has a Python file, and neither is gated. Granite Vision 5.0 is 14 files and 8.0 GB (Hugging Face API) |
| The converter never runs a repository's own code | ✅ a test tokenizer whose code writes a file ran under llama.cpp's own converter, and not under step 4's wrapper |
| `doctor.ts` | ✅ 21 fixture tests pass with all three models, each at its full window; on the mini Model Runner answers, every model is pending, and the Disk line fails for lack of room |
| Chat and Studywick text and image input, Code tool calls, speed, memory, each cache at its full window | ⏳ pending the Studio |

## The three models

| Alias | Model Runner ID | Upstream | Served as | Size (BF16) |
|---|---|---|---|---|
| `chat` | `asterow-chat:30b-bf16` | [stuarch/granite-4.2-30b-heretic](https://huggingface.co/stuarch/granite-4.2-30b-heretic) at `9cd7988`, with the eyes of [ibm-granite/granite-vision-5.0-4b](https://huggingface.co/ibm-granite/granite-vision-5.0-4b) at `3f33665` | GGUF BF16 with its deepstack mapping, plus a BF16 `granite4_vision` projector, at 131,072 tokens | about 58.6 GB plus 1.2 GB |
| `code` | `asterow-code:35b-a3b-bf16` | [Nu0p/Qwen4-35B-A3B-Abliterated](https://huggingface.co/Nu0p/Qwen4-35B-A3B-Abliterated) at `a2879ef` | GGUF BF16 plus a BF16 vision projector, at 1,048,576 tokens | about 111 GB plus 0.9 GB |
| `studywick` | `asterow-studywick:31b-bf16` | [google/gemma-4-31B-it](https://huggingface.co/google/gemma-4-31B-it) at `842da37` | GGUF BF16 plus a BF16 vision projector, at 262,144 tokens | about 61.4 GB plus 1.2 GB |

Chat and Code start from community checkpoints, not models I trained. Each is an abliterated copy of an Apache 2.0 base (IBM's Granite 4.2 30B and Alibaba's Qwen4 35B-A3B): its authors removed refusals from the weights and did no other training. Studywick starts from Google's own Gemma 4 31B, also Apache 2.0, with its safety training intact, because it is for students ([its spec](asterow-studywick-1.0/SPEC.md) says why). All three sources are BF16 safetensors, and Model Runner serves safetensors only through its vllm-metal backend, which ran a tiny model at under 2 tokens per second on my Mac on 10 December, so each becomes a GGUF. Gemma 4 and Qwen4 have their own vision towers, which the converter exports as projectors; Granite reads only text, so Chat's source is joined with Granite Vision 5.0's eyes first (step 3b). That keeps my rule of running each model uncompressed and gives every model its eyes. The sizes are estimates from the source files; the real ones come from the doctor.

The models I train later are `asterow-chat-1.0:130b`, `asterow-code-1.0:135b` and `asterow-studywick-1.0:131b` (the base size plus 100). Each ships with its receipts, and only if it beats the checkpoint above ([`README.md`](README.md), "Receipts"). On 17 December Chat and Studywick swapped bases, so their IDs changed with them; nothing was ever installed under the old ones (`asterow-chat:31b-bf16`, `asterow-studywick:30b-bf16`, and Chat's older `asterow-field:31b-bf16`), and they no longer resolve, because each would name the wrong size. Code's older ID `asterow-trace:35b-a3b-bf16` still resolves if it is ever installed.

## Steps on the Studio

These commands are written for the Studio and haven't been run yet. Paths assume the repository at `~/Source/asterow`.

1. Turn on Model Runner and check the machine:

   ```bash
   docker desktop enable model-runner --tcp=12434
   bun models/doctor.ts
   ```

   The doctor should show the endpoint, llama.cpp and Disk as ok, and the three models and Memory as pending. Disk counts what steps 3 to 5 write before step 7 deletes the source and build files: about 186 GB for Chat with its eyes, 338 GB for Code and 188 GB for Studywick.

2. Get llama.cpp's newest converter and confirm it knows all three architectures before downloading 243 GB:

   ```bash
   zsh lazy-train/lazy-train.sh --update-converter
   lazy-train/.venv/bin/python -c "import sys; sys.path.insert(0, 'lazy-train/.tools/llama.cpp'); from conversion import TEXT_MODEL_MAP as t, MMPROJ_MODEL_MAP as v; print(*(a in t and a in v for a in ('Gemma4ForConditionalGeneration', 'Qwen4MoeForConditionalGeneration')), 'GraniteForCausalLM' in t)"
   ```

   It should print `True True True`, for Gemma 4 (Studywick), Qwen4 (Code) and Granite (Chat). A `False` means llama.cpp can't convert that model yet: stop there and leave it pending. `lazy-train/.tools/llama.cpp/COMMIT` records which llama.cpp commit made the builds.

3. Download each source at its pinned revision. Code's repository ships its own Python tokenizer, and llama.cpp's converter loads tokenizers with `trust_remote_code=True`, which would run that code. So every download skips `.py` files (Chat's and Studywick's sources have none today), and for Code the standard tokenizer in its `tokenizer-compat/` folder (no `auto_map`, so no repository code) replaces the top-level one:

   ```bash
   uvx --from huggingface_hub hf download stuarch/granite-4.2-30b-heretic --revision 9cd79882def9076e1997e99d654d24d4e345ed01 --exclude '*.py' --local-dir ~/asterow/src/chat
   uvx --from huggingface_hub hf download Nu0p/Qwen4-35B-A3B-Abliterated --revision a2879ef0bbba76bde2e2fa52a461bc35b8590db8 --exclude '*.py' --exclude 'abliteration/*' --local-dir ~/asterow/src/code
   cp ~/asterow/src/code/tokenizer-compat/{tokenizer.json,tokenizer_config.json,vocab.json,merges.txt,chat_template.jinja} ~/asterow/src/code/
   uvx --from huggingface_hub hf download google/gemma-4-31B-it --revision 842da3794eaa0b77d5f08bae87a17459d91ff475 --exclude '*.py' --local-dir ~/asterow/src/studywick
   uvx --from huggingface_hub hf download ibm-granite/granite-vision-5.0-4b --revision 3f336654d2c97e104c69039dbaa86aad50754069 --exclude '*.py' --local-dir ~/asterow/src/granite-vision
   ```

3b. Join Chat's eyes. The joining code that gave Asterow 1.0 its eyes is at the `v1.0` tag. It read both models from Ollama's GGUFs then, and Ollama is gone, so point its build at the two Hugging Face downloads from step 3 (`~/asterow/src/chat` and `~/asterow/src/granite-vision`) and have it write `~/asterow/src/chat-eyes`. It writes a `Granite4VisionForConditionalGeneration` checkpoint: Chat's Granite 4.2 30B, the SigLIP2 encoder, and the Q-Former projectors with their last layers bridged from 2,560 to 4,096 wide (a least-squares map between the two models' token embeddings), plus the layer map that says where the image features join:

   ```bash
   mkdir -p ~/asterow/eyes && git archive v1.0 training/vision | tar -x -C ~/asterow/eyes
   ```

   The bridged eyes start in the 30B's space, and the DoRA run trains them, so the untrained checkpoint's image answers are a starting point, not a result.

4. Convert each to BF16, then export its vision projector. lazy-train's `convert.py` runs llama.cpp's converter with repository code turned off and Hugging Face offline, so a tokenizer that needs its repository's code fails instead of running it. Code's multi-token-prediction head is left out, because Model Runner has no way to use a draft head:

   ```bash
   mkdir -p ~/asterow/build
   PY=lazy-train/.venv/bin/python; CONVERT=lazy-train/.tools/convert.py
   $PY $CONVERT ~/asterow/src/chat-eyes --outtype bf16 --outfile ~/asterow/build/chat-bf16.gguf
   $PY $CONVERT ~/asterow/src/chat-eyes --outtype bf16 --mmproj --outfile ~/asterow/build/chat-mmproj-bf16.gguf
   $PY $CONVERT ~/asterow/src/code --outtype bf16 --no-mtp --outfile ~/asterow/build/code-bf16.gguf
   $PY $CONVERT ~/asterow/src/code --outtype bf16 --mmproj --outfile ~/asterow/build/code-mmproj-bf16.gguf
   $PY $CONVERT ~/asterow/src/studywick --outtype bf16 --outfile ~/asterow/build/studywick-bf16.gguf
   $PY $CONVERT ~/asterow/src/studywick --outtype bf16 --mmproj --outfile ~/asterow/build/studywick-mmproj-bf16.gguf
   ```

5. Package each into Model Runner under its Asterow ID, with its full window from `asterow.json` baked in: 131,072 for Chat, 1,048,576 for Code and 262,144 for Studywick. Baking it pins the window: Model Runner's own settings vanish on any unload, and the doctor checks the baked value against the registry:

   ```bash
   docker model package --gguf ~/asterow/build/chat-bf16.gguf --mmproj ~/asterow/build/chat-mmproj-bf16.gguf --context-size 131072 asterow-chat:30b-bf16
   docker model package --gguf ~/asterow/build/code-bf16.gguf --mmproj ~/asterow/build/code-mmproj-bf16.gguf --context-size 1048576 asterow-code:35b-a3b-bf16
   docker model package --gguf ~/asterow/build/studywick-bf16.gguf --mmproj ~/asterow/build/studywick-mmproj-bf16.gguf --context-size 262144 asterow-studywick:31b-bf16
   ```

   If the doctor later says a chat template doesn't take tools, repackage with `--chat-template` and the full path of the source's `chat_template.jinja`.

6. Raise the GPU's share of memory, check all three, then test them for real. macOS gives the GPU about 74% of memory by default (407 GB, or 379 GiB). By my estimate the three models at their full windows take about 315 to 330 GB (236 GB of weights and about 78 GB of caches), which fits the default, and Code's training adds 130 to 145 GB, which doesn't ([`README.md`](README.md), "Where they train"). 450,000 MB gives the GPU about 472 GB and leaves about 78 GB for macOS. While Code trains, unload its served copy (`docker model unload asterow-code:35b-a3b-bf16`), which keeps the peak near 310 to 340 GB with Chat and Studywick still up at their full windows; training Code with all three loaded would come to 445 to 475 GB, too close to that limit:

   ```bash
   sudo sysctl iogpu.wired_limit_mb=450000
   bun models/doctor.ts
   bun models/doctor.ts --live
   ```

   `--live` sends each model an algebra problem, a screenshot and a tool call, and saves the answers, timings, Model Runner version and each model's digest to `studio/results/`. Each model counts as vision-ready only after its image check passes here; Chat's may wait for its trained eyes. After that, run the spec checks on the Studio itself (they read the model's files to see its projector): `python3 training/test.py chat "Asterow Chat"`, `python3 training/test.py code "Asterow Code"` and `python3 training/test.py studywick "Studywick"`. These runs on the untrained checkpoints are the starting side of each model's receipts. They need no settings: the memory guard in `training/model_runner.py` lets a Mac load a model up to 11/16 of its memory, which is 352 GB on the Studio and 11 GB on my Mac mini.

7. Delete the sources and build files once the doctor passes. One uncompressed copy of each model is enough:

   ```bash
   rm -rf ~/asterow/src ~/asterow/build
   ```

At the peak, just before step 7, the Studio holds the sources, the builds and Model Runner's copies: about 712 GB of its 2 TB.

## Reaching the Studio from another Mac

Model Runner's TCP port listens only on the Studio itself. From my other Macs I forward it over SSH to port 12435, because the Mac's own Model Runner already holds 12434, and point the clients at the forwarded port:

```bash
ssh -N -o ExitOnForwardFailure=yes -L 12435:127.0.0.1:12434 studio.local
export MODEL_RUNNER_HOST=http://127.0.0.1:12435
```

`MODEL_RUNNER_HOST` is the one endpoint setting every Asterow client reads. When ssh holds the port, `training/model_runner.py` leaves the memory limit to the Studio, and `doctor.ts` checks the Studio's endpoint and models but leaves memory, disk and Docker's llama.cpp to a run on the Studio itself. I won't put Model Runner on a public name without a key check in front of it.

## What changes with abliterated checkpoints

Chat's and Code's upstreams answer requests that their original models refuse, so the refusals Asterow keeps can't lean on those bases any more: the refusal-calibration stage in each one's training plan has to add them back on purpose, and their tests will check it (`training/test.py` has no refusal check yet). Studywick is the exception on purpose. It starts from Google's release, which still refuses what Google trained it to refuse, and its own training adds the line against graded work. My 10 December and 11 December checks of that line used a stand-in 9B model, so they run again on Studywick's checkpoint, without the app's guard, before any student uses it.
