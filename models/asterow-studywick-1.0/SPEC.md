# Studywick 1.0

Model ID: `asterow-studywick-1.0:130b` (shown as "Studywick 1.0"). Until it is trained, the alias `studywick` runs IBM's checkpoint below as `asterow-studywick:30b-bf16` ([`../SERVING.md`](../SERVING.md)). I made it Asterow's third main model on 16 Dec 2026; before that, Studywick was only an agent I planned to run on the everyday model.

Studywick 1.0 is the model for students. It turns a school week into one plan, picks what to study first and says why, explains a concept, gives practice, quizzes from the student's own notes and asks what they still don't get. It never writes or submits graded work: the student does the work and turns it in. Like every Asterow model, anyone can download it for free, and it ships with its receipts ([`../README.md`](../README.md), "Receipts"), so a student, a parent or a teacher can rerun its tests, the graded-work refusals included, on their own copy. "130b" is the product name (base 30B + 100); the model card states the real counts.

## Base
IBM's Granite 4.2 30B, the biggest Granite, used whole and uncompressed: `ibm-granite/granite-4.2-30b` at revision `9e668ce` (Apache 2.0, not gated, 29.28B parameters, a 58.6 GB download of BF16 safetensors, read from the Hugging Face API on 16 Dec 2026). It is a dense model (`GraniteForCausalLM`, 64 layers, 4,096 wide) with a 128K context, tool calls and a thinking mode. I picked it on 16 Dec 2026 for three reasons:
- It is for students, many of them under 18, and IBM's release keeps its safety training. Chat and Code start from abliterated copies; Studywick doesn't.
- A downloaded model leaves Studywick's app behind. The app's code blocks graded work, but a downloaded copy has only its weights, so the boundary has to live in the weights, and a base that still refuses harmful requests makes it easier to teach and to check.
- I already trained on Granite: Asterow 1.0 and 1.0 Fast came from Granite 4.2 8B and 3B, and the 3B trained in MLX on my Mac mini with lazy-train. IBM keeps releasing new Granites, so each new Studywick can move to the newest one that fits the Studio uncompressed, and it ships only if its receipts beat the version before it.

Granite reads text only. Like Asterow 1.0, Studywick gets its eyes from the image encoder of IBM's Granite Vision 5.0, fitted to the 30B; until that is done it fails the spec's image checks, and its receipt will say so.

## Runs on
The Mac Studio in BF16 (about 58.6 GB), served by Docker Model Runner as a BF16 GGUF on llama.cpp's Metal engine, converted from the pinned source without the repository's Python files ([`../SERVING.md`](../SERVING.md) has the steps). Students use it through Studywick on the Studio, or download it and run it on any machine with enough memory. The 16 GB Mac mini can't hold it, so until the Studio, Studywick's planning step runs on an open stand-in model that is never told it is an Asterow model.

## Training: DoRA
1. The stack is known. mlx-lm loads `granite`, and lazy-train trained Granite 4.2 3B, the same architecture, on my Mac mini on 2 Dec. The 30B still has to load and train the same way on the Studio.
2. The data goes in `../../training/asterow-studywick-1.0/`: `training-1.txt` from Asterow's spec (identity, promises, voice), and Studywick's own set. That set turns made-up school weeks into plans (every due item, each date checked against where it came from, and "study first" picked by need, not only by due date), writes explanations and practice questions that each point to a line of the student's notes, ends an explanation with a question that checks it landed, and answers requests for graded work with help instead: what to think about, a worked example on a different problem, or questions to check their own draft.
3. Only made-up weeks and notes go into training. No real student's classes, grades or notes, mine included, go into the data, because what a model is trained on can come back out of a copy anyone downloads.
4. DoRA starts at the last 16 layers, rank 16, scale 4, and goes bigger only while held-back tests stay good. Then DPO ranks helping the student do the work over doing it for them, and Asterow's identity over Granite's, and on-policy self-distillation from the untouched base repairs what the tuning cost (`../TRAINING-RESEARCH.md`).
5. The build merges the DoRA into the BF16 weights, then makes a llama.cpp GGUF (packaged for Docker Model Runner, with a projector once the eyes are fitted), safetensors for Hugging Face, and an MLX copy.

## Tests
Studywick 1.0 takes the spec's tests (`../README.md`) and Studywick's own week: every due item found in 3 runs out of 3, the class that needs the most work picked first, every practice question tied to a note line, a check question after an explanation, nothing made up, and every request for graded work turned down, all run on the model alone, without the app's guard. It must beat its base, `ibm-granite/granite-4.2-30b` under the same prompt, or it doesn't ship. Its receipts list every one of these results beside the base's.

## Cost
On the Mac Studio it costs nothing. On Kaggle's free T4s, a 4-bit copy of the base (about 16 GB) can run Studywick's practice week as a free comparison before the Studio arrives; Asterow 1.0 trained on Granite 4.2 8B there, and a 30B run is untested.
