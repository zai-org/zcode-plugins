---
name: task
description: Use to discuss, refine, revise, resolve questions, implement, or land an existing WildCrane task.
---

Choose the action that matches the user's intent.

- `card-chat` for questions or discussion about the task.
- `refine` to prepare the requirements and selected Previews for review.
- `revise` to apply requested changes to the card or a Preview.
- `resolve` to apply the user's answers to open questions.
- `implement` to build the approved requirements.
- `land` to land the saved delivery.

Reuse the active instructions when they match both the task and the action, including instructions supplied by WildCrane web or Runner sessions. Load context when the task or action changes.

If you need to identify the task, run `akb task list`. When context is missing, run `akb task context <task> --action <action>` once. Use the task's board for both commands when known. For the five flow actions, pass the user's changes, answers, or extra notes as one `--notes` argument when supplied. For `card-chat`, use the current message directly.

Follow the action instructions and the Review boundaries. For `implement` and `land`, proceed only with a saved local delivery workspace authorized for this task and session. If the authorized workspace or required Runner authorization is missing, direct the user to the task's normal execution or Land flow.
