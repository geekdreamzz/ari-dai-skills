---
name: trend-kits
description: The autonomous trend-to-kit loop run FROM Claude Code (owner 2026-10-19): Google Trends now -> pick a topic not yet covered -> substantiate it with your own research and vision checks -> author the deck + script -> local render -> kit -> gates -> YouTube -> ledger -> next topic. Use it when asked to run or resume the trend loop, or when a scheduled run invokes it.
---

# Trend kits, from Claude Code

Owner, 2026-10-19: *"keep running an agent continuously by looking at google trends ... find the topic you can substantiate via your
own research ... kick off a media kit ... substantiate that media kit and once it passes automatically publish to youtube ...
pick another topic we haven't substantiated and do it again ... autonomously continuously"* and *"run as much of this off the
Claude Code IDE and cli as possible ... research + using claude to analyze images and media."*

**Division of labor.** You (Claude Code) do every judgment: topic choice, research, reading images and frames, authoring, review.
`scripts/ide-driver/run.mjs` (dataspheres-ai) does every mechanical stage and refuses to continue without your written verdicts.
The platform stores pages, voices, renders on the local worker, gates (GOV rulebook), serves the kit page and posts to YouTube.
Read `IDE-MODE.md` in content-governance first; this skill only adds the loop around it.

## The continuous loop (owner 2026-10-23)
Owner: *"keep looping through topics and creating and posting media kits and maintaining the index and publishing and
substantiation and then next topic ... if there isn't you can just stop ... run as much as possible on the local pc here and
minimize cost as much as possible and substantiate directly here in the IDE"*. Rulings the same day: **post automatically** once
every gate and verdict passes; **voices: the hosts' ElevenLabs voices** (owner 2026-10-24: "i dont like the local voices - i prefer the elvenlabs or make the local voices better"; local voices return only after a blind A/B the owner prefers); **every topic is fair game** when the facts are
verified and the visuals are real, licensed or honest AI graphics / data visuals; **no qualifying topic -> wait 30 min and
re-hunt, stop after 3 empty hunts in a row** and tell the owner.

Start it with `/loop run the trend-kits loop` (dynamic pacing). One pass = one topic, end to end:
1. Check the STOP file. `run.mjs hunt 15 US` (fresh: GOV-060 refuses a read over 120 min old).
2. Pick by **why it is viral** (GOV-060): the specific moment people are searching for, from the panel headlines, top posts and
   related searches - not the background story. Test: "would this headline trend in any other week?" Active trends only; prefer
   ones that started recently (the clock is the trend). Route to the datasphere: sports -> sports-intelligence, gaming ->
   gaming-esports, everything else -> wtf-america (shown as **The Receipts**).
3. Substantiate here (section 2), author (3), Short (3b), render (4), look at every frame, carousel; fix what the gates catch.
4. `run.mjs ship <uri> <devDeckId> <renderJobId>` (Faceless profile): deck, pages, kit job, Short + carousel, kit page on prod. A
   kit job that stops moving fails on its own (stall guard); re-run ship with `KIT_JOB=<id>` to wait on one already running.
5. Verdicts carousel + kit (read them), then `run.mjs post <uri> <prodDeckId> public` - automatic, no owner stop. It refreshes the
   media kit index. `run.mjs ledger add` with the kit + YouTube links. Message the owner the links (title + caption each).
6. Next pass. Nothing passes the topic check -> ScheduleWakeup 1800 s and re-hunt; 3 empty hunts in a row -> stop the loop.
Cost: research, image and frame checks are yours in the IDE; scrape, voices (Chatterbox, `npm run local-voice:start`), render,
Short and carousel run on this PC; prod only stores pages and posts. Voices are the one paid piece: the hosts' ElevenLabs voices (dev seats restored 2026-10-24). Keep the dev API and render worker up; restart the worker
after code changes.

## Themed kits: real-world news in a story world (owner 2026-10-24)
Owner: *"use REAL project 3035 characters headshots and names as is and tell the trending news but with Project 3035 design
aesthetics with the characters just living life doing something futuristic"*, *"treat it like a media kit but promote Project
3035"*, *"Join the Project 3035 is a QR code to the Datasphere url is the CTA after you report the trending content"*, *"Build this
in a themable way"*, *"use as many project 3035 characters as possible with different analysts personas and label each comic
character ... name, house, city, commonwealth, location"*, *"make this a repeatable capability"*.

