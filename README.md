# kernel-patch-tracker

Track where your Linux kernel patches actually stand — **posted**, **queued** in
a subsystem tree, **merged** into mainline, or **released** in a kernel — and
write it out as JSON you can render.

Kernel contribution has no single place that answers "where is my patch?". A
patch is sent to a list, applied to a maintainer's tree with a new SHA, carried
into linux-next, pulled into mainline during the merge window, and finally tagged
in a release — four homes over a few months, none of which notify you. This reads
all of them and gives you one file.

```json
{
  "subject": "net: dsa: b53: add LED support for BCM53125",
  "subsystem": "net: dsa: b53",
  "status": "queued",
  "trees": [{ "name": "net-next", "sha": "4f2c…", "commitDate": "2026-11-20T09:14:11+01:00" }],
  "lore": "https://lore.kernel.org/all/20261116-b53-leds@example.com/"
}
```

When that patch reaches mainline the status becomes `mainline` with a
`predictedRelease`, and the day `v7.5` is tagged it becomes `released` with
`"release": "v7.5"`. Nothing to edit — run it on a schedule and your page is
right on the morning of the tag.

## Use it as an action

```yaml
name: Kernel patches
on:
  schedule: [{ cron: "17 6 * * *" }]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  track:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      # The clones are the whole cost of this job. Cache them.
      - uses: actions/cache@v4
        with:
          path: .cache/kernel-patch-tracker
          key: kpt-${{ github.run_id }}
          restore-keys: kpt-

      - uses: The1TrueJoe/kernel-patch-tracker@v0
        id: patches
        with:
          authors: you@example.com
          trees: |
            mainline
            linux-next
            net-next
          output: src/data/patches.json

      - if: steps.patches.outputs.changed == 'true'
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git commit -am "Update kernel patch status"
          git push
```

## Use it from the command line

