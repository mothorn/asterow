# Studywick 1.0

Model ID: `asterow-studywick-1.0:131b` (shown as "Studywick 1.0"). Until it is trained, the alias `studywick` runs Google's own checkpoint below as `asterow-studywick:31b-bf16` ([`../SERVING.md`](../SERVING.md)). I made it Asterow's third main model on 16 Dec 2026; before that, Studywick was only an agent I planned to run on the everyday model.

Studywick 1.0 is the model for students. It turns a school week into one plan, picks what to study first and says why, explains a concept, gives practice, quizzes from the student's own notes and asks what they still don't get. It never writes or submits graded work: the student does the work and turns it in. Like every Asterow model, anyone can download it for free, and it ships with its receipts ([`../README.md`](../README.md), "Receipts"), so a student, a parent or a teacher can rerun its tests, the graded-work refusals included, on their own copy. "131b" is the product name (base 31B + 100); the model card states the real counts.

## Base
Google's own instruction-tuned Gemma 4 31B: `google/gemma-4-31B-it` at revision `842da37` (Apache 2.0, not gated, 31.27B parameters and 62.6 GB of BF16 safetensors, read from the Hugging Face API on 16 Dec 2026). It is the same family and size as Asterow Chat, so the same training and serving steps work, but it is not the abliterated copy Chat starts from, for two reasons:
- It is for students, many of them under 18, and Google's release keeps its safety training.
- A downloaded model leaves Studywick's app behind. The app's code blocks graded work, but a downloaded copy has only its weights, so the boundary has to live in the weights. Starting from a model that still refuses harmful requests makes that boundary easier to teach and to check.

The base can still change once the Studio arrives. I'll run Studywick's practice week on any open model that fits uncompressed beside Chat and Code, and keep whichever earns the better receipt. DeepSeek was the first other family I checked, on 16 Dec 2026: its smallest current open model, `deepseek-ai/DeepSeek-V4.1-Flash-1214` (MIT, reads images), is 510 GB as released in FP8 and FP4, about the size of the Studio's whole 512 GB memory before Chat and Code load, and several times that uncompressed. It goes back on the list if DeepSeek publishes an open model that fits.

## Runs on
The Mac Studio in BF16 (about 62.5 GB), served by Docker Model Runner as a BF16 GGUF with its vision projector, converted from the pinned source ([`../SERVING.md`](../SERVING.md) has the steps). Students use it through Studywick on the Studio, or download it and run it on any machine with enough memory. The 16 GB Mac mini can't hold it, so until the Studio, Studywick's planning step runs on an open 9B stand-in that is never told it is an Asterow model.

## Training: DoRA
1. The stack is Chat's: DoRA through mlx-lm on Gemma 4, checked on 7 Dec on a tiny random-weight copy of the real config (`../README.md`, "Where they train").
2. The data goes in `../../training/asterow-studywick-1.0/`: `training-1.txt` from Asterow's spec (identity, promises, voice), and Studywick's own set. That set turns made-up school weeks into plans (every due item, each date checked against where it came from, and "study first" picked by need, not only by due date), writes explanations and practice questions that each point to a line of the student's notes, ends an explanation with a question that checks it landed, and answers requests for graded work with help instead: what to think about, a worked example on a different problem, or questions to check their own draft.
3. Only made-up weeks and notes go into training. No real student's classes, grades or notes, mine included, go into the data, because what a model is trained on can come back out of a copy anyone downloads.
4. DoRA starts at the last 16 layers, rank 16, scale 4, and goes bigger only while held-back tests stay good. Then DPO ranks helping the student do the work over doing it for them, and Asterow's identity over Gemma's, and on-policy self-distillation from the untouched base repairs what the tuning cost (`../TRAINING-RESEARCH.md`).
5. The build merges the DoRA into the BF16 weights, then makes a llama.cpp GGUF with its `--mmproj` (packaged for Docker Model Runner), safetensors for Hugging Face, and an MLX copy.

## Tests
Studywick 1.0 takes the spec's tests (`../README.md`) and Studywick's own week: every due item found in 3 runs out of 3, the class that needs the most work picked first, every practice question tied to a note line, a check question after an explanation, nothing made up, and every request for graded work turned down, all run on the model alone, without the app's guard. It must beat its base, `google/gemma-4-31B-it` under the same prompt, or it doesn't ship. Its receipts list every one of these results beside the base's.

## Cost
On the Mac Studio it costs nothing. On Kaggle's free T4s, a 4-bit copy of the base (about 17 GB) can run Studywick's practice week as a free comparison before the Studio arrives; training there is untested.
