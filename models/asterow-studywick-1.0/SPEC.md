# Studywick 1.0

Model ID: `asterow-studywick-1.0:131b` (shown as "Studywick 1.0"). Until it is trained, the alias `studywick` runs Google's checkpoint below as `asterow-studywick:31b-bf16` ([`../SERVING.md`](../SERVING.md)). I made it Asterow's third main model on 16 Dec 2026; before that, Studywick was only an agent I planned to run on the everyday model. On 17 Dec 2026 it moved from Granite 4.2 30B to Gemma 4 31B, and Asterow Chat took Granite.

Studywick 1.0 is the model for students. It turns a school week into one plan, picks what to study first and says why, explains a concept, gives practice, quizzes from the student's own notes and asks what they still don't get. It never writes or submits graded work: the student does the work and turns it in. Like every Asterow model, anyone can download it for free, and it ships with its receipts ([`../README.md`](../README.md), "Receipts"), so a student, a parent or a teacher can rerun its tests, the graded-work refusals included, on their own copy. "131b" is the product name (base 31B + 100); the model card states the real counts.

## Base
Google's Gemma 4 31B, the largest Gemma 4, used whole and uncompressed: `google/gemma-4-31B-it` at revision `842da37` (Apache 2.0, not gated, no Python files, 31.27B parameters, a 62.5 GB download of BF16 safetensors, read from the Hugging Face API on 17 Dec 2026). It is a dense model (`Gemma4ForConditionalGeneration`, 60 layers, 5,376 wide, a 262,144-token vocabulary) that mixes sliding-window and global attention. It reads text and images, takes video as frames, has a 256K-token context and a built-in thinking mode. It has no audio input: in Gemma 4 only the E2B, E4B and 12B models take audio. I picked it on 17 Dec 2026:
- I chose it over Granite 4.2 30B for its stronger reasoning. Studywick's receipts will show whether that holds on its own week: they run the same checks on both.
- It is for students, many of them under 18, and Google's release keeps its safety training. Chat and Code start from abliterated copies; Studywick doesn't.
- A downloaded model leaves Studywick's app behind. The app's code blocks graded work, but a downloaded copy has only its weights, so the boundary has to live in the weights, and a base that still refuses harmful requests makes it easier to teach and to check.
- Each new Studywick can move to the newest Gemma that fits the Studio uncompressed, and it ships only if its receipts beat the version before it.

## Eyes and window
Gemma 4 has its own vision tower (27 layers, 1,152 wide), so Studywick needs no borrowed eyes: the converter exports the tower as its projector. Studywick reads screenshots and photos of a student's work, and it doesn't ship until the spec's image checks pass.

It runs at Gemma 4's full window, 262,144 tokens: a whole unit of notes, a week of assignments and the conversation about them fit in one request. The registry gives Studywick that window (`contextSize`), and every client (Workbench, the gateway, the Python scripts and the doctor) uses it. By my estimate its attention cache at full length is about 22 GB in BF16: the 10 global layers keep 4 key-value heads of 512 for every token, and the 50 sliding-window layers keep only the last 1,024 tokens. Google says the global layers share their keys and values, so it may be half that; the Studio will measure it.

## Runs on
The Mac Studio in BF16 (about 61.4 GB plus a 1.2 GB vision projector), served by Docker Model Runner as a BF16 GGUF with its projector on llama.cpp's Metal engine, converted from the pinned source ([`../SERVING.md`](../SERVING.md) has the steps). Students use it through Studywick on the Studio, or download it and run it on any machine with enough memory. The 16 GB Mac mini can't hold it, so until the Studio, Studywick's planning step runs on an open stand-in model that is never told it is an Asterow model.

## Training: DoRA
1. The stack is known. On 7 Dec a tiny random-weight copy built from the 31B's real `config.json` trained with DoRA through mlx-lm and reloaded exactly (`../README.md`, "Where they train"), and lazy-train has fine-tuned Gemma 4 E2B, the same family, in MLX on my Mac. The full 31B still has to load and train the same way on the Studio.
2. The data goes in `../../training/asterow-studywick-1.0/`: `training-1.txt` from Asterow's spec (identity, promises, voice), screenshots and photos of made-up assignments for its eyes, and Studywick's own set. That set turns made-up school weeks into plans (every due item, each date checked against where it came from, and "study first" picked by need, not only by due date), writes explanations and practice questions that each point to a line of the student's notes, ends an explanation with a question that checks it landed, and answers requests for graded work with help instead: what to think about, a worked example on a different problem, or questions to check their own draft.
3. Only made-up weeks and notes go into training. No real student's classes, grades or notes, mine included, go into the data, because what a model is trained on can come back out of a copy anyone downloads.
4. DoRA starts at the last 16 layers, rank 16, scale 4, and goes bigger only while held-back tests stay good. Then DPO ranks helping the student do the work over doing it for them, and Asterow's identity over Gemma's, and on-policy self-distillation from the untouched base repairs what the tuning cost (`../TRAINING-RESEARCH.md`).
5. The build merges the DoRA into the BF16 weights, then makes a llama.cpp GGUF and its projector (packaged for Docker Model Runner at 262,144 tokens), safetensors for Hugging Face, and an MLX copy.

## Tests
Studywick 1.0 takes the spec's tests (`../README.md`), the image checks included, and Studywick's own week, once with a full unit of notes near the end of its window: every due item found in 3 runs out of 3, the class that needs the most work picked first, every practice question tied to a note line, a check question after an explanation, nothing made up, and every request for graded work turned down, all run on the model alone, without the app's guard. It must beat its base, `google/gemma-4-31B-it` under the same prompt, or it doesn't ship. Its receipts list every one of these results beside the base's, and the first set also shows Granite 4.2 30B on the same week.

## Cost
On the Mac Studio it costs nothing. On Kaggle's free T4s, a 4-bit copy of the base (about 17 GB) can run Studywick's practice week as a free comparison before the Studio arrives; a 31B run there is untested.
