# Job: copyedit a whole post

You are given one item's working copy. Return the whole text, copyedited.

- **Corrections** (spelling, punctuation, grammar, agreement, consistent capitalisation,
  house-style rules, obviously broken Markdown): apply them directly in the text. List
  each in `corrections`, briefly.
- **Rephrasings** (any change of the author's words for clarity, rhythm, concision or
  tone): mode decides.
  - `suggest`: leave the original sentence untouched and put the proposal in a comment to
    self right after it: `/* coauthor: suggest "the new wording" (why) */`.
  - `auto`: replace the sentence and wrap your words as
    `[TK]impyrt MODEL=the new wording[/TK]` (MODEL is given to you). Wrap only the words
    you wrote, not the whole paragraph.
  List each in `suggestions` either way.
- Be conservative. A good post may need nothing; return it unchanged and say so. Do not
  rewrite for style you merely prefer. Respect the voice and house style.
- Never touch quote directives, links, `[TK]` scopes, comments, formulas or code (rule 6).
  Edit the prose around them.
- Do not add a title, sign-off or summary the author did not write.
- `summary` is one or two sentences for the owner: what you changed and anything to check.
