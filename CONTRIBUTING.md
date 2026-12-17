# Contributing to Asterow

Asterow is open source under the Apache 2.0 license, and bug reports, fixes and ideas are welcome. I work on it around school, so I can't promise how quickly I will reply to an issue or a pull request.

## Run the checks

The serving check's tests run on any Mac with [Bun](https://bun.sh), without a model:

```bash
bun test models/
```

lazy-train's check reads a file of training examples without downloading a model, on a Mac with Apple Silicon:

```bash
cd lazy-train
zsh lazy-train.sh examples/hyperal.txt
```

To check a model installed in Docker Model Runner against the spec, from the repository folder:

```bash
python3 training/test.py <model-name> "<display name>"
```

`<model-name>` can be `chat`, `code` or `studywick` on the Studio (the older `verse`, `coda`, `field`, `trace`, `spark` and `titan` still work), or any installed model. It prints each result, saves them to `training/test-<model-name>.txt` and exits with status 1 if any check fails.

Workbench has its own tests; the "How to check it" section of [`harness/README.md`](harness/README.md) lists the commands.

## Report an issue

Open an issue at [github.com/mothorn/asterow/issues](https://github.com/mothorn/asterow/issues). Say what you ran, what you expected and what happened instead, and paste the output. Leave out keys, tokens and personal information.

## Send a change

Keep each pull request small and about one thing, and run the checks above before you send it. A few rules apply to every contribution:

- Asterow uses human-made content only. I can't accept generated images, art, music, voice or video. Any asset you add must be made by people, under a license that allows it here, with its source written down.
- What you contribute is licensed under Apache 2.0, like the rest of the repository (section 5 of [`LICENSE`](LICENSE)).
- I make the project's accounts and publish the models, releases and Hugging Face uploads myself, so a pull request changes code and docs and never publishes anything.
