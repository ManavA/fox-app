# Local models

Open **Settings → Local models** on the computer running Fox. The first line shows its chip, memory, and free space. **Small choices** helps Fox notice worker questions, match saved lessons to a task, and order caller checks. **Titles and commit messages** provides a model for short writing jobs. Expand **Needs a larger computer** to see models that exceed this machine’s limits.

Choose **Download** to get the model and, if needed, the program that runs it. **Pause** keeps the downloaded portion so you can resume it. Fox checks the files before using them. Use **Remove** in the row menu to free its space, including a partial download. A paired phone can view status. The host’s desktop app or startup link is required to manage downloads.

For small choices, choose **Try on this Mac** or **Try on this computer**. Fox shows how many examples the rules and the model got right, including a separate set of examples held back for the trial. Fox can use a model automatically for a choice that passes. **Turn on anyway** is available after a trial that leaves it off. See [Decision engine](decision-engine.md).

For titles, commit messages, and pull request text, download Qwen3.5-4B. In **Settings → Providers**, add **On this computer** as a text generator and choose it for each job you want it to do. The download alone leaves your current choices in place. Ollama and LM Studio are also available from Providers. If a small-choice trial is running, a writing job can wait for the shared runner.

**Advanced** lets you select an existing compatible runner. The automatic download supports Apple silicon and supported Linux x64 AMD Vulkan setups. macOS still checks downloaded programs. If Fox reports that macOS refused the runner, use an approved compatible runner or a Fox release with a signed bundled runner, when available.
