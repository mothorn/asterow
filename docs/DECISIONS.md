# Decisions and what I learned

## Decisions and tradeoffs

- I run every model at its family's biggest open size, uncompressed. That rules out my 16 GB Mac mini for the real models and sets the hardware: Chat, Code and Studywick 1.0 take about 236 GB together in BF16, so I picked a Mac Studio with 512 GB over a 96 GB RTX PRO 6000 workstation at about the same price, which can't hold Code uncompressed.

- Granite's text model reads only text, so the Studio joins Chat's checkpoint with the eyes of IBM's Granite Vision 5.0, the way I gave Asterow 1.0 its eyes, and llama.cpp already runs that pairing.

- Every model runs at the longest context window its base was trained for: 131,072 tokens for Chat, 1,048,576 for Code and 262,144 for Studywick. By my estimate the caches for those windows add about 78 GB, which the 512 GB Studio holds; while Code itself trains, its served copy steps aside to leave room.

- Chat's and Code's checkpoints are abliterated: their authors removed the direction in the weights that makes a model refuse. Nu0p reports Code's checkpoint losing 5 to 8 points on MMLU, MMLU-Pro and TruthfulQA, and the refusals those two should keep have to come from my training and my tests instead of the base.

- Studywick 1.0 starts from Google's Gemma 4 31B, the biggest Gemma 4, whole and uncompressed, instead of an abliterated copy like Chat and Code. It is for students, and Google's release keeps its safety training. A downloaded copy also leaves the guard in Studywick's app behind, so the line against doing graded work has to be trained into the model itself. I moved it from Granite 4.2 30B to Gemma 4 on 17 December for its reasoning, and its first receipts will show both on the same practice week. Each new Studywick can move to the newest Gemma that fits and ships only if its receipts beat the last. Gemma 4 reads images itself, and Studywick uses its full 256K-token window, so a whole unit of notes fits in one request.

- Code's repository ships its own Python tokenizer, and llama.cpp's converter would run it while converting. The Studio steps skip every Python file and use the repository's standard tokenizer instead.

- Until I have the Studio, my free routes are my Mac mini and Kaggle's free GPUs, and Google Cloud is the one paid route. Studywick 0.0 is the first model I plan to train there. The Studio is a big purchase, and a working prototype is how I can show that Studywick helps students before I have one, so a small paid run is worth more to me than waiting. I price every run before it starts. On 17 December I priced Studywick 0.0 from Google's public list prices and chose IBM's Granite 4.2 8B as its base. By my estimate one run takes 2 to 3 hours on one A100 40 GB as a Vertex AI training job on an `a2-highgpu-1g` ($4.43 an hour in us-central1, the card included, on Google's price page on 17 December), so it costs about $9 to $13, with nothing started yet. The same machine as a plain Compute Engine VM is $3.67 an hour, but a training job shuts its machine down when it ends, so a forgotten machine can't keep billing. I picked Granite because it is Apache 2.0, it fits that GPU, and it is the same family as Asterow Chat's base, so what I learn carries over.

## What went wrong, and what I learned

- When I trained every layer of a 2B model at a higher rank, it forgot skills it already had, and a third pass over the data made the held-back loss rise. lazy-train now trains the last 16 layers for two passes. My later reading points to the learning rate as the more likely cause, so I plan to test all layers again with a lower one.

- A model trained on another model's answers stopped translating when it had a system prompt. Training it on its own answers, with the facts in its prompt, fixed that, which is why each base answers its own training questions.

- On 1 December I loaded a 17 GB model on my 16 GB Mac. It froze, and the watchdog restarted it. My scripts now keep one model loaded at a time and refuse any model over 11 GB on the mini.

- The held-back loss stopped improving about two-thirds of the way through training, so more steps on the same data would not have helped. That pushed me toward better data and different training methods.

- Before downloading 114 GB for Code, I checked whether my copy of llama.cpp's converter could read it. It registers Qwen4 under a different class name than Nu0p's checkpoint uses, so the Studio steps get a newer converter and check for that name first.
