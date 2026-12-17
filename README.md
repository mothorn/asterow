<p><picture><source media="(prefers-color-scheme: dark)" srcset="harness/brand/asterow-lockup-reversed.svg"><img src="harness/brand/asterow-lockup.svg" alt="Asterow" width="360"></picture></p>

# Asterow

Asterow is my own AI: open models I set up, fine-tune and run on a computer I own instead of a cloud company's servers. The whole project is open source, and every model I release is free for anyone to download. Every model ships with its test results beside those of the model it started from, so you can check my claims yourself.

## Try it in 60 seconds

lazy-train is the free trainer I wrote for the first models. On a Mac with Apple Silicon it checks a file of training examples without downloading a model:

```bash
git clone https://github.com/mothorn/asterow.git
cd asterow/lazy-train
zsh lazy-train.sh examples/hyperal.txt
```

For the 409 examples that trained the first Hyperal, it reports 369 to train on and 40 held back, then `The file looks good.` Training with lazy-train also needs [Docker Desktop](https://www.docker.com/products/docker-desktop/) with Model Runner turned on; [`lazy-train/README.md`](lazy-train/README.md) explains the steps.

## The parts

| Part | What it does | Status on 17 Dec 2026 |
|---|---|---|
| Asterow Chat | Everyday questions, writing, math, translation and images | Set up on paper; waits for the Mac Studio |
| Asterow Code | Coding agents and tool calls | Set up on paper; waits for the Mac Studio |
| Studywick 1.0 | Turns a student's week into one plan, picks what to study first and quizzes from their notes, and never writes or submits graded work | Planning step tested with a 9B stand-in; the model waits for the Mac Studio |
| Studywick 0.0 | A smaller first prototype of Studywick, to show that the idea works for students before I have the Mac Studio | Not trained yet; it will train on Google Cloud, on an open model I'll choose when I price the run |
| Asterow Workbench | My terminal coding agent, built on Asterow Code | Version 0.2, tested with a scripted model; waits for Asterow Code on the Studio |

The three main models will run on one machine, a Mac Studio with 512 GB of memory that I plan to get, so none of them has run for real yet. [How it works](docs/HOW-IT-WORKS.md) lists the checkpoint each one starts from and what I have tested so far. Before these, I trained two small test models from IBM's Granite, Asterow 1.0 and Asterow 1.0 Fast, which are finished and retired; their scores are in [Results](docs/RESULTS.md).

## Why it's different

Asterow does two things the AI assistants and agents I use don't:

- Anyone can download all three models, the student model included, and use them for anything, free, on their own computer and with no account.
- Every model ships with receipts: the result of every test it took, beside the same tests on the model it started from, and the commands that rerun them. I release a model only if its receipts show it beating that starting model, so nobody has to take my word for a score, and a parent or teacher can check for themselves that Studywick won't write a student's graded work.

## Where everything lives

Read more:

- [`docs/HOW-IT-WORKS.md`](docs/HOW-IT-WORKS.md): what each model runs, how training, testing and serving work, the receipts, and the demo.
- [`docs/RESULTS.md`](docs/RESULTS.md): what I have measured so far, and the limits of those checks.
- [`docs/DECISIONS.md`](docs/DECISIONS.md): the tradeoffs I chose, what went wrong and what I learned.
- [`docs/HISTORY.md`](docs/HISTORY.md): how the project started and its milestones.
- [`docs/CREDITS.md`](docs/CREDITS.md): licenses, credits for every model and asset, and how I built it with Claude Code.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to run the checks, report an issue or send a change.

The code:

- [`models/`](models/): the model registry, how the Studio serves Chat, Code and Studywick 1.0, the serving check, and the specs, plans and research for each.
- [`training/`](training/): the spec, the facts prompt, the cached questions, the client every script uses, and the tests with their screenshots.
- [`lazy-train/`](lazy-train/): the trainer and the first Hyperal's examples.
- [`harness/`](harness/): Asterow Workbench, my terminal coding agent, with its tests ([`harness/README.md`](harness/README.md)).
- [`harness/brand/`](harness/brand/): the Asterow mark, the lockup and the Asterow Display font.
- [`demo/`](demo/): the demo tasks for Chat and Workbench.

My benchmark, NoCap Bench, scores my models and any other model in [its own repository](https://github.com/mothorn/nocap-bench), and [TinyGPT](https://github.com/mothorn/TinyGPT) is where this started.

The code is under the Apache 2.0 license ([`LICENSE`](LICENSE)).