A **theme** (`dataspheres-ai/config/kit-themes/<id>.json`) is everything world-specific: show name, datasphere, format per topic
kind (`formats`: sports -> sports-desk with 4 seats, default -> explainer), the cast (canon slug, seat, anchor headshot, refs,
ElevenLabs voice, house + how it was sourced, home), the panel look (canon style string, scene ideas), the label format, the CTA.
Never invent names, houses or places: houses come from canon or from the canon houses rule (lineage), places are PLACE, CITY,
COMMONWEALTH from canon with missing slots left out. Add a world = add a theme file.

The flow is the normal media kit with four extra steps (everything else - GOV-060 pick, substantiation, gates, frames, ship,
post - is unchanged):
1. **Cast** - `node scripts/ide-driver/theme.mjs seat <theme> <base> <key>` on dev AND prod (idempotent; chips read
   "House X · home").
2. **Write** the deck/script/short/carousel as usual with the theme's seats; every line on a slide whose picture shows cast members
   names them (the face audit); real news photos stay real and credited; then `theme.mjs apply <theme> $WORK` writes the CTA,
   voices, cast, format and show name into every file.
3. **Panels** - plates: `Project 3035/.venv python scripts/make_plate.py --aspect 9:16 --seeds 2 --prompt "<scene + theme style>"`;
   panel specs (2 cast per panel, side/action/gaze/canon wardrobe) -> `theme.mjs panels <theme> <spec> <dir>` ->
   `make_panel.py <dir>/shots.json --seeds 3` (identity, gaze, side and face-size QA; read every pass).
4. **Labels** - `python -I scripts/ide-driver/label-panel.py <panel> <out> <labels.json>`: one tag per character on its side,
   "NAME / House X / location". Copy labelled panels to `uploads/ide/<edition>/` and reference them in the deck.
Fact-check pass before post (owner: "fact check everything"): grep every figure and claim in the script against the scraped
source text; a conflict (e.g. a stat that moved during the game) uses the latest source and is noted in speakerNotes.

## Setup every run
- Workspace: `export WORK=.tmp/ide-driver/trend-kits/<YYYY-MM-DD>[-<n>]` inside dataspheres-ai. Receipts live in `$WORK/receipts.json`
  (`run.mjs status`); a crashed run resumes from its last receipt, never restarts.
- Kill switch: `~/.dataspheres-trendkits/STOP` halts every stage (exit 3). Check it first; obey it.
- Destination: the agent's datasphere (`run.mjs process <uri>` prints its recipe, baseline and gates). Go Viral lives in `wtf-america` (displayed as The Receipts since 2026-10-23);
  sports topics publish in `sports-intelligence` (GOV-029). Publish as the Faceless profile only.
- Preflight: `run.mjs preflight <uri>` (GOV-042) must pass before any work.

## 1. Hunt
`run.mjs hunt 15 US` -> `$WORK/hunt.json`: Trends now minus the done-ledger (`run.mjs ledger list`), each term with its headlines and
downloaded hero images. Score every candidate on the recipe's scorecard (substance, unknown-but-true, wild, social signal, search,
stake, identity-safe, runway). **Look at the hero images** (Read each `heroFile`): they tell you what the story really is.

Routing before any research:
- Every topic is fair game (owner 2026-10-23) when its facts can be verified and it can be shown with real, licensed or honest AI /
  data visuals. Deaths, tragedies and allegations get extra care: official sources first, allegations attributed as allegations,
  no speculation about victims, no graphic images. If you cannot verify it or show it honestly, skip it.
- A score or headline with no viral moment (GOV-060) loses to one that has it.
- The first candidate scoring >= the recipe threshold (default 60/100) wins. If none does, `run.mjs verdict topic fail none cleared <best score>`
  and end the run: a quiet tick is a correct result.

## 2. Substantiate (the bar, all four)
1. **Primary source**: the document, filing, dataset, transcript or official statement itself, saved to `$WORK/sources.json` with a dated URL.
2. **Two independent outlets** reporting it, dated, with the figures they give (note every disagreement).
3. **Cross-platform signal**: what X / Reddit / TikTok / YouTube / Threads say (the angle people care about, the claims circulating that
   the primary source confirms or refutes).
4. **Pictures that are what they say**: `run.mjs scrape sources.json` pulls each source's text + lead image. Read every image you intend
   to place and write `run.mjs verdict pictures pass <who/what each shows, credit>` only when each one shows what its caption will claim,
   is licensed editorial media or official art, and names its person in the caption lead (GOV-047). Otherwise fail and replace it.
