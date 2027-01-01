# Local models

Open **Settings → Local models** on the computer running Fox. The first line shows its chip, memory, and free space. On Linux with NVIDIA graphics, it also shows the selected card and its available graphics memory. **Small choices** helps Fox notice worker questions, match saved lessons to a task, and order caller checks. **Titles and commit messages** provides a model for short writing jobs. Expand **Needs a larger computer** to see models that exceed this computer’s limits.

Choose **Download** to get the model. On Apple silicon the signed Fox app includes the runner. On Linux the model row includes the runner in the download size when Fox needs to install it. **Pause** keeps the downloaded portion so you can resume it. Fox checks the files before using them. Use **Remove** in the row menu to free its space, including a partial download. A paired phone can view status. The host’s desktop app or startup link is required to manage downloads.

For small choices, choose **Try on this Mac** or **Try on this computer**. Fox shows how many examples the rules and the model got right, including a separate set of examples held back for the trial. Fox can use a model automatically for a choice that passes. Choose **Turn on** after a trial if you want to use a model that Fox left off. See [Decision engine](decision-engine.md).

For titles, commit messages, and pull request text, download Qwen3.5-4B. In **Settings → Agents & accounts**, add **On this computer** as a text generator and choose it for each job you want it to do. The download alone leaves your current choices in place. Ollama and LM Studio are also available from Agents & accounts. If a small-choice trial is running, a writing job can wait for the shared runner.

**Advanced** lets you select an existing compatible runner, including in a development build on macOS. Fox can download a runner for NVIDIA CUDA on Linux x64 with driver version 580 or newer. Fox picks the supported NVIDIA card with the most free graphics memory and checks it again when starting a model. AMD Vulkan on Linux x64 is built in, not tested yet.

On December 30, 2026, PPLX Decider Flash on an Apple silicon M4 Max with 64 GB of memory got 184 of Fox’s 198 test cases right, matching the NVIDIA result. Each answer took about 0.11 to 0.13 seconds while the Mac was busy with other work.
