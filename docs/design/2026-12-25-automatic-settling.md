---
status: approved to build (owner, 2026-12-25)
updated: 2026-12-25
release: 0.4.0 (settling and the activity check), then the acting release of 2026-11-12-ai-levels-3-4.md
---

# Automatic settling: close what needs nobody, show people the rest

Most reports end with nothing done to a player. Today a person still opens every one. This note lets the kit close or file those
reports itself, keeps a measured sample in front of people, and leaves every penalty to the paths that already exist (a person, or
level 3 within its gates).

## 1. Two different kinds of automation

| | Settling (this note) | Acting (level 3, 2026-11-12) |
| --- | --- | --- |
| What it does | closes a report with nothing done to anyone | applies a warning or a chat restriction of at most 24 hours |
| Who can be hurt | the reporter, if a real breach is missed | the reported person |
| How a mistake is found | a random sample goes to people; anyone can reopen | review, undo, appeal |
| Trust | a measured miss rate | gates per rule and level |

Keeping them apart matters: settling can be useful long before acting has earned a licence.

## 2. Rulings

1. **A settled report never touches a player.** No sanction, no note, no strike, no notice. A note is ruled out for the reason in the
   acting design: notes in the window make a repeat and quietly raise the next step.
2. **A settled report is not a decision.** It is `dismissed` with a `settled` mark (the lane). It is not in `kit_decisions`, so a person
   can still make any decision after a reopen; it never enters the casebook as a person's judgement; it never counts in a reporter's
   accuracy, tally of dismissals or suspension, because nobody judged the report.
3. **Two lanes, each with its own switch.**
   - `record`: facts the server witnessed. A reason with the `activity` check: the first `games` distinct games in `windowDays` are filed, the next goes to a person.
   - `ai`: two reads agree that nothing breaks a rule. Only for a report that holds lines by the reported person, and only when every one of them was read.
   A third rule, closing a chat report when the reported person wrote nothing, was built and taken out: chat is kept for 15 minutes and not across a restart, so "wrote nothing" can be false, and such reports
   are rare.
4. **The second AI read looks for the breach.** The existing confirming read looks for the innocent reading, which is right before a
   penalty and wrong here. A new purpose, `challenge`, asks for the strongest case that a rule was broken.
5. **A fixed share (10% by default) is sampled:** left open for a person, chosen by a keyed hash of the report id. An open report
   says nothing about settling at all, because a missing mark would point at the sample.
6. **Off, trial, on.** Trial records what would have been settled and leaves the report open. The `ai` lane cannot be turned on until a
   trial has at least 50 decided reports over at least 7 days with a miss rate of 5% or less. The `record` lane may be turned on at once.
7. **A lane pauses itself.** Once 20 checked reports exist and the lower 95% bound of the miss rate is above 5%, the lane stops until an
   owner resumes it. A **miss** is a checked report on which a person did something that reaches the player (a warning or more).
8. **Always a person:** an urgent report, a report nobody filed, a claimed or escalated case, a report on legal hold, a person marked "do
   not automate", a person with an open appeal or a penalty (a warning or more) in the last 90 days, and in the `record` lane a report
   with a written note.
9. **It waits 10 minutes**, like acting: the reporter's follow-up window closes first. A pending activity check is waited for.
10. **It fails towards people.** Any error, missing store method or unreadable row leaves the report open.
11. **Off for everyone who upgrades.** Code opts in (`settle`), then an owner turns a lane on in the hub.

## 3. The activity check must be able to disagree

The `repeat` rule rests on the check, and the check said "supports" too easily: one wait of `idleMs` anywhere in a game, or conceding.

- **Conceding is not leaving.** A player who concedes has finished their game.
- **`supportIdleMs`** (3 minutes by default, at least `idleMs`): waits and time away support a report when they add up to it. Less than
  that is `unclear` (`idle` or `away`): the record saw some waiting, not enough to say.
- Leaving, timing out and forfeiting are unchanged.

The `repeat` rule settles on any settled verdict, because filing is never a finding against the player: what counts is how many distinct
games they are reported for.

## 4. Shape

```ts
createChatwarden({
  settle: {
    record: { games: 2, windowDays: 30, },  // or omit the lane
    ai: true,                                            // needs `ai`
    sampleShare: 0.1,                                    // 0.05 to 0.5
  },
});
cw.settle.status();            // each lane: mode, paused, since, numbers, whether it can be turned on
cw.settle.set(lane, mode, by); // off, trial, on (the staff layer allows owners)
cw.settle.pause(lane, by);     // a senior
cw.settle.resume(lane, by);    // an owner
cw.settle.reopen(reportId, by);// any moderator
cw.settle.sweep();             // the 60 second timer runs it
```

Storage (migration 32): `kit_reports.settled` (the lane, null for every other report), `kit_settle_lanes` (one row a lane) and
`kit_settles` (one row a report: lane, rule, state, times). States: `waiting`, `settled`, `trial`, `sampled`, `left`, `reopened`.

Events: `report.settled`, `report.reopened` and `report.needs_person`. `report.closed` is not sent: it announces a person's verdict.
While a lane is on, the Discord feed waits with its post for a new report until `report.needs_person` says someone has to look, so a
settled report pings nobody. An urgent report is posted at once, as always. That an announcement is owed is stored with the report, so a
restart, a crash or a change of the lanes can repeat one but never lose one.

## 5. The hub

Nothing new on the queue: there are simply fewer cases. The switch and the numbers live in Settings, Automation. Settled reports are in
the reports list behind a filter, each with Reopen.

## 6. Closing more (2026-12-26)

The aim: close as much as possible without a person and leave them the edge cases. What changed, and what it rests on:

1. **`record.reasons`** files more reasons on the same count. Meant for reports no record can answer and that seldom lead to anything (throwing). A record of play clears nobody of those, so `contradicts`
   is not looked at there.
2. **`record.silent`** files a chat report that holds no line by the reported person. This takes back part of ruling 3: silence is still not proof, but there is nothing in such a report for a person to
   judge either, and the count hands someone who keeps being reported to a person. Never for a threat, sexual conduct, personal details, someone in trouble or "something else".
3. **A person is told.** A filed report leaves no note, so a repeat looked like a first offence. `suggest` takes a `reportId`; once the filings are used up it says in how many earlier games the person was
   reported and how many of them the game record backs, and suggests the repeat step if it backs any. Before that it says nothing: a sampled report must not stand out (ruling 5).
4. **The first AI read may be "medium" sure.** The second read, which looks for the breach, is what protects the reporter. Both must still find nothing. A threat is never closed by the AI.
5. **A long summary is cut, not refused.** A model that wrote a few words over 160 characters had its whole answer thrown away. The checks for links, names and markup still read all of it.
6. **`ai: { trial: false }`** lets an owner turn the AI lane on without the 50 report trial, for a server that replayed its own past decisions through the kit. The sample and the automatic stop stay.

Unchanged: nothing is ever done to a player, a written note under a counted reason goes to a person, and so do all the protections of ruling 8.
