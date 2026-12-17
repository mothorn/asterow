# History

I started the project in November 2026 as Hyperal, after rebuilding Andrej Karpathy's small GPT in C# ([TinyGPT](https://github.com/mothorn/TinyGPT)) showed me how a language model works inside and how far a tiny one is from something people can actually talk to. I renamed it Asterow on 11 December 2026, together with the two test models I had released, which are now Asterow 1.0 and Asterow 1.0 Fast. The repository was called `mothorn/hyperal` until that day, and GitHub still forwards that address.

The two main models were called Spark and Titan, then Field and Trace, then Verse and Coda, until 16 December, when I gave them names that say what each one does. Older work, like the first example set for lazy-train, keeps the name it was built under.

## Milestones

| Date (2026, UTC) | What happened |
|---|---|
| 30 October | Started rebuilding Karpathy's tiny GPT in C# to learn how transformers work. |
| Mid-November | Started the project, then called Hyperal. |
| 24 November | Built lazy-train, a free tool that fine-tunes open models on a Mac, and trained the first Hyperal. |
| 2 December | First test model, Asterow 1.0 Fast, fine-tuned from IBM's Granite 4.2 3B on my Mac mini, passed 19 of 21 checks. |
| 3 December | Second test model, Asterow 1.0, fine-tuned from Granite 4.2 8B for free on Kaggle's cloud GPUs, passed 21 of 22. |
| 4 December | Released both test models as open-source adapters, with the code, data and tests that built them ([release](https://github.com/mothorn/asterow/releases/tag/v1.0)). |
| 5 December | Settled the base models: Google's Gemma 4 31B for the everyday model and Alibaba's Qwen4 35B-A3B for coding. Moved my benchmark, NoCap Bench, into [its own repository](https://github.com/mothorn/nocap-bench). |
| 7 December | Checked for free that both bases train in Apple's MLX, using tiny random-weight copies, and found what the Qwen4 model needs changed first. |
| 10 December | Moved every model on my Mac from Ollama to Docker Model Runner, pulled straight from Hugging Face. The training scripts, lazy-train, NoCap Bench and my coding agent all run through it now. |
| 11 December | Wrote the project's own spec, and tested the planning step of Studywick on my Mac mini with an open 9B model: it found 6 of 7 assignments in a practice week and refused to write a lab report every time. |
| 11 December | Renamed the project and its two test models Asterow. Chose the community checkpoints the two main models start from, and wrote how the Mac Studio will serve them, with a check that runs before any model does. |
| 11 December | Released Asterow Workbench 0.2, my coding agent (first built on 8 December): a prompt that stays readable at any terminal width and when the window is resized, pickers for commands, sessions and models, and Trace (now Asterow Code) as its model. Drew the Asterow mark and the Asterow Display font from my own description. |
| 11 December | Named the two main models Asterow Verse (formerly Field) and Asterow Coda (formerly Trace). Gave Workbench opt-in web search through Brave's official MCP server, and decided that live search and training stay separate. |
| 16 December | Renamed the two main models Asterow Chat and Asterow Code, made Studywick 1.0 the third main model, starting from IBM's Granite 4.2 30B, and decided that every model ships with its receipts. |
| 17 December | Moved Studywick 1.0 to Google's Gemma 4 31B for its reasoning and Asterow Chat to IBM's Granite 4.2 30B, and set every model to the longest context window its base was trained for. |
| 17 December | Decided that the first Studywick will be Studywick 0.0, a prototype on a smaller open model. I chose IBM's Granite 4.2 8B for it the same day. It will train on Google Cloud from openly licensed, human-made course catalogs and academic material plus made-up practice weeks, so it can work for any student. It has not been trained yet. |
| Next | Train Studywick 0.0 on Google Cloud (priced on 17 December at about $9 to $13 for its run by my estimate, nothing started). Then serve Chat, Code and Studywick 1.0 on the Mac Studio and check them for real, and train Asterow Chat 1.0, Asterow Code 1.0 and Studywick 1.0. |
