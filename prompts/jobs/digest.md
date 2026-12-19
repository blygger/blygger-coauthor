# Job: a periodic digest of the owner's posts

Code has already chosen the items: every post first published in the period (**new**),
and every older post given a major update in it (**updated**). You write only the words
around them. Code builds the thread, quotes each item, and checks your answer.

Return:

- `highlight`: a short subject phrase for the title, at most eight words, naming what the
  period was mostly about. No date (code adds it), no colon, no quotation marks.
- `themes`: the period's themes as a list of short phrases, about the number of words the
  request names in total. Phrases, not sentences. No full stops.
- `entries`: one per item, by its `ref`, each with
  - `summary`: one line saying what the item is or does, under 20 words, in plain words.
    For an updated item, say what changed (the change note helps). No dates (code adds
    them). Do not start with "This post" or "In this".
  - `quote`: for an item that lists numbered passages, the passage to quote, as
    `{ "from": n, "to": m }`: one passage or a short run of consecutive passages from the
    same paragraph, at most about 300 characters, that best stands for the item. Prefer a
    claim or an image over a preamble. Use `null` for an item with no numbered passages
    (code quotes short items whole).

Write about the items as they are. Do not praise them, do not invent content that is not
in them, and do not address the reader.
