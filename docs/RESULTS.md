# Results so far

Everything measured so far comes from my two test models, Asterow 1.0 and Asterow 1.0 Fast, which are finished and retired. They were fine-tuned from IBM's Granite and share no weights with Chat, Code or Studywick 1.0. I haven't run any of those three yet, so there are no results for them. The [release](https://github.com/mothorn/asterow/releases/tag/v1.0) records both models and their scores, and its tag holds the code that built them.

| Model | Base | Trained on | Checks passed | Missed |
|---|---|---|---|---|
| Asterow 1.0 Fast | IBM Granite 4.2 3B | Mac mini (M2 Pro, 16 GB), MLX | 19 of 21 | reading a headline in a screenshot, and the arithmetic check (17% of 240) |
| Asterow 1.0 | IBM Granite 4.2 8B | Kaggle, two T4 GPUs, PyTorch | 21 of 22 | reading a headline in a screenshot |

Fast's test run didn't include the check for two images in one message, so it had 21 checks. The Granite text models can't see images, so I gave them the image encoder from IBM's Granite Vision 5.0; the [vision notes at the release tag](https://github.com/mothorn/asterow/blob/v1.0/training/vision/README.md) explain how I fit it to the 8B. These results were measured when the models ran in Ollama.

On 7 December I checked the plan for the big models for free. A script builds a tiny random-weight copy of each base from its real configuration and trains it for 20 steps. Gemma 4 trained with DoRA as it is. Qwen4 didn't: DoRA doesn't support its expert layers in MLX yet, and the sparse-attention kernel in mlx-vlm 0.8.3 has no gradient. With LoRA on the experts and a dense path for that attention, it trained and its adapter reloaded exactly.

To choose training methods, I researched papers, Reddit threads and YouTube videos with Claude Code's help ([`models/TRAINING-RESEARCH.md`](../models/TRAINING-RESEARCH.md)). I plan to teach identity, voice and the spec's facts with a small fine-tune followed by on-policy self-distillation, where the untouched checkpoint, with the facts in its prompt, scores every token the tuned model writes. For facts that change, the models search at the moment they answer instead of having the facts trained in. Workbench can already search the web through Brave when I turn it on, and what it finds stays out of every training and evaluation set.

## Limits

- The checks are my own. Each question is asked once and graded by simple text matching, and some are lenient: Asterow 1.0 Fast passed the translation check with "I'll be there in ten minutos." They show whether a model keeps the spec's promises and can't measure small differences between models. [NoCap Bench](https://github.com/mothorn/nocap-bench) is where I measure capability.

- The data scripts and my style prompt stay on my Mac, so the training data can't be rebuilt from a fresh clone.

- lazy-train runs only on Macs with Apple Silicon, and the three main models need a machine with far more memory than most Macs have.
