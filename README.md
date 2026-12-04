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
| `since` | `3 years ago` | How far back to scan. Anything `git --since` takes. |
| `filter` | `tree:0` | Partial-clone filter. |
| `lore` | `true` | Also search lore.kernel.org for posted-but-unapplied patches. |
| `lore-limit` | `200` | Most lore messages to read per author. |

Known tree names: `mainline`, `linux-next`, `net`, `net-next`, `iwl-next`, `iio`,
`asoc`, `sound`, `drm-misc`, `drm`, `char-misc`, `usb`, `staging`, `tty`, `pci`,
`mmc`, `spi`, `regulator`, `hwmon`, `soc`, `arm64`, `media`. Anything else goes in
as `name=https://url`.

Release tags follow the **name** `mainline`, not a URL — point `mainline=` at a
mirror and its tags are still read as kernel releases, while a `vX.Y` tag on any
other tree is treated as a snapshot and ignored.

You do not have to name your subsystem tree. `linux-next` merges around 200 of
them every day, so a patch applied anywhere shows up there within a day as
`queued`. Naming the tree directly just makes the status say *which* tree.

## Outputs

`json-path`, `changed`, `total`, `released`, `queued`, `posted`, `summary`.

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

- The first run clones every tree, and that is the whole cost of the job. Cache
  `cache-dir`, or you pay for all of it every run.
- **`mainline` defaults to `github.com/torvalds/linux.git`, not git.kernel.org,
  and that is deliberate.** git.kernel.org does not advertise the `filter` fetch
  capability, so `--filter=tree:0` against it is ignored without a word and you
  get all five gigabytes — on a hosted runner that is most of the disk and more
  than the whole Actions cache allowance. It is the same tree. If you repoint
  `mainline` at a host that does not support partial clone, the run warns you
  rather than quietly filling the disk.
- Mainline is cloned deep on purpose: `git tag --contains` needs real history to
  say which release holds a commit, so it cannot be shallow. Every other tree is
  cut off at `since` instead, which git.kernel.org does support, so those stay
  small wherever they are hosted.
- `released` means a non-rc tag contains the commit. A patch in `v7.5-rc3` is
  reported as `mainline` with `predictedRelease: "v7.5"`, because it has not
  shipped yet.
- Between merge windows the next release number is a guess from the last tag, and
  is reported as `predictedRelease`, never as `release`.
- Two genuinely different patches of yours with the same subject *and* the same
  author date would merge into one row. In practice author dates differ.
- lore's Atom output is parsed without an XML dependency. If lore changes shape
  the `posted` rows disappear and everything from git still works.
- A tree that cannot be reached produces a warning and is reported as
  `"ok": false`; the other trees still report. A kernel.org mirror being briefly
  down does not blank your page.

## Licence

MIT.
