# Piano: unfinished work

Saved on 30 December 2026. **Please don't merge this branch.** Its `piano/` folder is version 1.3, which is already on
`claude/upbeat-planck-vdpugc`. The unfinished work is in the commits listed here. Each of them holds a whole `piano/` folder, so
`git checkout <commit>` gives you that state.

## Replay, saved recordings and finger numbers

| Commit | What it holds | State |
|---|---|---|
| `d182481db` | What the five parts below stand on: version 1.3 with replay, recordings and fingering working behind the page | All 2,817 tests passed on 28 December. Not to be released as it is: it records, while four places on the page still say "Nothing is recorded". |
| `4c5de778f` | The replay screen | Written. Tests of its own and a look at every window size are still to come. 115 of 120 tests pass in the files it touches (view, view-glyphs, view-sign). Of the five that fail, four are about opening and closing a replay and one is about the window 360 by 560. |
| `57e96dbd0` | The list of recordings | The song list is done and the recordings list is written. Tests of its own are still to come. 63 of 63 tests pass in the files it touches (view, view-songs). |
| `64cb56c13` | Finger numbers on the keys and on the flags | Drawn. Tests of its own are half written. 89 of 89 tests pass in the files it touches (view-data, view-keys). |
| `7f8048373` | Menu, start page, sound check and summary | The menu is done and the start page begun. The switch in the sound check and the summary are still to come. 246 of 247 tests pass in the files it touches (page, view-pages). The one that fails goes through a first visit on a phone. |
| `39b0a1e8f` | Finger numbers in the sheet music | The figures are there and placing them on the staff is begun. The layout and the view are still to come. 52 of 52 tests pass in the files it touches (engraving, music-glyphs). |
| `b298044ea` | A sketch of all these screens, which the plan was measured on | Take its geometry, not its code. |

What is left: finish the five parts by [the plan](plans/screens.md), join them on their base, have somebody who built none of it go
through the whole page, repair, release. What each feature has to do is in [replay](plans/replay.md),
[recordings](plans/recordings.md) and [fingers](plans/fingers.md). (The plan also names `ui-build.md` and `ui.md`, two older notes that
are not here.)

## Keeping up with a player or a video that does not wait

| Commit | What it holds | State |
|---|---|---|
| `1f384c500` | The finder, joined with version 1.3 | Replaced by the next one. |
| `fa7134a44` | One strike moves the page on once | 2,480 of 2,481 tests passed on 28 December. The one left depends on how busy the computer is and passes alone. |
| `550ee8411` | A tried repair: after a chord was tried twice in vain, the page no longer followed somebody who played on | It cures the case it was found with. 304 of 306 tests pass in the file it touches (app). The two that fail hold the old rule. |

What is left: settle that repair, finish the check against version 1.3 with learners and with videos, release.

## Playing a passage again without touching the page

| Commit | What it holds | State |
|---|---|---|
| `5006c5872` | A trial in which the page follows the player back | An experiment, not code to release. 412 of 468 tests pass in the files it touches (app, session). |

In 98 simulated practices (139 minutes) an earlier form of the trial cut the steps on which the page ran past the end of the passage from
470 to 78 per hour. What is left: try it on the other sets of practices and on whole performances, settle the rule, then build it
properly.

## Not on this branch

The piano sounds, the simulated rooms, the practice recordings and the tools that measured all this are only on the machine where the
work was done. The only MIDI file in here is "The Entertainer", which is in the public
domain.

## Running the tests

`node --test piano/tests/*.test.mjs`, with Node 22 and Playwright's Chromium. The whole suite takes about twenty minutes.