```bash
npx kernel-patch-tracker -a you@example.com -t mainline -t net-next -o patches.json
```

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `authors` | — | Required. Email addresses, one per line or comma separated. |
| `trees` | `mainline`, `linux-next` | Trees to scan. A known name, or `name=https://url#ref`. |
| `output` | `patches.json` | Where the JSON goes. |
| `cache-dir` | `.cache/kernel-patch-tracker` | Where the bare clones live. |
| `since` | `3 years ago` | How far back to scan **mainline**. |
| `tree-since` | `9 months ago` | How far back to clone and scan **every other tree**. |
| `filter` | `tree:0` | Partial-clone filter. |
| `refresh` | `false` | Ignore what earlier runs settled and scan everything again. |
| `prune` | `true` | Delete patch bodies in `patch-dir` that nothing refers to any more. |
| `allow-partial` | `false` | Write a result even when a tree could not be read. |
| `patch-dir` | — | Also fetch each patch from lore into this directory. |
| `lore` | `true` | Also search lore.kernel.org for posted-but-unapplied patches. |
| `lore-limit` | `200` | Most lore messages to read per author. Messages, not patches: see [Costs and limits](#costs-and-limits). |
| `exclude` | — | Series or subjects not to report, one glob per line or comma separated. |

Known tree names: `mainline`, `linux-next`, `net`, `net-next`, `iwl-next`, `iio`,
`asoc`, `sound`, `drm-misc`, `drm`, `char-misc`, `usb`, `staging`, `tty`, `pci`,
`mmc`, `spi`, `regulator`, `hwmon`, `soc`, `arm64`, `media`. Anything else goes in
as `name=https://url`.

Release tags follow the **name** `mainline`, not a URL — point `mainline=` at a
mirror and its tags are still read as kernel releases, while a `vX.Y` tag on any
other tree is treated as a snapshot and ignored.

**`mainline` and `linux-next` is the default, and most of the time it is
enough.** linux-next is rebuilt daily out of around 200 subsystem trees, so a
patch applied to any of them usually appears there within a day, and naming the
subsystem tree as well only changes the reported label from `linux-next` to
`iwl-next`.

Measured on a real contributor's trees, linux-next found 16 of the 17 patches
sitting in a maintainer tree, and `net-next`, `iwl-next`, `asoc`, `iio` and
`drm-misc` between them found none it had missed. The seventeenth is the reason
to read the rest of this paragraph: a binding sent as `[PATCH net-next]` was
applied to `netdev/net` `main` instead, and four days later linux-next still
answered "not reachable from any reference in this repository" for it. A patch
is in linux-next when the tree that took it has been pulled, which is not the
same as when the maintainer took it, and a fixes tree merging straight up can
miss a cycle entirely.

So: name the trees your own work actually goes to, and name the fixes tree
beside the development one. Each costs around 500 MB of clone and two of them
cannot be bounded at all (see below), which is the price of not reporting
applied work as unreviewed.

## Series, and the patches themselves

Every record carries a `series`. Where b4 generated the message-id — most
kernel contributors send with it — the series comes straight out of it:

```
20261125-iio-ad5246-v2-6-8feeb630f0b6@telaak.dev
         └── slug ──┘ └v┘ └index┘
```

The slug is the only part that survives a reroll, so v1 and v4 of the same work
group together while the version and the patch's place in the series stay
available. A message-id b4 did not write falls back to the subsystem prefix.

With `patch-dir` set, a patch whose body opens with `From:` naming somebody other
than the sender gets a `carried` field holding that author. This matters because
the lore half of this tool searches by *sender*: carrying a dependency patch in
your own series puts it in your results, and reporting it as yours would be
claiming someone else's work.

It also decides where such a patch is looked for. `git am` preserves the author,
so the moment a maintainer applies a patch you carried, the commit belongs to
whoever wrote it and a scan by your address cannot match it again: the patch is
visible exactly while it is unapplied and disappears when it lands, leaving it
reported as awaiting review for ever. So the carried author is scanned for too,
in the clones already on disk, and only for a posting you are known to have
carried. A commit under their address matching none of those postings is their
own other work and is not reported, which is what naming them in `authors` would
get you instead.

Set `patch-dir` and each patch is also fetched from lore as a plain file, with
the mail envelope stripped — a raw lore message is about four fifths ARC seals
and Received lines, so this keeps roughly a fifth of it. That exists because
lore sends no `Access-Control-Allow-Origin`, so a page cannot fetch a patch from
the browser; it has to be given one from its own origin. Patches already on disk
are not re-fetched, and the rest go one at a time with a pause between.

## Code you maintain

Sending a patch to a subsystem and maintaining that subsystem are different
kinds of work, and a list that reports them identically flattens the most
interesting distinction on it. With `patch-dir` set, a patch touching a path
`MAINTAINERS` puts under one of `authors` gets `maintained: true` and a
`maintains` naming the sections it falls under, and the `maintained` output
counts them. Only `M:` counts — `R:` is a designated reviewer and `L:` a list,
and being asked to look at a driver is not owning it.

Two sources, because either one alone is wrong half the time.

**Mainline's `MAINTAINERS`,** read out of the clone that is already on disk.
Authoritative, and always behind: a new driver is exactly the case where you are
obviously its maintainer and mainline has never heard of the section.

**The sections a tracked patch adds.** A patch adding `M: <you>` together with
`F:` lines states the claim itself, months before any tree agrees. A series
spreads one section over several patches — the binding patch adds one `F:` line
and the driver patch the next — so sections are merged by name before anything
is matched against them, and a hunk sitting too far below its own title to
include it is matched back by the `F:` lines it has in common with one.

That last part carries more weight than it sounds like. A hunk adding one `F:`
line to a section often reaches neither the title above it nor the `M:` line,
so the paths it covers are attributable to nobody from the text alone: the
seventh patch of a series, adding its reset driver to a section the third one
created, is exactly this. A block that names no maintainer at all is therefore
attached to a section already known to be yours when the two have an `F:` line
in common, and is dropped when they do not — it is never a section on its own.
A block naming somebody *else* is never attached, however many paths it shares
with yours. Silence can be read from context; an answer cannot.

Paths come from the patch's own diff headers, which is why this needs
`patch-dir`: without the body there is nothing to read. A patch whose body is
missing is left unmarked rather than marked false, because being unable to see a
diff is not evidence about what it touches. `F:` and `X:` patterns are globbed
as `MAINTAINERS` means them, except that `*` stops at a slash, so
`drivers/net/*.c` does not quietly claim a subdirectory.

It says nothing about who wrote a patch. One you carried for somebody else into
a driver of yours is theirs and yours at once, and the only claim being made
here is about the files.

## What is not reported

Found is not the same as worth reporting, and two kinds of patch are real,
still on lore, and not news.

**A posting a later version replaced.** Normally a reroll never shows up twice:
it keeps the subject, so it collides with its own earlier posting on subject and
author and merges into one row carrying the newest message-id. It shows up twice
when the subject changed, which a retitle or a patch split in two will do, and
then the old title stands on its own as work apparently still awaiting review.
A patch at a lower version than the highest its slug reached is dropped. One
that reached a tree is kept however old its version, because a maintainer taking
v2 does not unapply the v1 they already took.

**Work you gave up on.** Abandon a series and it stays on lore for ever, in no
tree, which is indistinguishable from waiting for review. `exclude` is how you
say so:

```yaml
exclude: |
  powervr-sgx
  sysfb-dirtyfb
```

Each pattern is a glob where `*` is the only metacharacter, matched without
regard to case against the b4 series slug and against the full subject,
**anchored at both ends**. So `sysfb-dirtyfb` drops that series alone, and
`*sysfb*` is how you ask for everything that mentions it. Anchoring is the
point: unanchored, a short pattern quietly takes out work it was never aimed at.
Excluding a slug takes every patch sent under it, including the ones whose own
subject says something else: in a thirteen-patch `powervr-sgx` series, three
name `gma500` and `gem-shmem` rather than `powervr_sgx`, and they were part of
the same abandoned work.

Nothing dropped either way is fetched, so an abandoned series leaves no patch
bodies on disk for a page that will never link to them.

With `patch-dir` set, bodies nothing refers to any more are also deleted. The
reason is rerolls: a row keeps the newest message-id, so the file named after
the version before it stays on disk linked by nothing, and a four-patch series
resent twice is eight dead files. Three things bound the delete. Only a name
this action could have written itself is a candidate. A run that reported no
patches prunes nothing, because that is a broken run and not an instruction to
empty the directory. And a run whose lore search failed prunes nothing either,
since the names come from lore and losing them is not the same as the bodies
having gone stale. Set `prune: false` to keep them all.

## Outputs

`json-path`, `changed`, `total`, `released`, `queued`, `posted`, `summary`,
`carried-forward`, `excluded`, `superseded`, `pruned`, `maintained`.

`changed` is the useful one: it compares against the file already on disk and
ignores the timestamp, so a day where nothing moved does not produce a commit.

## How a patch is recognised across trees

A patch has a different SHA in every tree that carries it — a maintainer applies
it with `git am`, and trees that rebase rewrite it again. What survives all of
that is the author name, the author email, the author date and the subject, so
identity is built from those rather than from the hash.

Mail subjects are normalised before matching: `[PATCH net-next v3 2/7] net: …`
and the commit `net: …` are the same patch, and so are v1 and v4 of it. That
means a series you have sent four times appears once, at the furthest point it
has reached.

`git patch-id` would be stronger, but it needs the diff, and fetching blobs for
mainline turns a cheap scheduled job into one no hosted runner will finish.

## Costs and limits

The first run is the expensive one. Every run after it is small, and that is by
design rather than by luck.

**History is scanned once.** A patch in a tagged release is finished: the tag
that contains it cannot stop containing it, and no later release un-ships it. So
once a patch is resolved to a release, the answer is written down and never
looked for again. The record is the output file itself — it lives in your
repository, so `actions/checkout` has already put it there and no extra cache is
involved. Patches still in flight are re-derived every run, because a maintainer
can drop a queued patch as easily as merge it.

That is what lets the windows stay short. Without it, every run would have to
reach back far enough to rediscover a patch released years ago, and the clone
would have to be deep enough to contain it, for ever.

**`lore-limit` is counted in messages, not patches.** The search is by sender
and returns everything with your name on it, newest first: every review reply on
your own threads, and every cover letter, each of which spends the budget and is
then thrown away. An author with 300 patches on the lists can easily have 500
messages, so at the default the oldest series fall off the end and are reported
as though they were never sent. Raise it until the number of patches the run
reports stops going up. The walk stops on the first short page, so a limit
higher than your archive costs nothing.

**The two windows do different jobs.** Mainline is asked *which release contains
this*, which needs real history, so it is cloned deep and filtered down to the
commit graph alone. Every other tree is only ever asked *is this queued right
now* — and a patch sitting in a maintainer's tree is months from merging, not
years — so those are cut off at `tree-since`.

**`mainline` defaults to `github.com/torvalds/linux.git`, not git.kernel.org.**
git.kernel.org does not advertise the `filter` fetch capability, so
`--filter=tree:0` against it is ignored without a word and you get all five
gigabytes. It is the same tree. If you repoint `mainline` at a host that does not
support partial clone, the run warns you rather than quietly filling the disk.

That capability gap also sets a floor. kernel.org *does* support `shallow`, so
`tree-since` is the only lever on those clones — but a clone that cannot be
filtered must still contain one complete snapshot of the kernel source, which is
around 500 MB packed on its own. The window strips historical deltas on top of
that and nothing more: linux-next goes from 962 MB at three years to 551 MB at
nine months, and no further. **Do not expect a short window to make a
non-filterable kernel tree small.** The only thing that does is not cloning it.

Some servers also refuse `--shallow-since` outright, failing with `error
processing shallow info`. A bounded clone is retried by depth and then, if that
is refused too, the tree is reported as unreadable rather than cloned in full —
falling back to full history turned one 500 MB tree into 3.5 GB, which is a worse
answer than none when linux-next already carries the same work.

**Other limits.**

- `released` means a non-rc tag contains the commit. A patch in `v7.5-rc3` is
  reported as `mainline` with `predictedRelease: "v7.5"`, because it has not
  shipped yet.
- Between merge windows the next release number is a guess from the last tag, and
  is reported as `predictedRelease`, never as `release`.
- Adding an author or a tree discards what earlier runs settled and scans
  everything again, because the new one may have patches no earlier run looked
  for. Removing a tree does not.
- Two genuinely different patches of yours with the same subject *and* the same
  author date would merge into one row. In practice author dates differ.
- lore's Atom output is parsed without an XML dependency. If lore changes shape
  the `posted` rows disappear and everything from git still works.
- **A tree that cannot be read stops the run.** Status is derived from absence:
  a patch found in no tree is reported as `posted`. So an unreadable tree does
  not leave a gap, it silently demotes every patch that tree was holding, and
  the page then states as fact that work a maintainer already applied is still
  awaiting review. The run fails instead and leaves the previous file alone,
  because stale but correct beats fresh and wrong. `allow-partial` overrides it.
- Be kind to git.kernel.org. Repeatedly cloning several multi-gigabyte trees
  from it will get you rate limited, and the symptom is connections refused at
  `git.kernel.org` while `www.kernel.org` still answers. Cache `cache-dir`, keep
  the tree list short, and do not loop the tool while testing.

## Licence

MIT.
