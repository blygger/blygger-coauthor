# Blygger authoring syntax (studio working copy)

Items are written in Markdown with a few studio-specific forms. What you write is the
working copy (`contentMd`); the studio renders it when the owner publishes.

**Kinds.** A *fragment* is a short, single-layer post (at most 1,000 characters in this
studio) and cannot quote anything. A *thread* is any length and may quote. A leading
`# Heading` is the item's title.

**Markdown.** Paragraphs, headings, lists (nest by indenting four spaces), emphasis,
links, code spans and fenced code blocks, tables, `> blockquotes`. Extras:
`^sup^`, `~sub~`, `==highlight==`, task lists (`- [ ]`, `- [x]`), a backslash at line end
for a line break, image size in braces after an image, `$…$` and `$$…$$` for LaTeX.

**Links and quotes between items** (ids are 26-character lowercase strings):
- `[[id]]` links to another item inline; `[[id | text]]` sets the link text.
- `![[id]]` alone on its own line quotes (transcludes) that item: its text is baked into
  the thread at publish. Threads only.
- `![[id]]` immediately followed by a `> blockquote` (no blank line) quotes just that
  passage; the passage must be the item's own words exactly.
- An id must be one of the blyg's own published items or an item from a blyg it
  subscribes to. Drafts and unknown ids make publishing fail.

**Generation scopes.**
- `[TK]instruction[/TK]` asks the studio's own model to write text in place.
- `[TK]impyrt <model>=text[/TK]` marks text generated elsewhere (by you) as generated.
  It publishes as a disclosed generated span naming `<model>`. Example:
  `[TK]impyrt claude-sonnet-5-5=The new sentence.[/TK]`
- Scopes do not nest.

**Comments to self.** `/* … */` is a private note in the working copy. It is stripped
before publishing and never appears on any page. Yours start `/* coauthor: `.

**Not yours to use:** tangles (`![[+ …]]` passages and inline `[[+ …]]` placeholders),
which make new items at publish. Leave any you find exactly as they are.
