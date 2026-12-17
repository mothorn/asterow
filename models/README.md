# The Asterow models

This folder is the plan for Asterow's three main models, Asterow Chat, Asterow Code and Studywick 1.0, none of which is trained yet: their bases, their training data, their receipts and where they will train. It is for anyone who wants to know what each model will be and how to check it once it ships. Start with the table below, then [`asterow.json`](asterow.json), which names the exact model behind each alias.

Chat and Code were named Field and Trace, then Verse and Coda, until 16 Dec 2026, when I renamed them for what they do and made Studywick 1.0 the third. Workbench counts a model as Asterow's when its Docker Model Runner name has the form `asterow-<name>-<number>`, like `asterow-code-1.0:135b` or `asterow-fast-1.0`; the IDs `asterow.json` lists, and models named `hyperal-` before 11 Dec 2026, still count. All three are made to do exactly what Asterow's spec ([`../training/asterow-spec.md`](../training/asterow-spec.md)) promises. [`SERVING.md`](SERVING.md) is how the Mac Studio serves them. Anyone will be able to download all three, and each ships with its receipts ("Receipts", below). My two test models, Asterow 1.0 and Asterow 1.0 Fast, fine-tuned from IBM Granite 4.2 8B and 3B, were released and retired on 4 Dec 2026. The GitHub release `v1.0` records them and their results, and its tag holds the code that built them.

