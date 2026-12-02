---
name: label-queue
description: Label the campaign-listening queue (collected YouTube videos, news articles and their comments) and save the results to the database. Use when asked to label the queue, run labelling, process collected items, or after `npm run daily` has queued new items.
---

# Label the queue

Collection puts YouTube videos, news articles and their comments in `label_queue`. You label
them in batches and save them. The labelling rules are inside every batch file, under
`instructions`; follow them exactly.

## Steps

1. Run `npm run queue:status`. If it prints `QUEUE EMPTY`, say so and stop.
2. Repeat until the queue is empty, or 10 batches are done:
   1. Run `npm run queue:next`. It prints `BATCH <id>`, a `Read:` path and a `Write:` path.
      If it prints `QUEUE EMPTY`, stop.
   2. Read the whole batch file. Ignore `_meta`; it is for the save step.
   3. Label every item and every comment by the batch's `instructions`, using only the
      person keys (`P1`...) and story keys (`S1`...) listed in the batch.
      Items with `needs: "comments_only"` need only `n` and `comments`.
   4. Write the answers as JSON, in the batch's `answer_format`, to the `Write:` path.
   5. Run `npm run queue:save -- <Write path>`.
      If it prints `NOT SAVED`, fix the listed problems in the answers file and run save again.
      Do not run `queue:next` for the same items.
3. Report in a few lines: batches done, items and comments saved, new stories, items dropped
   as not about anyone, and any problems the save step printed.

## Limits

- Only run the `npm run queue:*` commands and read and write files in `.label-work/`.
  Do not edit code, query the database directly, or search the web.
- Judge only what the text says. Tone is toward each person separately; a claim is never
  marked true or false; when unsure whether a text is about a person, leave the person out.
- Never write an account name or any personal detail of a commenter in an answer.
- If you cannot finish a batch, run `npm run queue:release -- <batch id>` so it is not held for 2 hours.
