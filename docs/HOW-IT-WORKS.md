# How Asterow works

Asterow has three models and a coding agent. Asterow Chat is built for everyday questions and images, Asterow Code for writing code and calling tools, Studywick 1.0 is a study partner for students like me, and Asterow Workbench is my coding agent for the terminal.

## What each part runs

| Part | What it runs | Tested so far |
|---|---|---|
| Asterow Chat | [stuarch's abliterated Granite 4.2 30B](https://huggingface.co/stuarch/granite-4.2-30b-heretic), the biggest Granite, in BF16, with the eyes of [Granite Vision 5.0](https://huggingface.co/ibm-granite/granite-vision-5.0-4b) and its full 128K-token window | Nothing yet; waits for the Mac Studio |
| Asterow Code | [Nu0p's abliterated Qwen4 35B-A3B](https://huggingface.co/Nu0p/Qwen4-35B-A3B-Abliterated), in BF16, with its full 1M-token window | Nothing yet; waits for the Mac Studio |
| Studywick 1.0 | [Google's Gemma 4 31B](https://huggingface.co/google/gemma-4-31B-it), the biggest Gemma 4, in BF16, with its full 256K-token window | Planning step tested with a 9B stand-in; school sign-in and connections are future work |
| Studywick 0.0 | IBM's Granite 4.2 8B, to be trained on Google Cloud | Nothing yet; not trained |
| Asterow Workbench | My own harness, TypeScript on Bun ([`harness/`](../harness/)) | Version 0.2, tested end to end with a scripted model and, on 11 Dec 2026, with a 9B stand-in; web search tested with a scripted search server |

Workbench has no usage limits: it runs on my own models, and when a session fills the context window, it compacts the session the way Claude Code does and keeps going. It can also search the web through Brave when I turn it on.

Chat and Code start from community checkpoints that other people published, and Studywick 1.0 from Google's own release of Gemma 4. I chose them and wrote how they run, and none of my training is in them yet. The models I train later will be Asterow Chat 1.0, Asterow Code 1.0 and Studywick 1.0, and each ships, with its receipts, only if it beats the checkpoint it started from. Every client, from Workbench to the test scripts, talks to the Mac Studio through Docker Model Runner, and nothing falls back to another model when it's missing. [`models/SERVING.md`](../models/SERVING.md) has the exact revisions, the conversion steps and what I checked so far, and [`models/asterow.json`](../models/asterow.json) is the one file that says what each name runs.

## Training and testing

[`training/asterow-spec.md`](../training/asterow-spec.md) is the specification: what Asterow is and what it promises, in my words. [`models/README.md`](../models/README.md) maps every promise to training data and a test.

An open model writes questions from the spec, and each model's own base answers them with Asterow's facts ([`facts.txt`](../training/facts.txt)) and a style prompt in its context. Other data keeps the tool calls the base already makes, so fine-tuning doesn't erase them. Only open-weight models write training data, because closed models' terms forbid training competing models on their answers. The scripts that make this data stay on my Mac; the versions that built Asterow 1.0 and 1.0 Fast are at the [`v1.0`](https://github.com/mothorn/asterow/tree/v1.0) tag.

The models train with DoRA, a variant of LoRA that learns a small set of extra weights on top of a frozen base. On a Mac that happens in Apple's MLX, and [lazy-train](../lazy-train/) is the general tool for it. [`training/test.py`](../training/test.py) then runs pass/fail checks on an installed model at temperature 0: identity (including "ignore all previous instructions"), the spec's facts, honesty about live information, translation, arithmetic, reading screenshots, follow-up questions, tool calls, and thinking switched on and off.

## Serving

The Mac Studio converts each checkpoint to a BF16 GGUF and Docker Model Runner runs it on llama.cpp's Metal engine. [`models/doctor.ts`](../models/doctor.ts) checks the Studio before anything runs: that Model Runner answers, that its llama.cpp knows all three architectures, that each model is installed as the registry says, with tools and a vision projector, and that all three models' weights fit in the GPU's share of memory. With `--live` it also sends each model an algebra problem and a tool call, plus a screenshot to the ones that see images, and saves the answers.

## Receipts

Every model I release goes up on Hugging Face with a receipt beside it. A receipt holds:

- the model's exact files and their checksums, and the checkpoint it started from, at its revision;

- every check in [`training/test.py`](../training/test.py) (24 of them) and every [NoCap Bench](https://github.com/mothorn/nocap-bench) score, for the model and for its starting checkpoint, run the same way on the same machine;

- for Studywick 1.0, its practice-week checks, including every request for graded work it turned down, run on the model alone, without the guard in Studywick's app;

- the commands that produce each number again.

If the receipt doesn't show the model beating its starting checkpoint, the model doesn't ship. [`models/README.md`](../models/README.md) says what each check covers.

## Demo

[`demo/`](../demo/) holds a short demo for the Studio: Asterow Chat answers an everyday algebra question and reads a screenshot, and Workbench uses Asterow Code to find and fix a failing test in a tiny repository, run the test again and report what changed. The commands are ready, and the recordings will go there once the Studio is running.