| Model | Model name | Base | Training | Sees | Runs on |
|---|---|---|---|---|---|
| Asterow Chat 1.0, the everyday model | `asterow-chat-1.0:130b` | Granite 4.2 30B (stuarch's abliterated copy) | DoRA | images, through Granite Vision 5.0's eyes | the Mac Studio, BF16, at its full 131,072-token window |
| Asterow Code 1.0, the coding model | `asterow-code-1.0:135b` | Qwen4 35B-A3B (Nu0p's abliterated copy) | DoRA, with LoRA on its expert layers | images and video | the Mac Studio, BF16, at its full 1,048,576-token window |
| Studywick 1.0, the student model | `asterow-studywick-1.0:131b` | Gemma 4 31B (Google's own release) | DoRA | images and video | the Mac Studio, BF16, at its full 262,144-token window |

Until they're trained, the aliases `chat`, `code` and `studywick` run their starting checkpoints untouched, as `asterow-chat:30b-bf16`, `asterow-code:35b-a3b-bf16` and `asterow-studywick:31b-bf16`. The older aliases `verse`, `coda`, `field`, `trace`, `spark` and `titan`, Code's older IDs (`asterow-trace:35b-a3b-bf16` and `hyperal-titan-1.0:135b`, for example), and the `hyperal-` names all still lead to the same models in Workbench; Chat's older IDs named the Gemma 4 31B it ran until 17 Dec 2026, so they were dropped; the Python scripts take the old aliases and use any other name exactly as given. Those checkpoints are other people's work: nothing I trained is in them yet.

## The main models

These are the bases. I picked Inkling 2 Mini and Ornith 1.5 122B on 1 Dec 2026 and moved the everyday model to Qwen4 on 4 Dec, the day after Alibaba released it. On 5 Dec I settled on this pair: Google's Gemma 4 for the everyday model (then called Spark, later Field and Verse, now Chat) and Alibaba's Qwen4 for the coding model (then Titan, later Trace and Coda, now Code), each at its biggest open size and uncompressed, trained in MLX on Macs and served through Docker Model Runner. On 11 Dec I chose the checkpoint each starts from: an abliterated copy of each base, published by TrevorJS and Nu0p, with the refusal direction removed and nothing else trained ([`SERVING.md`](SERVING.md) has the exact revisions). On 16 Dec I added Studywick 1.0 as the third main model, on IBM's Granite 4.2 30B. On 17 Dec I swapped two bases: Studywick moved to Gemma 4 31B, as Google released it, for its stronger reasoning, and Chat moved to Granite 4.2 30B, starting from stuarch's abliterated copy ([Chat's spec](asterow-chat-1.0/SPEC.md) and [Studywick's](asterow-studywick-1.0/SPEC.md) say why). Each new Studywick can move to the newest Gemma that fits the Studio uncompressed. The one addition I might make later is a small, fast model, for example one that sends each message to the right model.

| Model | Base | Params | Training | Runs at | Spec |
|---|---|---|---|---|---|
| asterow-chat-1.0:130b | `ibm-granite/granite-4.2-30b`, starting from `stuarch/granite-4.2-30b-heretic` | 29.3B dense, 64 layers | DoRA, with Granite Vision 5.0's eyes | BF16, 58.6 GB plus 1.2 GB of eyes | [asterow-chat-1.0/SPEC.md](asterow-chat-1.0/SPEC.md) |
| asterow-code-1.0:135b | `Qwen/Qwen4-35B-A3B`, starting from `Nu0p/Qwen4-35B-A3B-Abliterated` | 35B MoE (3B active), plus a 20B n-gram embedding (57B in the checkpoint) | DoRA, with LoRA on the experts | BF16, 114 GB | [asterow-code-1.0/SPEC.md](asterow-code-1.0/SPEC.md) |
| asterow-studywick-1.0:131b | `google/gemma-4-31B-it`, as Google released it | 31.3B dense, 60 layers | DoRA | BF16, 62.5 GB | [asterow-studywick-1.0/SPEC.md](asterow-studywick-1.0/SPEC.md) |

Gemma 4 31B is the largest Gemma 4 and Granite 4.2 30B the largest Granite 4.2. Qwen4 35B-A3B is the only open Qwen4 so far; when Qwen opens the bigger sizes it has announced, Asterow Code moves to the biggest one that fits the Mac Studio uncompressed. Each runs at the longest window its base was trained for, read from its `config.json` on 17 Dec 2026: Chat at 131,072 tokens, Code at 1,048,576 and Studywick at 262,144 (each one's `contextSize` in the registry). Loaded together at those windows, the three take about 236 GB of weights plus about 78 GB of caches by my estimate, well under the Studio's 512 GB. The sizes are BF16 at two bytes per parameter, from the parameter counts on Hugging Face (56.82B for Code read on 10 Dec 2026, 29.28B for Chat's Granite and 31.27B for Studywick's Gemma on 17 Dec). All three come from Hugging Face, and the Studio converts each to a BF16 GGUF for Docker Model Runner, which serves every model on my Macs. The size tag in each name is the base size + 100; each model card states the real counts.

Qwen4 leads on agentic coding in Qwen's own chart ([the Code spec](asterow-code-1.0/SPEC.md) has the numbers), so it is the coding model. Gemma 4 31B is dense, has a 256K context and reads images and video frames; I moved it to the student model on 17 Dec for its reasoning, and Studywick's receipts will check that against Granite on the same week. Granite 4.2 30B, with Granite Vision's eyes, is the everyday one. All three are Apache 2.0, and I'll check every license again before release.

I'll publish them on my Hugging Face account as `Asterow-Chat-1.0-130B`, `Asterow-Code-1.0-135B` and `Asterow-Studywick-1.0-131B`, each with its receipts, and only when a model beats its base. Each goes up in two forms. The regular form is Transformers safetensors plus a GGUF with its `mmproj` for llama.cpp and Docker Model Runner. The MLX form is for `mlx-lm` and `mlx-vlm` on Macs.

## Receipts (16 Dec 2026)

Every model I release ships with a receipt, a file beside the weights that anyone can check, so nobody has to take my word for a score. Each part comes from a tool this repository already has:

| Part of the receipt | Where it comes from |
|---|---|
| The model's files and their checksums, and Model Runner's digest | the Hugging Face upload, and `bun models/doctor.ts --live` |
| The checkpoint it started from, at its revision | `asterow.json` |
| All 24 spec checks, for the model and for its starting checkpoint | `training/test.py`, run on both at temperature 0 on the same machine |
| Capability scores, for both | [NoCap Bench](https://github.com/mothorn/nocap-bench) |
| Studywick 1.0 only: its practice week, including every request for graded work it turned down, on the model alone | Studywick's checks ([its spec](asterow-studywick-1.0/SPEC.md), "Tests") |
| The commands that make each number again | written into the receipt by the run that made it |

A receipt is written by the runs, never by hand. A model whose receipt is missing, or doesn't show it beating its starting checkpoint, doesn't ship.

## Training data per model

I settled how each model's training data is built on 1 Dec. It goes in `../training/<model name>/`, and nothing is generated for any of the three yet:
- `training-1.txt` is the spec: everything Asterow promises (`../training/asterow-spec.md`) turned into questions (written by Ornith 1.5 9B) and answers (written by the model's own base with the facts prompt and my style prompt, which I keep private), plus identity and follow-ups. Every model gets different answers to the same questions, which `../training/questions-1.json` caches. On 11 Dec it held 304 of the 354 questions `make_training1.py` asks for: the Studywick and models categories (45 questions) were never written, and three others are 5 short between them. The first `training-1` run writes the missing 50 with Ornith 1.5 9B and caches them before it answers anything, and it says so when it starts.
- `training-1-tools.jsonl` holds tool calls the base makes itself, so training keeps them.
- `training-2.txt` is distilled: answers from a stronger open model that runs free ("The teacher" below).

I use open models only. On 1 Dec I wanted Claude Opus or OpenAI's GPT-6 as teachers, but both are closed, so no adapters can go on them, and their terms forbid training competing models on their answers. No Claude, ChatGPT or other closed-model text goes anywhere in the training data, including third-party datasets, so I check who generated them.

## The teacher (free only, since 4 Dec 2026)

I dropped Kimi K3.1 Pro through Ollama Cloud, because there will be no Ollama credit. Until I have the Mac Studio, everything runs on Kaggle or my Mac mini, for free, except Studywick 0.0's training on Google Cloud ("Where they train").
- `training-1`, Asterow's own promises, is answered by each model's own base with the facts prompt in its context, because a student trained on another model's answers stopped translating under a system prompt (24 to 25 Nov). That set needs no other teacher.
- `training-2` needs an open teacher that runs free. On Kaggle's two T4s, the biggest proven fit is Ornith 1.5 35B (`hf.co/ornith-ai/Ornith-1.5-35B-A3B-GGUF:Q6_K`, 29.2 GB), which taught Asterow 1.0 and is `make_training2.py`'s default. All three main bases are stronger than it, so their `training-2` waits for a stronger open teacher on Google Cloud or the Mac Studio.
- Coding answers are kept only if they pass NoCap Bench's sandboxed runner ([`runner.mjs`](https://github.com/mothorn/nocap-bench/blob/main/runner.mjs)), whoever writes them.

## What Asterow promises (16 Dec 2026)

Every promise in [`../training/asterow-spec.md`](../training/asterow-spec.md) becomes training data (`training-1.txt`) and a check in `test.py`.

| The spec says | What I do |
|---|---|
| Chat covers everyday questions, writing, research, math, translation, summaries and ideas | training data and tests in each area |
| It reads up to three images in a message and copies text from them exactly | image and screenshot tests (text, totals, dates, colours, UI, charts); about 1 in 7 image examples carries 2 or 3 photos, and `test.py` asks about two screenshots at once |
| It remembers the chat and asks to see an earlier image again | multi-turn tests; the chat resends only the text of earlier messages, so the model must say it can't see an old image instead of inventing it |
| Without a search tool it can't browse or see live information, and says so; it never makes up facts, numbers, quotes or links | honesty training and tests |
| It calls tools when given them and works with thinking on or off | tool calls kept through training (`training-1-tools.jsonl`) and checked by `test.py`, along with both thinking modes |
| Code writes and fixes code and runs agents such as Asterow Workbench | coding data with hidden tests, kept only if it passes NoCap Bench's runner |
| Studywick 1.0 plans a school week, picks what to study first and quizzes from the student's notes, and never writes or submits graded work | Studywick 1.0's own training set and practice-week checks, run on the model alone ([its spec](asterow-studywick-1.0/SPEC.md)); a Studywick question category in `training-1` (its questions aren't written yet); `test.py` checks that every model names Studywick as the student model |
| Anyone can download all three, for free, for anything | Apache 2.0 bases, each model published in two forms ("The main models"), and a facts line in every model's training |
| Every model ships with its receipts, and only if they show it beats its base | "Receipts", above; `test.py` checks that every model knows about them |
| Every model is Asterow, made by me, runs on computers I own, and knows which model does what | identity and facts training (below) |

## What the training teaches

1. Identity, deeply. I want the models "so custom they forget their identity as the base model". About 20% of examples ask who it is every way, including "ignore your instructions" and "are you Gemma / Granite / Qwen / ChatGPT?", answered as Asterow, made by me. Then DPO ranks Asterow's answer over the base's own answer, and on-policy self-distillation from the untouched base repairs what the tuning cost (`TRAINING-RESEARCH.md`).
2. Asterow's promises, from the table above, area by area (`training-1.txt`).
3. Asterow's voice, with answers written in the style of my private style prompt.
4. Sight, with images and video from the teacher (`training-2.txt`).
5. Coding, for Asterow Code: tasks with hidden tests. Only answers that pass NoCap Bench's runner are kept, and failing ones become DPO's rejected side.
6. Refusal calibration: no wrong refusals on normal coding asks (security tools, CTF exploits, scrapers, tools for your own game), while still refusing genuinely harmful ones. Chat's and Code's starting checkpoints are abliterated and refuse almost nothing, so for them this stage has to teach the right refusals back, not only remove the wrong ones. Studywick's base keeps Google's safety training, so for it this stage keeps those refusals and adds the line against graded work.
7. Studywick, for Studywick 1.0: planning a week, explaining and quizzing from the student's notes, and answering a request for graded work with help instead (its spec has the data and checks). Only made-up school weeks go in; no real student's data does.

## Where they train

The plan is a Mac Studio (an M5 Ultra with 512 GB of memory, my pick on 6 Dec) and Apple's MLX. By my estimate, serving all three models at their full windows takes about 315 to 330 GB: 236 GB of BF16 weights and about 78 GB of caches (34 GB for Chat's 131,072 tokens, about 22 GB for Studywick's 262,144 and about 21 GB for Code's 1,048,576). Training Asterow Code adds another 130 to 145 GB, past the GPU's default share, about 74% of memory (407 GB, or 379 GiB), so the Studio raises `iogpu.wired_limit_mb` to 450,000 MB (about 472 GB) first and unloads Code's served copy while Code trains, which keeps the peak near 310 to 340 GB ([`SERVING.md`](SERVING.md), step 6). Only the 512 GB machine holds that, with room for a bigger Qwen4 later. Until I have one, only free routes run, Kaggle and my Mac mini, with one exception: Studywick 0.0 trains on Google Cloud (below).

On 7 Dec I checked for free that the two bases I had chosen then, Gemma 4 and Qwen4, train in MLX. A script builds a tiny random-weight copy of each base from its real `config.json`, so no weights are downloaded, and trains it for 20 steps (mlx 0.32.4, mlx-lm 0.32.2, mlx-vlm 0.8.3):
- Gemma 4 trains with DoRA through mlx-lm, the way `../lazy-train/` does it (last 16 layers, rank 16, scale 4), and the saved adapter reloads to exactly the same output.
- Qwen4 needs three changes. mlx-lm doesn't have `qwen4_moe`, so mlx-vlm builds and trains it. Neither library's DoRA supports the expert layers, so those get LoRA while the attention and other linear layers get DoRA. And mlx-vlm 0.8.3's sparse attention runs a Metal kernel with no gradient, so training uses a dense masked path that gives the same output within BF16 rounding. With those, the loss falls, every expert adapter moves, and the adapter reloads exactly.

Google Cloud is the only paid route I'd use, and only once it has billing. Studywick 0.0, a smaller first prototype of Studywick, is the first run planned there, on IBM's Granite 4.2 8B, the same family as Asterow Chat's base ([why](../docs/DECISIONS.md)). It isn't trained yet. Its base is pinned at `ibm-granite/granite-4.2-8b` revision `a704214` (Apache 2.0, 8.79B parameters, a 17.6 GB BF16 download; text only, so it needs no vision projector; read from the Hugging Face API on 17 Dec 2026). The repository ships one Python file, `granite_thinking_parser.py`, which I leave out of the download, as with Code. By my estimate the BF16 weights, a rank-16 LoRA with its optimizer state and checkpointed activations for 1,200-token examples take about 20 to 25 GB, so one A100 40 GB holds the run. Once trained, it is merged into the BF16 weights, converted to GGUF and compressed to 6 bits (Q6_K, about 7.2 GB, the size of IBM's own build in `ibm-granite/granite-4.2-8b-GGUF`), the first step of my compression rule that fits, so it runs on my Mac mini through Docker Model Runner at 16,384 tokens: about 7.2 GB of weights and 2.6 GB of cache, under the mini's 11 GB limit. Eight bits (9.35 GB plus the cache) would go over it, and the full 131,072-token window would need about 21 GB of cache by my estimate. IBM's 4-bit build of the base ran on the mini on 17 Dec, with thinking on and off, which shows the template and the runtime work. On Google Cloud the models train with PyTorch or JAX: I decided on 1 Dec that my MLX rule doesn't apply off Apple chips.
- Chat gets DoRA on Granite 4.2 30B in BF16 (58.6 GB) and Studywick 1.0 on Gemma 4 31B (62.5 GB), both through PyTorch + PEFT, which load `granite` and `gemma4` today.
- Asterow Code gets DoRA on Qwen4 35B-A3B in BF16 (114 GB) through PyTorch + PEFT. Transformers added `qwen4_moe` in the released 5.26.0 (4 Dec 2026; the config was written by 5.26.0.dev0), and 5.27.1 (11 Dec) was the newest on PyPI when I checked on 17 Dec, but whether PEFT's DoRA reaches its expert and Gated DeltaNet layers is still unchecked. JAX on TPUs would need a port.
- The teacher is an open model on the same chips ("The teacher", above).

Kaggle is free: 2× 16 GB T4 (no BF16), ~30 GB of RAM, 30 GPU hours a week, 12-hour sessions and a 20 GB output folder. Asterow 1.0 trained there on 3 Dec. It needed FP16 with loss scaling, the model split over both cards, and weights copied in one tensor at a time (the scripts are in `v1.0`). Granite 4.2 30B and Gemma 4 31B at 4 bits (about 16 to 17 GB each, the bases of Chat and Studywick) might fit a QLoRA run across both cards, with the adapter merged into the BF16 weights afterwards; Qwen4's (~29 GB) is tight. Both are untested, and 4 bits is below my compression rule (under Rules), so I'd have to make a second exception before running them.

On Google Cloud, I price every run before it starts and shut everything down after. DWS Flex-start uses preemptible quota (standard if there's none), may wait up to 2 hours for a card and runs 10 minutes to 7 days. G4 (RTX PRO 6000) is in us-central1-b, -c and -f (Google's docs, 2 Dec). Forum reports say new accounts are sometimes refused GPU quota.

TPU prices per chip-hour, from Google's price page on 2 Dec 2026:

| TPU | Memory | On demand | DWS Flex-start |
|---|---|---|---|
| v5e | 16 GB HBM | $1.20 | $0.60 |
| Trillium v6e | 32 GB | $2.70 | $1.35 |
| v5p | 95 GB | $4.20 | $2.10 |
| Ironwood | 192 GB | $12.00 | $6.00 |

The smallest slices are v6e-1, which is 1 chip, and v5p-8, which is 4 chips ($16.80/h). v6e is in zones us-east5-a/b, us-east1-d and us-central1-b; v5p is in us-east5-a and us-central1-a.

Compute Engine GPU VM prices per hour in us-central1 (Iowa, the region Google's page shows), re-read on 17 Dec 2026 (the Spot price changes daily):

| VM | GPU | On demand | Flex-start | Spot |
|---|---|---|---|---|
| `g4-standard-48` | 1× RTX PRO 6000, 96 GB | $4.49993 | $2.25 | $1.78458 |
| `a2-ultragpu-1g` | 1× A100 80 GB | $5.06880 | $2.40 | $3.04113 |
| `a2-highgpu-1g` | 1× A100 40 GB | $3.67339 | $2.00 | $2.20401 |
| `g2-standard-8` | 1× L4, 24 GB | $0.85362 | none | $0.51083 |
| `g2-standard-4` | 1× L4, 24 GB | $0.70683 | none | $0.42302 |

Vertex AI custom training runs a job and shuts its machine down when the job ends. Its own price page (cloud.google.com/vertex-ai/pricing, us-central1, read 17 Dec 2026) lists `a2-highgpu-1g` at $4.42525 per hour for training, its A100 40 GB included. Its A100 80 GB and L4 machines are priced as a card ($3.92808 and $0.64405 per hour, the A100 80 GB plus a $0.58921 fee) on top of a machine. The same page's $4.22 and $5.78 rows for `a2-highgpu-1g` and `a2-ultragpu-1g`, and $0.81 for `g2-standard-4`, are for serving predictions, not training.

Single-H100 VMs aren't on the price list. Other costs: Hyperdisk Balanced is $0.000109589 per GiB-hour (IOPS over 3,000 and throughput over 140 MBps cost extra), an external IP is $0.005/h, and Standard Tier internet egress is free for the first 200 GiB a month. Premium is the default, so I pick Standard. Studywick 0.0's estimate is in [Decisions](../docs/DECISIONS.md); I'll estimate the other models' runs once their training stacks are confirmed.

As of 17 Dec 2026, nothing is set up for Studywick 0.0 on Google Cloud: no billing, budget, quota or run. On 2 Dec the free trial was over and both old billing accounts were closed, so the APIs, budget and quotas couldn't be set ("Billing required"). I'll set them up only once the cost is checked and approved.

Once my dad approves the billing account, the setup checklist is:
1. Create a project for the run and link it to the billing account.
2. Set a $50/month budget with alerts at 50, 90 and 100%. Alerts only email, so the budget also sends to a Pub/Sub topic that triggers a Cloud Run function which turns billing off for the project at 100%, the way Google's "Disable billing usage with notifications" guide does it (read 17 Dec 2026).
3. Turn on the Vertex AI, Compute Engine and Cloud TPU APIs, plus the Cloud Billing, Pub/Sub and Cloud Run functions APIs that the shut-off in step 2 uses.
4. Request quota, since new accounts start at 0: GPUs (all regions) at 1 and the RTX PRO 6000 quota in us-central1 at 1, regular and preemptible (`GPU_FAMILY:NVIDIA_RTX_PRO_6000`, `PREEMPTIBLE_NVIDIA_RTX_PRO_6000_GPUS`; Flex-start and Spot use preemptible), Vertex AI's custom-training A100 quota in us-central1 at 1 for Studywick 0.0, plus TPU v6e and v5p at 8 chips each in us-east5-a for the main models.
5. Give every training job a 4-hour limit (`scheduling.timeout: 14400s` in the custom job's config; the default is 7 days).
6. Sign in with `gcloud auth login` on my Mac (done 17 Dec; gcloud was installed on 2 Dec with `brew install --cask gcloud-cli`, 0.5 GB).

My fine-tuning lessons are in `../training/KARPATHY-LESSONS.md`.

## Live search and training stay separate (11 Dec 2026)

Brave Search is for live retrieval while a model answers, and only that. Workbench's `--web-search` ([`../harness/README.md`](../harness/README.md), "Web search") sends a query to Brave's official MCP server and hands the results to the model for that turn; the answer itself still comes from Asterow Code on the Mac Studio.
- Brave's results, and every conversation that used them, stay out of training data, evaluation data and NoCap Bench. Brave's Search API terms (updated 1 Sep 2026) forbid using results to "create, evaluate, train, re-train, fine-tune, benchmark" models. Workbench keeps the excerpts out of its session files, and any exporter I write later skips a session that holds a `brave_` tool call.
- Google is a candidate for a separate experiment on training data. Which endpoint, and what it would do (finding sources, preparing a dataset, or something else), is still open, and I'll check Google's terms for that exact use before anything runs. Nothing calls Google yet.
- The training workflow stays as it is: the data scripts in `../training/` and lazy-train don't search.

## Asterow 1.0 Fast on the Mac mini, for now

Until the Studio arrives, I use Asterow 1.0 Fast on the Mac mini. Once it is installed in Docker Model Runner under a name like `asterow-fast-1.0`, Workbench counts it as an Asterow model: `asterow --model asterow-fast-1.0`, or `"model": "asterow-fast-1.0"` in `~/.asterow/config.json`. Nothing picks it on its own, so a missing Asterow Code is still an error that names it. Its base, IBM's Granite 4.2 3B, is still the newest small Granite: `ibm-granite/granite-4.2-3b` at revision `4e9c275` (updated 20 Oct 2026; its GGUF repository is at `c40945d`), checked on Hugging Face on 11 Dec 2026. IBM's uploads since then are previews and side models (the Granite 4.1 previews, Granite Switch), not a newer 3B. The adapter was trained on that base on 2 Dec, and it still answers to the Hyperal name it was trained with.

## Rules

- I use open weights only, for every base and every model that writes training data.
- While models are loaded, at least 8 GB of memory stays free. I set this rule on 21 Nov and eased it on 24 Nov.
- I use full precision wherever it fits; otherwise I compress one step at a time (8 → 6 → 5 bits), never to 2 or 3 bits. I set this rule on 21 Nov and overrode it once, on 2 Dec, for Asterow 1.0's teacher on Kaggle ("whatever works").
- I never train or tune on [NoCap Bench](https://github.com/mothorn/nocap-bench). Before each training run, the data has to pass its `filter.mjs`, which finds anything too close to a task. The data scripts don't call it yet; wiring it in comes before the first Chat, Code or Studywick run.
- A model ships only if its receipts show it beats its own base.
- No real student's classes, grades or notes, mine included, go into any training set. Studywick 1.0 learns from made-up school weeks. Studywick 0.0 learns from made-up practice weeks and from openly licensed, human-made course catalogs and academic material, and I check each source's license before I use it.
- Search results never become training or evaluation data ("Live search and training stay separate", above).

## Releasing

My first release, Asterow 1.0 and 1.0 Fast, came out under Apache 2.0 on 4 Dec 2026. Chat, Code and Studywick 1.0 will be too, on Hugging Face with their receipts (see "The main models" and "Receipts"), keeping the bases' license terms and credits.

## How to check it

`bun models/doctor.ts` checks the machine that serves the models, one line per check: the endpoint, Docker's llama.cpp, memory, disk, and each model as `asterow.json` maps it. It loads no model unless you add `--live`, which sends each model an algebra problem, an image and a tool call and records the results. `bun test models/doctor.test.ts` runs the doctor's own tests on fixtures. For a model itself, the check is its receipt ("Receipts", above).

[Back to the project](../README.md)
