# Credits and licenses

## How I built it

I set the goals, chose the models and methods, and made the calls on cost and tradeoffs. Claude Code, Anthropic's coding agent, wrote most of the code under my direction and helped me write the documentation; every commit in this repository lists it as a co-author.

## Licenses

The code in this repository is under the Apache 2.0 license ([`LICENSE`](../LICENSE)). Chat starts from stuarch's abliterated copy of IBM's Granite 4.2 30B, Code from Nu0p's abliterated copy of Alibaba's Qwen4 35B-A3B, and Studywick 1.0 from Google's Gemma 4 31B, all under Apache 2.0. Studywick 0.0 will start from IBM's Granite 4.2 8B, also Apache 2.0. The released test models, Asterow 1.0 and 1.0 Fast, are fine-tuned from IBM's Granite 4.2 8B and 3B and use the image encoder from IBM's Granite Vision 5.0, also Apache 2.0, and Chat will use it too.

Workbench's design was studied against three open-source coding agents, OpenCode, OpenClaw and Pi (all MIT), and its terminal interface borrows ideas from the public documentation of Mistral Vibe, Gemini CLI and Claude Code; no code was copied from any of them ([`harness/THIRD_PARTY.md`](../harness/THIRD_PARTY.md)). Its optional web search runs Brave's official MCP server, `@brave/brave-search-mcp-server` (MIT), which is installed separately and not included here.

The Asterow mark and the Asterow Display font in [`harness/brand/`](../harness/brand/) were built in code from my own description, with no image model, and are under the same Apache 2.0 license as the code. The test screenshots show two Wikipedia articles (CC BY-SA 4.0, listed in [`SOURCES.md`](../training/test-images/SOURCES.md)). The 500 training photos come from COCO 2017 and aren't included; [`SOURCES.tsv`](../training/images/coco/SOURCES.tsv) lists each one's license.
