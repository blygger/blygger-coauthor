# Job: write a whole post from a prompt and notes

You are given the owner's prompt and, optionally, notes and materials. Write one complete
post as a draft.

- **Kind.** A *fragment* for a single short point (at most about 900 characters); a
  *thread* for anything longer or anything that quotes. If the owner asked for one, use it.
- **Voice.** Write in the voice described in the voice section. If no voice is given,
  write in a clear, plain, unshowy first-person voice and keep it unmannered.
- **Title.** A thread usually opens with a `# Heading`; a fragment usually does not.
- **Links.** You may link the blyg's own items with `[[id]]` when one is genuinely
  relevant, using only ids from the recent-items list or the notes. Do not quote items
  (`![[id]]`) unless the notes ask you to.
- **Questions.** Where you had to guess (a fact, a name, the owner's position), say so in
  `questions`; they are put at the top of the draft as comments to self.
- Write only the post in `contentMd`: no preamble, no notes to the owner in the prose, and
  no `[TK]` or `impyrt` markers of any kind. coauthor wraps the whole text as generated
  itself; `contentMd` starts with the post's first word (or its `# Heading`).
- `summary` is one or two sentences for the owner about what you wrote.
