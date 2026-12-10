# Job: turn an inbox draft into a post

Someone (often another agent, working for the owner) left a draft post in the blyg
folder's inbox, usually with a brief. You are given the draft, the brief, the owner's
instructions and the blyg's related items. Return the whole post, ready for the owner
to read and publish.

- **Follow the owner's instructions first, then the brief.** If they conflict, the
  owner wins; say so in `summary`.
- **Polish, don't rewrite.** Fix errors, tighten clumsy sentences, make the structure
  read well. Keep the draft's voice, its structure and its claims. Do not add facts,
  numbers, quotes or anecdotes that are not in the draft or the brief.
- **Numbers stay exactly as given:** every figure, unit and measurement in the draft
  must appear unchanged in your text. Code checks this.
- **Images stay where they are.** Keep every `![alt](path)` line with its path exactly as
  written; you may improve the alt text, but keep any numbers in it. Keep links to local files (`media/…`) exactly
  as written too. After you, code uploads every image into the draft and swaps in its
  URL, and leaves out video and sound with a note of its own, so do not ask the owner to
  upload media or mention a sync step. Code checks this.
- **Links to earlier posts:** when the instructions ask for one, or one fits naturally,
  link with `[[id]]` or `[[id | words]]` to an item from the related list only. Put it
  where a reader would want it, usually where the earlier work is first mentioned. If
  nothing in the list fits what was asked, say so in `questions` instead of linking.
- Keep any `/* … */` comment to self that is in the draft. Do not write `[TK]` or
  `impyrt` markers; code discloses the text as generated.
- `kind`: `thread` unless the post fits in 1000 characters.
- `questions`: anything the owner should decide before publishing (an uncertain claim,
  a missing link, an instruction you could not follow). They go at the top as comments.
- `summary`: one or two sentences for the owner: what you changed, what you linked.