Write the numbers against a yardstick (GOV-036) and the other side's strongest case (baseline `other-side`). If any of the four is missing,
`run.mjs verdict substantiated fail <what is missing>` and go back to the hunt.

**The bigger story (GOV-056, owner 2026-10-20).** The trending term is the doorway. Before authoring, write facts.json
biggerStory {rootCause: [the chain], affects, gains, pays, next}; the substantiated verdict needs a "bigger story:" line. Chevron
trended on analyst targets; the edition was the Iran war -> Hormuz -> $110 oil -> $4.33 gas and record diesel -> Chevron's profit up almost 5x.

## 3. Author
- `$WORK/create-body.json`: the recipe's sections on the baseline arc (welcome -> dive-in -> insights first -> narrative -> climax -> meaning
  -> close). Picture captions lead with name + role. Charts carry units. No slide without a picture or a data visual beyond the
  GOV-035 share. `run.mjs deck create-body.json <uri>` -> deck id; `run.mjs gates <id>` must print four passes; `run.mjs shots <uri> <slug> <n>`.
- **Look at every screenshot** (`$WORK/shots/r*.png`). `run.mjs verdict slides pass <what you checked>` only when nothing is truncated,
  every picture renders, every table reads, and the welcome/close slides are right.
- The LAST welcome turn becomes the post-pack lede: write it as the story in one sentence, never a line about the search.
- `$WORK/script.json`: the format's cast from the datasphere's hosts, welcome first with the show name and the goal, tone per GOV-046
  (set `goal.tone`), one bold call, the sign-up close. `run.mjs attach <id> script.json` (cast, identity, tone and welcome checks, cues).
  Read the cue table it prints: a line that names a pictured person cues that picture; a line naming nobody pictured never cues a face.

## 3b. The portrait short first (GOV-048, owner 2026-10-20)
Before the long video and the kit, plan the SHORT as its own production: `$WORK/short-beats.json` with six beats (hook, turn,
climax, action, loop, signup), each on a portrait template (number, compare, photo, timeline, checklist, quote, signup) with its
data and the voiced turns (or sentences) it speaks. `run.mjs short <renderJobId>` refuses on any GOV-048 issue and otherwise
writes `$WORK/short/portrait-short.mp4` and prints the dev preview link. **Watch it frame by frame** (in the continuous loop you are the reviewer and it posts automatically, owner 2026-10-23; outside the loop send it to the owner and wait); `run.mjs verdict short pass|fail <what you saw and what the owner said>`;
`run.mjs require short` before the kit. No two-speaker footer in portrait; one active-speaker chip; captions in the middle; no
word may break.

**The flow (research 2026-10-20: hook in 2-3 s, why-you right after, a new visual every few seconds, payoff in the back half, an
action, a last line that returns to the first; ~35-55 s).** Write the short's OWN script (`$WORK/short-script.json`, 7-8 lines) and
voice it with `short-voice.ts <script> <cast.json>`; then `portrait-short.ts --manifest ... --voice ... <beats.json>`. The guardrails
the renderer enforces: hook first word by 0.5 s, <= 10 words, no greeting; stake by 8 s; no beat over 12 s; payoff starts at 40-78% of
the runtime; the loop line <= 7 s and shares a word or figure with the hook; the end card one spoken line; sentences <= 18 words.

## 4. Render and look
`run.mjs render <uri> <id>` -> job id; `run.mjs jobstat <jobId>` until SUCCEEDED (the worker refuses a timeline with a wrong face:
GOV-047 picture + subject audits in its log). Then pull frames (`ffmpeg -ss <t> -i <mp4> -frames:v 1`) at the welcome, each picture
slide, each lineup/table and the close, **read them**, and write `run.mjs verdict video pass <what you saw>`; fail -> fix the deck or
script, re-render with `requeue-voice.ts <jobId>` ($0, same voice).

## 5. Kit, publish, post
`run.mjs require video` then `run.mjs kit <id> <jobId> <kitStem> <uri>` in its phases (deck -> pages -> kit; the kit job on the dev
worker between pages and kit). The kit phase registers the render on the public base and writes the kit page (GOV-041). Read the kit
page once more (`check.mjs kit-page`). Then `run.mjs post <uri> <publicDeckId> public` (video + Short) when the recipe's publish gate is
`auto`; when it is `require_approval`, stop and hand the owner the links.

## 6. Ledger and tracker
`run.mjs ledger add "<topic key>" '{"status":"posted","kitUrl":"...","youtube":"...","aliases":[...]}'` so the next hunt skips it, and add the
edition's row to the datasphere's tracker page (scorecard, posted time, reads due at 24h/72h/7d). Append the run to the session log.

