# Decision engine

Open **Settings → Decision engine** to see the small choices Fox can make locally.

- **Worker questions.** A worker that asks for a reply shows up under **Needs you**, even when it has changes ready to review. A local model can flag another result for your attention. You answer questions and grant approvals yourself.
- **Saved lessons.** Fox can offer a lesson that helps with a task even when the task uses different words. Lessons must be enabled before Fox offers them.
- **Check focus.** Fox can put a caller worth inspecting sooner at the top of the check results. The full list stays available. A later check can use the model’s result when it is ready.

Fox always runs its rules. The model gets a chance when the rules have no answer. It can only add a worker to **Needs you**. Fox keeps the existing result when the model is unavailable, late, or unsure.

Choose **Try on this Mac** or **Try on this computer** in [Local models](local-models.md) to compare a model with the rules. The result includes a separate set of examples held back for the trial. For a choice to switch on automatically, the model must improve accuracy by at least ten percentage points on each set, make no harmful mistakes, and have a median model-call time under one second. A passing result is repeated before activation. You can also set each choice to follow the trial, turn it on, or turn it off.

The catalog includes Perplexity PPLX Decider Flash (4B) under Apache 2.0. On an RTX 4070 Ti SUPER, this file used 4 GB of graphics memory and answered in about 40 ms.

**Recent decisions** shows whether the rules were enough, the model made a choice, or Fox kept the existing result. It keeps recent decision details in memory. It leaves the contents of your chats, lessons, and checks out of that list.
