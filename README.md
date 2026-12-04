# CounselEd — Answers and Options

CounselEd is a free AI counselor for beginners and the confused — people and small
teams who have a real question and want answers and options, not a sales pitch.

Ask it anything. It listens first, then works through five movements with you:
listen, search and suggest, scheme, plan, and start. When a plan takes shape, it
tells you plainly what that plan will cost you in money and in time.

## What "free" means here

The public service runs entirely on free capacity. There is no paywall, no account,
and no advertising. When the day's free capacity is used up, the counselor says so
and the door reopens tomorrow — a closed door, never a bill.

Basic counsel is open to everyone. Searched answers — the ones that go out to the
live web for sources — are the scarce resource, so they ask something first: fill
in the short general form (six of its seven questions) and the counselor sharpens
your question, with your own answers woven in, into one well-rounded question.
That edited question is what gets searched.

## Privacy, by design

Conversations live in the visitor's own browser and nowhere else. The server keeps
only anonymous counts: how many conversations, how many plans, what topics, what
confused people, whether it helped. The written lines on the forms are counted
into themes and discarded, or — a state, what someone already tried — used once
to shape a searched question and never stored at all. There is nothing here to
breach, because there is almost nothing here.

## Learn to run your own

CounselEd teaches its regulars to graduate: get your own free-tier account, plug
in your own key — it stays in your browser — and run the counselor on your own
capacity, at your own pace. The walkthrough is built in, one step at a time.

## Running your own copy

This repository is the whole service: the client (the page, in
`client/`), one Cloudflare Pages Function implementing the server
actions (`functions/actions.js`), and a small D1 schema for the
counters (`d1/schema.sql`). Deploy it on Cloudflare Pages, point it
at a model and a search provider you hold accounts with, and it is
yours. See SETUP for the short version.

## License

Apache License 2.0. The code is free. The name CounselEd and the trust built
under it stay with the project — if you run your own copy, give it your own name.

## Licensing for organizations

CounselEd is free to use. If you'd like it brought inside your own systems — a
private model installation, configured to your work, or a complete stack built
out into something deeper and larger — we license that work, and we're here for
you. It runs on your own setup and stays yours to own. Ours stays free; yours is
your own.
