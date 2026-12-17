# Training data and checks

This folder holds Asterow's spec and what is built from it: the facts prompt, the cached training questions, the test images and the scripts that talk to a model and check it. It is for anyone who wants to see what the models are taught, or to run the same checks on a model of their own. Start with [`asterow-spec.md`](asterow-spec.md), the promises everything else here comes from.

## What's in this folder

| File | What it is |
|---|---|
| [`asterow-spec.md`](asterow-spec.md) | Asterow's specification, in my words. Every promise that is the model's job becomes training data and a check in `test.py`. |
| [`facts.txt`](facts.txt) | The facts prompt each model's base answers with while it writes that model's training data. `{NAME}` is replaced by the model's name. |
| [`questions-1.json`](questions-1.json) | The cached questions for `training-1`, grouped by category, so every model is asked the same ones. [`../models/README.md`](../models/README.md), "Training data per model", says which are still missing. |
| [`tool-requests.json`](tool-requests.json) | Requests (browser tasks, everyday tasks and ones that need no tool) that each base answers with tools available, so training keeps the tool calls the base already makes. |
| [`model_runner.py`](model_runner.py) | The shared client for Docker Model Runner. It turns `chat`, `code` and `studywick` into the exact IDs in [`../models/asterow.json`](../models/asterow.json), keeps one model loaded at a time, and refuses a model too big for the Mac it would load on. |
| [`test.py`](test.py) | Checks an installed model against the spec: identity, honesty, Asterow's facts, images, follow-ups and tool calls. It writes a report next to itself and exits 1 if any check fails. |
| [`test-images/`](test-images/) | Two text-only Wikipedia screenshots that `test.py` reads, with their license in [`SOURCES.md`](test-images/SOURCES.md) (CC BY-SA 4.0). |
| [`images/coco/SOURCES.tsv`](images/coco/SOURCES.tsv) | The license and Flickr link for each of the 500 COCO photos that `training-2` uses. The photos themselves aren't published. |
| [`KARPATHY-LESSONS.md`](KARPATHY-LESSONS.md) | What Andrej Karpathy's "Let's build GPT" video taught me about training, and the lessons I use. |

## What stays on my Mac
The `make_*` scripts that write each model's training data stay on my Mac, the same rule I set for the brand files: I publish what a script makes, not the script. Three of the four read a style prompt I keep private, so they wouldn't run anywhere else anyway. Each model's data folder (`training/<model name>/`) and the reports `test.py` writes (`test-<model name>.txt`) stay on my Mac too.

## How to check it
With a model installed in Docker Model Runner (`docker model ls` lists them), run from the repository folder:

```bash
python3 training/test.py <model name> "<display name>"
python3 training/model_runner.py <model> "<question>" [image ...]
```

The first runs every spec check and writes the report; the second asks one question, with any images listed after it. Asterow Chat, Asterow Code and Studywick 1.0 won't be installed anywhere until the Mac Studio, so for now these run only on other models.

[Back to the project](../README.md)