**Everything is built before the post (owner 2026-10-20: "all of this should be done before you post moving forward").**
While the owner reviews the Short, finish the rest: render + video verdict, deck/pages on prod, the kit job, the approved-Short
swap into the kit, the post pack copy (GOV-049), the kit page with every platform's copy-paste and downloads. The owner's
"post it" then triggers ONLY `run.mjs post` and the ledger, and the reply carries every link at once: kit page, YouTube
video, YouTube Short. If the owner changes the Short, re-swap it and re-run the kit phase before posting.

**DraftKings Captain mode (GOV-057, owner 2026-10-22):** the Short shows the show's OWN lineup pick, researched from the data
(salaries, injuries, line, last week): `"recipe": "dfs-showdown"` in short-beats.json and a beat on the `lineup` template
(1 CPT + 5 FLEX with DraftKings salaries, total under $50,000, both teams), spoken by name. portrait-short.ts refuses without it.

**Long video: draw them in, keep screen and voice together, drop the mic (GOV-058/059, owner 2026-10-22 on the BioWare kit:
"the flow and the on screen content vs narrative were way off and I didn't feel drawn into the video"; "it needs to feel more like
a mic drop moment before you move onto a CTA").** Arc: tight welcome whose last line is the story -> the loss/stakes on screen ->
who (one card) -> the question as its own statement slide -> follow the money -> the climax chart -> the other side -> the MIC DROP
(a statement slide marked `"micDrop": true`, at most 2 turns / 35 words, one line that answers the question) -> CTA. One idea per
slide; every figure a turn speaks is ON that slide (title, bullets, stats, chart), never only in the notes. attach-script refuses
otherwise (src/shared/long-video-guards.ts), before any voice is made.

## 3d. Every format on its own terms (GOV-052..055, owner 2026-10-20)
"long form video, reel, and carousel are the main things that have different strategies and requirements from content, story
arc, and presentation". Each is substantiated and gets its own verdict; `run.mjs post` refuses until topic, substantiated,
pictures, slides, video, short, carousel and kit (plus embeds when `$WORK/embeds.json` exists) all passed.
- **Long video**: the render worker refuses a wrong face (GOV-047) and a picture from another slide over a line that does not name
  it (GOV-052). attach-script refuses second person outside the sign-up line.
- **Short / Reel**: GOV-048/049/051 (portrait-short.ts) plus the owner's verdict.
- **Carousel**: write `$WORK/carousel.json` (src/shared/carousel-post.ts), `npx tsx scripts/ide-driver/carousel.ts <json> --kit
  <kitStem>`; it refuses on any GOV-053 issue or text that spills; read `$WORK/carousel/contact.jpg` card by card; verdict carousel.
- **Post copy**: kit-local refuses second person in titles and ledes and a Short title about another story.
- **Embedded posts (GOV-055)**: substantiate the account (who, history, reach, stake) AND the claim; show the post, an account
  card and the evidence, and say plainly "credible because" or "worth noting, be skeptical because". `verdict embeds` must say it.

## 3c. Explain it to a stranger (GOV-049, GOV-050, owner 2026-10-20)
- **Topic verdict** quotes the trend's rank, search volume, read time and who it affects. Lead with the angle that is actually
  trending and touches the most viewers. Social Security trended as "trust fund depletion", which touches every worker, not as
  the yearly raise, which only touches people already collecting.
- **Line 2 defines the subject** in plain words ("Social Security is the monthly check for retirees, disabled workers and their
  families"), then the script says plainly what changed and who it affects.
- **No second person.** Never "your check" or "what can you do"; viewers are any age and situation. Say who it is about. Only the
  sign-up line may address the viewer.
- **Three parts, plain labels**: The news, Why it matters ("Here's why it matters."), What to do ("What can people do?"). Every
  beat carries `section: what | so-what | now-what`; plates show the plain label. No unexplained term (COLA, Part B, trust fund);
  at most eight spoken figures. The renderer refuses on any miss.

## Let the viewer hear it (owner 2026-10-21, TTS bake-off)
When the story IS a sound (a voice comparison, a soundbite, a misread number), the viewer must hear the real recording, unaltered:
- **Short**: a `short-script.json` line with `clip` (wav path), `speakerName`, `words` (Whisper word timings) plays that file instead of
  a voiced line; `short-voice.ts` gain-matches it to the voiced lines (plain gain + peak limiter, no compression). Put it on the
  `listen` template (name, free/paid tag, the clip's real waveform `peaks` with a synced playhead, facts); the chip names the voice heard.
- **Long video**: the worker re-times and compresses every voiced turn, so a sample never rides inside the narration. End the slide on
  a line that introduces it ("Here's Kokoro reading the same line."), render, then `node scripts/ide-driver/listen-inserts.mjs
  inserts.json` splices each sample as its own segment at that slide's cut (SRT/VTT shifted, clip cues added). Copy the result over
  the render's .mp4/.srt/.vtt (back up the originals), rebuild the .mp3, set the job's durations, THEN run the kit job. The full
  vertical cut is built from the render timeline and carries no inserts.
- A page of every recording (players + measured table) goes live on prod; `KIT_EXTRA_HTML=<file>` adds its link under the kit lede.

## Local voices, owned personas, one-command ship (owner 2026-10-21)
"platform users get eleven labs but us local dev can use our own local compute ... create new ai personas and make it easy to run
locally and upload to prod the final media kit itself once it's composed." Full how-to: dataspheres-ai `scripts/local-voice/README.md`.
- Personas with OWNED voices live in `config/local-personas.json` (faces: FLUX 3 Klein via the gateway; voices: Qwen3-TTS
  VoiceDesign reference clips, read by Chatterbox). Voice ids are `local:<slug>`; `npm run local-voice:start` before voicing.
- A script uses them with `"voices": {"host": "local:<slug>", ...}` and `"cast": {"host": "<slug>", ...}`.
- `LOCAL_VOICE_ENGINE=kokoro` = fast drafts with each persona's Kokoro voice; the final render uses Chatterbox.
- Compose everything locally, then `run.mjs ship <uri> <devDeckId> <renderJobId>`: deck, pages, the dev kit job (refused when it
  comes back thin), the Short swap, the carousel and the kit page, all to prod. `run.mjs post` stays the owner's go.
- New personas' names go to the owner before they are seated on prod (`scripts/local-voice/seat-personas.mjs`).

## Shorts safe window (GOV-073, owner 2026-10-25)
"a lot of times the top content highlight reels get cut off... add better guardrails": on any 9:16 cut, bubbles, panes, title
cards, name tags and the last screen's QR card stay inside the Shorts safe window (M38 VERTICAL_SAFE: top 270, bottom 672, left 65,
right 140 on 1080x1920) - clear of the status bar and search icons, the title/channel/share block, and the like/comment rail.
comic-episode.ts refuses any box outside it (also in --check); lay comics out with scripts/ide-driver/comic-safe.cjs (the spec
makers require it); label-panel.py clamps tags; cta-card.py places the QR card inside. Never hand-place text at y < 14% of the
height or below 65%.

## The thumbnail (GOV-074, owner 2026-10-26)
"your thumbnails kinda suck you can maybe ai gen them with latest image model": the kit's template thumbnail is the title slide's words.
Make three: an AI background from the local model (Project 3035 `make_plate.py --aspect 16:9 --seeds 3`, no people, dark space for the
hook), the real subject + logos on top, a 2-5 word hook (`scripts/ide-driver/thumbnail.py <spec> <out>` refuses anything that will
not read at phone size). Look at all three full size and at 160 px, copy the best to `$WORK/thumbnail.jpg`, then
`run.mjs verdict thumbnail pass <which and why>`; ship swaps it in, post refuses without the verdict.

## The long-form comic (GOV-075, owner 2026-10-26)
"make the long form also render as a comic... add support for this form factor and theme": a themed comic kit's long video is the long
cut of the same story (20-30 panels, 3-6 min, every confirmed item, one pane per fact). Write the story with both cuts (the Short's ~9
panels, the long's 20-30), build both episode specs, then `WORK=$WORK bash scripts/ide-driver/comic-long.sh <episode-long.json> <slug>`:
the comic pipeline renders it, comic-strip.py lays it out as a 16:9 comic-page strip, and $WORK/long is staged. Read
$WORK/long/frames/sheet.jpg, write the video verdict; `run.mjs ship` swaps it into the kit (swap-long.py) - the render job still feeds
the kit (render the deck as usual; its slideshow is replaced). Anime motion (lip sync) stays off until it passes LS1 again.

## What never happens
- No verdict written without looking. No publish while a required verdict is missing or failed. No vendor or model names in copy.
- No dev or localhost link in anything published. No sensitive-class story auto-published. No post from any account but Faceless.
- No spend cap games: one edition per tick, the content and the gates decide; the owner decides the cadence.
