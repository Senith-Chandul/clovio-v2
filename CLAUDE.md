# Clovio v2

An AI-based collaboration and management tool for teams. This is a rebuild of Clovio, a university group-project tracker ("students and supervisors", "fair workload"), as a general tool whose focus is **getting the work done efficiently**.

The old app is at `../clovio-platform` (GitHub `SDGP-Clovio/clovio-platform`, branch `fix/audit-fixes`, latest commit `d9ed1a4`, not pushed, no PR). Treat it as the reference implementation: port what works and leave the student and university parts behind.

## The client brief (received Fri 20 Nov 2026)

A client saw the demo and will pilot Clovio to **manage an event they are organising**. Everything below has to work by **Monday 23 Nov 2026**:

1. **Every feature actually works.** No simulated integrations and no canned "AI" text (the old app had both, see "Fake in the old app").
2. **Sign in with Google and/or Microsoft.**
3. **Connect calendars.** Meetings go into people's calendars, and people's free time informs scheduling.
4. **Efficiency over fairness.** The AI assigns work so the project finishes soonest, not so everyone gets an equal share.
5. **A general collaboration tool.** Members, managers and owners, not students and professors.

Questions still to put to the client. They decide what gets built first:
- Do they use Google Workspace, Microsoft 365, or personal Gmail/Outlook? Build that provider first.
- The pilot users' emails (Google test mode only lets listed users sign in).
- Who the managers are.
- The event date, and the brief to feed the AI wizard.

## Stack

- **Backend:** FastAPI, SQLAlchemy 2, Alembic, Postgres on Supabase, psycopg 3, PyJWT. Dev passwords use the standard library's scrypt.
- **Frontend:** React 19, Vite 7, Tailwind CSS v4 (`@tailwindcss/vite`, no `tailwind.config.js`), TypeScript, axios, react-router 7, and TanStack Query for server state (caching, polling, optimistic edits).
- **API types are generated, never hand-written:** `npm run gen:api` (with the backend running) writes `frontend/src/api/schema.d.ts` from FastAPI's OpenAPI schema; `src/api/types.ts` names the ones in use.
- **AI:** Groq (`openai/gpt-oss-120b`), with DeepSeek as an optional first-choice provider. Groq Whisper for voice commands (its model name from env too).
- **Sign-in and calendars:** plain httpx for OAuth, Google Calendar and Microsoft Graph (no vendor SDKs, no Authlib), PyJWT to check ID tokens, and `cryptography` (Fernet) to encrypt stored refresh tokens. Briefs: pypdf for PDF, and the standard library for DOCX.
- **Hosting plan (free, no card):** backend and frontend as two Vercel Hobby projects (the backend as Python functions in Singapore), database on Supabase. OAuth redirect URIs must be HTTPS (localhost is the only exception), so deploy early.
- **Dev machine:** Windows, Git Bash and PowerShell. The Python venv lives in `backend/venv`. Application control blocks new compiled builds there: see gotchas 11 and 12.

## Data model

`backend/app/models.py` is the source of truth and `backend/alembic/versions/` holds the migrations. The decisions behind it:

- **Everything hangs off a project.** Access is always checked through `project_members`, so organisations or workspaces can come later as one table and one `projects` column.
- **Roles are per project:** owner, manager, member. Any member can create and update tasks; managers and owners can also delete tasks, rebalance, and manage people.
- **An invite is a user row** with no password (`last_login_at` stays null until they sign in), so work can be assigned before they sign in. There is no invites table.
- **Hours, not points:** `tasks.estimate_hours`, because free time (calendars, `users.weekly_hours`) is measured in hours.
- **One task-status list end to end:** `todo / in_progress / blocked / done` (`TaskStatus`). The old app had `todo/doing/done` in the backend, `in-progress` in the frontend and `in_progress` in the AI schemas, with mapping code everywhere.
- **`task_events` is the history, the comments (`kind=note`) and the voice log in one table**, each row with a `source` (app, ai, voice). Cycle time, undo and "who changed this" read from it.
- **`assignee_locked`:** a person chose the assignee, so rebalancing leaves that task alone.
- **Derived, not stored:** progress, milestone status and effort, metrics.
- **Portable types:** UUID keys (the browser can create a new task's id, so there's no temp-id swapping), lists as JSON, enums stored as plain text. Tests run on SQLite; production is Postgres.

## Auth and calendars

- **Sign-in flow** (`services/oauth.py`, routes in `api/auth.py`): `/api/auth/{provider}/start` redirects to Google or Microsoft (Microsoft uses the `common` endpoint, so work and personal accounts both work) with PKCE and a nonce. A signed cookie, valid for 10 minutes, carries the state between start and callback. The callback exchanges the code with plain httpx, checks the ID token with PyJWT (signature against the provider's JWKS, audience, issuer, nonce), finds the user by provider subject, else by **verified** email (which claims an invited user's row), else creates one, and sends the browser to `/auth/callback#token=…` in the web app. Failures go to `/login#error=…`.
- **Verified email only:** Google sends `email_verified`. Microsoft's `email` claim can be unverified, so it's trusted only with `xms_edov` or from the personal-accounts tenant. Otherwise anyone with their own tenant could claim an invited person's account. **The Entra app needs the optional ID-token claims `email` and `xms_edov`**, or work accounts can't sign in.
- **Connecting a calendar while signed in** (Settings): `POST /api/calendars/{provider}/connect` returns a start URL with a 5-minute link ticket, because a browser navigation can't carry the bearer token. The ticket has no `sub`, so it can't be used as a login. One account per provider per person.
- **Password login:** dev and demo accounts only. Sign-up is behind `ALLOW_SIGNUP=true` (off in production). It claims an invited person's row (no password, never signed in, no connected account), so invitees can register with a password. Nothing checks the email is theirs, so with sign-up on, anyone who knows an invited email can take that seat: keep it off wherever real people are invited. No "forgot password".
- **Scopes:** asked for at sign-in, with offline access for a refresh token. Google: `openid email profile` plus `calendar.events` and `calendar.freebusy` (busy blocks only, never event details), with `prompt=consent`, since Google only sends a refresh token on the consent screen. Microsoft: `openid email profile offline_access Calendars.ReadWrite`.
- **Tokens:** refresh tokens are Fernet-encrypted (`TOKEN_KEY`, or derived from `SECRET_KEY`). Access tokens are cached in memory. A refresh that returns `invalid_grant` sets `needs_reconnect`, which Settings shows as Reconnect; a network error doesn't.
- **Creating a meeting** (`api/calendars.py`): one event in the organiser's calendar with the attendees' emails. Google (`sendUpdates=all`) and Outlook then send the invites, so only the organiser needs a connected calendar. Attendees get a Clovio notification too. Only the organiser can cancel, because cancelling goes through their calendar.
- **Free/busy** (`services/calendars.py`): each person's own token reads their own calendar: Google `freeBusy`, and Outlook `calendarView` with only start, end and showAs (`getSchedule` doesn't support personal accounts). It reads 6 weeks ahead, cached for 10 minutes per person, and a failure counts as "unknown", never as an error. It feeds:
  - the scheduler: busy time inside the person's working hours (Settings; 9:00–17:00 until they change it) comes off that day;
  - "Suggest a time": slots on the organiser's working days and in their working hours that are free for everyone with a calendar, at most two a day, naming the people whose calendars couldn't be read.
- **Time zones:** the web app sets `users.timezone` from the browser.
- **Signing out on all devices** (Settings) raises `users.token_version`. Tokens carry it as `v`, and `user_for_token` turns down any token whose `v` doesn't match, so every session ends, this one included.

## What "efficient" means

- **The AI writes the plan; code assigns the work.** The LLM writes milestones (with dates) and tasks with hour estimates, required skills (in the team's own skill words where it can) and dependencies. Tasks get no date from the AI: they use their milestone's, unless a person sets one. (In live tests the AI's per-task dates were guesses spread across the milestone and flagged half the plan "at risk".) Milestone titles go through `_sentence_case`, because the model writes Title Case whatever the prompt says. A deterministic scheduler (plain Python, covered by pytest) assigns them:
  1. Order tasks by dependencies, then due date, then size.
  2. Candidates are the members with the best skill match; no match at all flags a skill gap (and anyone may take it). Two skills match when they're the same, or when all the words of one are in the other ("design" covers "event design"). Matching is by whole words, ignoring filler like "and": "av" must not match "travel", or "pr" "procurement" (`_related`; this was a real bug in a looser version).
  3. Walk each candidate's free hours day by day: their weekly hours are a budget for each 7-day block from today, spent only on their working days (`users.work_days`, Monday to Friday until they change it), at most 8 hours in one day and no more than their working day (`work_start` to `work_end`), not an even 1/7 a day, minus calendar busy time, minus work already assigned in any project. That gives the day they'd finish.
  4. The task goes to whoever finishes first. If no best match can make the due date but someone with a weaker match can, they get it (finishing on time beats a perfect match). If nobody makes it, it's flagged at risk with both dates.
  5. The reason shown is built from those numbers, never written by the AI. The task stores only the reason ("Has catering", `Slot.reason`); dates stay with the live forecast, since a stored "finishes Wed 2 Dec" went stale and contradicted it.

  `backend/app/services/scheduler.py` (`plan()` is pure; `tests/test_scheduler.py`). The task list runs it on every read with nothing movable, to forecast each task's finish and flag what's at risk.

  "Rebalance" reruns it on unstarted, unlocked tasks and previews what would move. It is offered only when it finishes sooner or leaves fewer tasks at risk, and makes neither worse (`services/rebalance.py`); handing out work nobody has is always allowed. The scheduler picks the fastest person one task at a time, so with people busy in other projects a rerun once came out a week later (20 Jan → 27 Jan) and was offered anyway. This replaces the old "balance cumulative complexity" rules.
- **Metrics:** on-time rate, overdue count, cycle time (in progress to done, from `task_events`), bottlenecks (a person whose open hours exceed their free time before the deadline), and predicted finish against the deadline (from the same scheduler run).
- **Workload bars:** the design system's workload bars stay, but the dashed line shows each person's **capacity**, not a fair share.
- **Compute on the server:** metrics are calculated when they're read. The old frontend re-posted the whole task list to `/fairness/compute` and `/progress/compute` on every change.

## Project creation (the wizard)

1. **Describe:** the brief (pasted, or a PDF/DOCX/TXT whose extracted text is shown in the box), the deadline, and people's emails (skills and hours optional). Creates the project in `planning` status.
2. **Clarify:** up to three questions from the AI, skippable; skipped entirely when it has none. The prompt gives the deadline as the event day with its weekday ("Saturday 16 January 2027"): given a bare "Deadline: 2027-01-16", the model asked for the date of a "Saturday morning" event.
3. **Plan:** milestones first (placeholder rows while they're drafted; rows ease in as they arrive), with dates worked back from the deadline. Then one AI call per milestone, run in parallel, each saved straight into the project in one transaction. The scheduler assigns. A milestone that fails gets its own Retry.
4. **Review:** the plan opens in the normal list view with the normal task tools, plus a box to "ask Clovio to change the plan".
5. **Start:** status becomes `active`, and only then are people notified.

## Task changes and voice

- **Notifications people turn off** aren't stored for them: a kind turned off in Settings (`users.notify_off`: `assigned`, `blocked`, `started`, `meeting`), or everything from a project they muted (`project_members.muted`). Every place that adds a `Notification` asks `services/notify.wants()`.
- **One write path:** every task change (board, task drawer, bulk edit, AI, voice) goes through one service that checks permission and writes the change, a `task_events` row and any notifications in one transaction.
- **Views:** board, list (inline edit, bulk edit), timeline (by due date), and My tasks across projects (the phone view, with the mic). One task drawer, with its own URL. Every change shows Undo. Every card has a status menu, since drag-and-drop is unreliable on phones.
- **Voice and the command bar:** `POST /projects/{id}/assist` takes audio (Groq Whisper turns it into text) or typed text. The LLM gets the open tasks, the speaker's first, and must reply with a fixed set of actions: update status, hours, due date or assignee; add a note; create a task; answer a question; or ask which task. The server checks every action (only task ids it sent, valid values, permission) and applies it through the one write path. One clear match: apply it and show Undo. Two possible matches: ask. Never delete by voice. Audio isn't stored; the transcript goes into the task history.
- **Voice mode and the assistant (rebuilt Tue 8 Dec 2026):**
  - **What it can do** (`services/assist.py`): update tasks (status, hours, due date, assignee, note, move to a milestone), create tasks, set a whole milestone to done, in progress, blocked or not started (when it is all done, "in progress" reopens it), re-date a milestone, rebalance, add people by email, remove people and change roles. It also answers questions. Its prompt holds the project's milestones with progress, people with role, hours and open work, each task's forecast risk, and the last six turns, so "give it to Ravi" works. People lines are spelled out ("can give 20 h a week; 41 h of work"), because the model read a bare "41" as weekly hours. Answers never quote the internal task or milestone numbers.
  - **The same rules as the buttons:** people changes go through `services/members.py` and rebalancing through `services/rebalance.py`, which the project routes use too. Members can change tasks and whole milestones' status; only managers rebalance, change people or re-date milestones, and it says so.
  - **Clovio talks like a teammate (Tue 8 Dec):** the AI writes every reply (`say`, and `after` for what to say once a waiting change is agreed), in a warm, short, spoken voice set in `SYSTEM`. The server only trusts those words when every action went through; if anything failed, or it fixed the AI's date, it says what really happened instead (`_done_line`). The app lists the changes the server made under the reply, so the facts never depend on the AI's wording. Stray "M3" or "[4]" in its words become names (`_named`). When someone names a weekday and the AI's date falls on another, the date moves to that weekday (`_named_weekday`; it once filed "next Friday" on a Wednesday). The forecast reaches it as "5 days AFTER the deadline", because given two bare dates it called a late project on track. The voice sheet greets by first name, shows typing dots while it thinks, and lets replies flow in word by word. It reads them in the most human voice the device has (Edge's "Natural" voices first).
  - **Bigger changes wait for a yes:** a whole milestone's status, rebalancing and removing someone come back as a `proposal` with a signed token (10 minutes). "Do it" sends it as `confirm`. Otherwise the next command carries it as `pending`, where a spoken or typed "yes" makes it, "no" drops it, and anything else is a new command (`is_yes`/`is_no`). The app reads the waiting question when the person presses send: by the time the request is built, it already shows as answered.
  - **Undo** is a list of ordinary API calls (`Applied.undo`) that the app sends with the person's own sign-in. Removing someone undoes as re-adding them and giving their tasks back. shortcut: undoing a rebalance sets people back by hand, so those tasks count as "chosen by a person" afterwards.
  - **Hearing the end of speech** (`useRecorder`): it measures the room's noise for 250 ms, treats 180 ms above it as speech, and stops 1.2 s after the person goes quiet. After 7 s of nothing it stops without sending.
  - **Voice mode** (`VoiceSheet.tsx`, from the mic in the assist box) is a conversation. It listens, sends, reads the reply aloud (`useSpeech`: the browser's own voice, on by default, remembered per device), then listens again. The halo around the mic follows your voice. Typed commands share the same conversation (`useAssist`). Spoken replies have a time limit, because some browsers never fire the speech "end" event.
  - **Groq rate limits:** the free plan allows 8,000 tokens a minute per model, and each command sends about 1,500 tokens of project. When `AI_MODEL` is limited, `AI_FALLBACK_MODEL` (default `openai/gpt-oss-20b`) is tried at once. With both limited, it waits as long as Groq asks (up to 8 s) and then says the AI is busy.
  - **Testing voice:** headless Edge can use a WAV file as its microphone (`--use-fake-device-for-media-stream --use-file-for-fake-audio-capture="C:\path\to\speech.wav"` with a Windows path, plus `--disable-features=AudioServiceOutOfProcess,AudioServiceSandbox`, or the sandbox can't read the file). Windows' `System.Speech` makes the WAV.

## Live updates (Mon 7 Dec 2026)

Other people's changes reach open pages in about 0.2 s: tasks, plans, members, meetings, chat messages and the notification bell.
- **Server** (`services/live.py`, `api/live.py`):
  - SQLAlchemy session events watch every flush, so every write path is covered without code of its own.
  - Recipients are worked out inside the transaction, and events go out only after commit; a rollback drops them.
  - The events are `{"t": "project" | "chat", "id": …}` and `{"t": "notifications"}`. Each means "reload this" and never carries data, so everything is still read through the normal routes and access checks.
  - They're delivered as server-sent events on `GET /api/live`. That route checks the token with its own short session, because `get_current_user`'s session would stay open, holding a database connection, as long as the stream. It pings every 20 s and ends each stream after 15 minutes, and the browser reconnects at once.
- **Never send events for read marks.** Opening a chat writes `last_read_at` (and on the first read, the reader's `ConversationMember` row), and reading the bell marks notifications read. An event for those makes every reader reload, read and write again, forever. Only new messages, new chats and new notifications count. `tests/test_live.py` checks this.
- **Browser** (`lib/live.ts`, started in `App.tsx` once signed in):
  - It reads the stream with fetch (EventSource can't send the sign-in header) and gathers events for 150 ms before refreshing the queries they name.
  - It reconnects with a growing pause, then refreshes everything open, since events may have been missed meanwhile.
  - **Only a visible tab keeps a stream.** Hiding the tab or leaving the page closes it; coming back opens a new one and refreshes everything. Over HTTP/1.1 a browser keeps at most six connections per server, shared by every tab, and each stream holds one: streams left by hidden tabs and pages kept for Back used them all, and every other request queued for about 10 s (seen through Vite on the dev machine).
  - While connected, polling slows to once a minute as a safety net (`poll()` in `api/queries.ts`). Before this, polling ran every 3 to 30 s.
  - With live updates off, the route answers 404 and the app polls as before.
- **One process only:** subscribers live in that process's memory. On several processes or serverless functions (Vercel), set `LIVE_UPDATES=false`. Postgres LISTEN/NOTIFY would be the upgrade.
- **uvicorn waits for open streams on shutdown and reload.** Run it with `--timeout-graceful-shutdown 3`, or a reload hangs at "Waiting for connections to close" (seen on the dev machine).

## Design system

Use the Clovio design system: https://claude.ai/artifact/MWAvb9f5HcyqgTCM22Tbtg (read it with the Artifact tool's `read` action).

Ported from the old app:
- `frontend/src/index.css` holds the tokens on `:root` and `[data-theme="dark"]`, and the `@theme inline` mapping to Tailwind. It also has the `clv-*` component classes in `@layer components`.
- Components: `src/layout/AppShell.tsx` (sidebar and header), `src/ui/{Ring,Gauge,Avatar,Badge,Modal}.tsx`, and `src/brand/{AuthLayout,CoverArt,ClovioMark}.tsx`.

Layout, motion and interaction (Fri 27 Nov rework; checked at 320, 375, 768 and desktop widths, light and dark):
- **Frame:** at 1024px and up, the sidebar. Below that, a sticky top bar (logo, bell, avatar to Settings) and a bottom tab bar with Projects, My tasks, Chat and Settings, in thumb reach. Safe areas come from `env(safe-area-inset-*)` (`viewport-fit=cover`). Sign out is also in Settings, since phones have no sidebar.
- **Dark mode follows the system** unless Settings picks Light or Dark. The inline script in `index.html` applies it before the first paint. Use tokens, never fixed colours.
- **Settings** (`features/settings/SettingsPage.tsx`, rebuilt Tue 8 Dec): sections with a heading above a white card, and on desktop a sticky list of them that marks the one in view.
  - Profile: name, email and skills as chips.
  - Working time: a sentence saying what it all adds up to, then hours a week (a stepper), working days and working hours. The scheduler and "Suggest a time" use them.
  - Notifications: one switch per kind.
  - Calendars, with the providers' marks.
  - Appearance: three preview cards (Automatic, Light, Dark; their fixed colours show the themes), Reduce motion and Increase contrast.
  - Account: sign out, and sign out on all devices, which asks in place.
  - Every control saves at once and shows the change straight away; a failure puts it back and says so.
  - Appearance belongs to the device, not the account: `lib/appearance.ts` keeps it in localStorage (`clovio.appearance`) and sets `data-theme`, `data-motion="reduce"` and `data-contrast="more"` on `<html>`. index.css repeats the Reduce Motion and Increase Contrast rules for those attributes, and `reducedMotion()` checks them. The device's own settings always apply as well.
- **Motion tokens** in `:root`: `--ease-out`, `--ease-sheet`, `--dur-press/quick/slide/sheet`. Motion answers what people do: buttons press to 0.96, the view tabs' thumb slides (`ui/Tabs.tsx`), and new or moved items ease in (`useArrivals` with `data-arrive="<key>"`; the first batch on a page doesn't animate). Switching project views and pages uses the browser's View Transitions (`viewTransition` and `navigateSmoothly` in `lib/motion.ts`, CSS at the end of `index.css`): the old and new looks animate together, so there's no blank frame (the earlier plain fade read as a blink). A project view slides toward the tab picked; a page rises in as the old one fades; the tabs stay live so their thumb slides. Links get it through `usePrefetch`, which follows the link's own href. The router renders a new page in a React transition, which can't be flushed, so each AppShell calls `pageRendered` when it's on screen. Instant where unsupported or with Reduce Motion. Nothing loops except skeletons, the listening mic and spinners.
- **Overlays:** `Modal` is a centred dialog that becomes a bottom sheet under 640px. The task drawer slides from the right and is also a sheet on phones. Sheets have a grabber, and dragging them down closes them (`useSwipeDown`). Both render in a portal, trap Tab, lock page scroll, give focus back to the opener, and close with Escape, the top one only (`useModal`). Escape inside a field cancels the edit first. Close with the exit animation through `useDismiss`, or through Modal's render-prop `close` (`<Modal>{(close) => …}</Modal>`), never by unmounting straight away.
- **Hover styles only under `(hover: hover)`**, so phones don't get stuck hover states. On touch screens, fields use 16px text (so iOS doesn't zoom) and checkboxes are 22px.
- **Accessibility settings** (the device's, or Clovio's own in Settings): Reduce Motion turns all motion off except spinners. Reduce Transparency makes the bars solid. Increase Contrast darkens lines and secondary text.
- **No waiting between pages:** shared queries live in `api/queries.ts` (`q.*`). On sign-in the app warms My tasks, Chat, Settings and the first five projects. Links start loading their page on hover, focus or touch (`usePrefetch` in `lib/prefetch.ts`). An open project loads its other views in the background (`prefetchProjectViews`). The default `staleTime` is 15 s. Switching views replaces the history entry, so Back leaves the project rather than stepping through tabs.
- **Controls (Mon 7 Dec rework):** no native selects or bare date inputs in rows; they read as an unfinished form.
  - `ui/Menu.tsx` is the select: a pill that opens a list in a portal, with icons, avatars and a tick. Arrow keys, Home/End and first letters move; Escape and Tab close it and give focus back. It closes when the page scrolls or resizes.
  - `StatusSelect` (a tinted status pill) and `MemberSelect` (avatar and first name) in `features/project/fields.tsx`; their options in `options.tsx`.
  - `DateField` is a chip over an unseen date input that opens the browser's own picker. Typing into it is blocked, because Chrome saves each arrow press. The input is out of the Tab order (Tab walked its hidden day, month and year parts); the keyboard gets a button underneath, where Enter opens the picker and Delete clears the date. An empty date shows only its icon until hovered or focused. `HoursField` reads "3 h".
  - Row values are plain text (`clv-field`) until a pointer finds them; on touch screens they keep a faint fill. Inside the drawer they're boxed (`clv-field-box`).
- **Home (`/`, `features/home/HomePage.tsx`, Tue 8 Dec):** the dashboard, and the list of every project. The nav calls it Home.
  - A greeting and one line on how things stand; four tiles: projects started, on track, heading late (the spotlight), and your tasks this week.
  - **Needs attention**, most urgent first, each linking to where to act: a project predicted past its deadline, your overdue tasks, late milestones, and for managers blocked, overdue or unassigned work and drafts not started.
  - **Your week** (your tasks overdue or due in 7 days, from My tasks) and **Coming up** (your meetings in the next 7 days).
  - Layout (`.clv-home-grid`): on wide screens attention and then projects fill the left column, and Your week and Coming up are a sticky sidebar, so neither column leaves a blank block beside the other (projects used to sit below both, and a short attention list left a hole). Phones: attention, your week, meetings, projects. Project rows switch to their stacked form by the width of their own panel (a container query), not the window's.
  - A row per draft or started project, in one panel: name, progress as text ("12% done, 5 of 34 tasks · 10 days left"), what's at risk or overdue, one status pill (on track, days late, draft), and the **runway**: a line from today to the deadline tick, with the predicted finish as a dot; a red stretch past the deadline is the days it runs over, a green one before it is time to spare, with the same in words underneath. Each row has its own scale, so the words carry the dates. (It replaced cards with a progress ring, a giant day count and a row of coloured chips, which read as noise.) Finished and archived projects are listed below.
  - `GET /api/dashboard` (`api/dashboard.py`) runs each open project's Overview numbers (`metrics.overview`, one scheduler run each) and lists the user's meetings this week; live updates refresh it.
- **Dates read the same everywhere,** matching the server's notes: "Mon 7 Dec" (the year only when it isn't this year), 24-hour times, and "5 min ago" / "Yesterday, 14:30" in history, chat and the bell. Use `fmtDate`, `fmtTime`, `fmtWhen` and `fmtAgo` in `lib/format.ts`, never `toLocaleString`: the browser's locale wrote "Sept" or "Fri, 8 Jan" depending on the year.
- **My tasks:** a round tick on each row marks it done in one tap; the row folds away (`clv-collapse`) before it's saved, with Undo.
- **Meetings:** the time is a day chip plus a start-time menu (every 15 minutes, 07:00 to 22:00); attendees are avatar toggles. The rebalance preview shows the forecast before and after ("Tue 22 Dec → Mon 21 Dec").
- **Phones:** the board's columns sit side by side and swipe, snapping one into view (`TaskBoard.tsx`); the timeline's task names stay pinned on the left while the chart scrolls sideways, each label filling its row so the grid never shows through. At 320px (checked on every page and overlay): long titles wrap (`EditableText grow`, with a little bottom padding, since a textarea clips descenders); card headers wrap so a button drops below the text; My tasks puts the status pill under the title below 400px; the task drawer gives milestone and skills a full row. Below 640px Settings puts each label above its field. The timeline labels weeks from the next Monday on (today's sits under "Today"), and its caption names lines by shape, since the due-date line is white in dark mode. Opening a project's chat scrolls the page so the newest message and the message box sit just above the tab bar, 320 ms after the view slides in (a scroll during a view transition is undone).
- **The assist box** has one action button: the mic while the field is empty, Send once there's text (the same element, so focus stays). Below 420px the placeholder is short ("What changed?", or "Ask Clovio…" while planning), since the field is about 120px wide.
- **Assist results** lead with what changed ("Confirm final guest list: marked done."), then "You said …" and a compact Undo, with a tick, a question mark (it needs you to pick a task) or a speech bubble (an answer).
- **Dark mode:** progress bars and rings sit on a neutral track (`--line`); the soft indigo track read as a full bar.
- **A new, empty project** (no tasks, no milestones) opens on one start screen: "Make the plan with Clovio" or "Add tasks myself", instead of a dashboard of zeros. "Start the project" waits until there's something in it.
- **Deleting a project:** owners have a "…" menu in the project header. Deleting asks first in a dialog that names what goes with it, since it can't be undone, then returns to Projects.
- **Tab titles:** every page names itself in the browser tab ("Lumen Home launch evening · Clovio"), through AppShell's `title`, or `pageTitle` when the title is an editable field.
- **Sign-in buttons** carry Google's "G" and Microsoft's four squares (`brand/ProviderMark.tsx`), in their own colours, as their guidelines ask.
- **A project opens on Overview.** Its tabs are Overview, List, Board, Timeline, Meetings, Chat, People and Settings; the wizard's "Review the plan" opens the list.
- **A project's Settings tab** (`ProjectSettingsPanel.tsx`, Tue 8 Dec; also in the header's "…" menu) uses the same parts as your Settings (`ui/SettingsRows.tsx`):
  - Details: name, deadline and brief. Managers edit them; others read them.
  - Status: Start (a draft), or Active, Done or Archived as three cards. Archived projects leave the sidebar but stay under Projects.
  - Your notifications from this project (`PATCH /projects/{id}/me`).
  - People: a summary and a link to the People tab.
  - Download the tasks as CSV, in plan order, built in the browser.
  - Leave (`POST /projects/{id}/leave`; open tasks go back to the pool, and the only owner can't leave) and, for owners, Delete.
- **Nothing irreversible behind a browser dialog:** deleting tasks hides them at once and shows Undo; the delete is sent when the toast goes (`removeLater`, and the toast's `then`). Until then the tasks query filters them out (`deleting` in `api/queries.ts`), so a refetch can't bring them back. Removing a person or cancelling a meeting asks once, in place ("Remove Ravi?").
- **Loading and failure:** skeletons (`ui/Skeleton.tsx`) instead of "Loading…" text, hidden for their first 150 ms so a quick load never flashes one. Optimistic updates for task edits, new tasks, My tasks status and chat messages; new tasks and chat messages carry a browser-made id (`lib/id.ts`, which works where `crypto.randomUUID` doesn't). A re-sent message with the same id is stored once. Requests time out after 30 s, or 120 s for AI calls. Queries don't retry 4xx. An offline banner shows, and TanStack Query sends paused changes when the connection returns. A render crash shows a reload card (`ui/ErrorBoundary.tsx`). When the server can't be reached at start, the app shows "Clovio can't reach its server" (or "You're offline") and retries every 5 s and when the device comes back online, carrying on by itself once it answers (`CantReach` in `App.tsx`). The sign-in page says so too and retries, rather than guessing there's no Google button. An unhandled server error comes back as JSON with CORS headers (`errors_as_json` in `main.py`), so the browser shows the message.

The rules:
- The page background is slate-100. Panels are white, borderless and have large radii. Controls are pills. The font is Plus Jakarta Sans.
- A row of stat tiles has at most one spotlight tile and one positive tile.
- The sparkle icon means AI/Assist and nothing else.
- No emoji, gradients or left-border cards.
- Sentence case everywhere.

## Gotchas learned on the old app

1. **Groq retires models.** `llama-3.3-70b-versatile` vanished and every AI call failed with `model_not_found`. Read the model name from the `AI_MODEL` env var.
2. **gpt-oss is a reasoning model, and its thinking counts against `max_tokens`.** On a 42-point milestone it used up the 4096-token budget and returned an **empty** answer. Pass `reasoning_effort="low"` for gpt-oss, set max_tokens to 8192, and raise a clear error on empty content (log `finish_reason`).
3. **AI endpoints should be plain `def`, not `async def`.** The Groq call blocks, so FastAPI must run it in its thread pool.
4. **Don't create milestones as a side effect of saving tasks.** The old backend found or created a milestone by title on each task POST, so saving tasks in parallel raced and could create duplicates. Save a whole generated plan in **one request and one transaction**.
5. **Don't use the AI's task numbers as client ids.** The old temp ids (`milestone*100+n`) clashed with real task ids in optimistic updates. Use temp UUIDs and swap in the server ids.
6. **Saving a plan one task at a time took about 20 seconds** (sequential awaits plus artificial delays). Batch it.
7. **Supabase connection:** use the **Session pooler** URL and rewrite `postgres://` to `postgresql+psycopg://`, because SQLAlchemy otherwise looks for psycopg2.
8. **Windows console output:** set `PYTHONIOENCODING=utf-8` before printing AI output. It contains characters such as `‑` that crash cp1252.
9. **Check whether uvicorn auto-reloads.** If the backend runs without `--reload`, restart it after backend changes, or you'll be testing old code. On the dev machine `--reload` (StatReload) can lag by minutes and once restarted in the middle of a test run: restart the server yourself before testing a backend change.
10. **Startup checks:** refuse to start without a real `SECRET_KEY`, and allow localhost CORS on any port plus `ALLOWED_ORIGINS` from the environment.
11. **Windows application control on the dev machine blocks new builds of compiled packages** (`.pyd`, `.node`, `.dll`: "An Application Control policy has blocked this file") and pip's generated `.exe` launchers. Keep the pins in `backend/requirements.txt` and `frontend/package-lock.json`, which match builds the machine already allows, and run tools as `venv/Scripts/python.exe -m pytest` (or `alembic`, `uvicorn`).
12. **esbuild.exe can't open `.js` files on the dev machine** (security software). `vite.config.ts` has Node read them during the dev server's pre-bundling. Files can also be locked for a few seconds just after an install; retry.
13. **email-validator rejects reserved domains** such as `.test` and `.localhost`. Use `example.com` addresses for test accounts.
14. **Vite's file watcher can miss the second of two quick edits** to one file, and keeps serving the stale module (for example "ReferenceError: X is not defined" for something that is imported). Restart the frontend dev server.

## Fake in the old app (don't port these as they are)

- **AI status report:** it called an Ideamart API whose key was never set, and fell back to canned text dressed up as AI. Route it through the same LLM helper as everything else.
- **Moodle "integrations" page:** simulated. Replace it with "Connected calendars" in Settings.
- **"Forgot password":** the button did nothing.
- **Wizard "attach the brief":** the file was never sent to the backend.
- **Chat:** never refreshed, so other people's messages only appeared after a reload. Poll every few seconds at least.
- **Notifications:** only the current browser session's own actions, never stored.
- **Landing page:** the stats and testimonials were invented (already removed in the old repo; don't bring them back).

## Worth porting from ../clovio-platform

- `backend/app/services/ai_service.py`: the milestone and task prompts, the JSON clean-up, and the DeepSeek-then-Groq fallback with tenacity retries. Rewrite rule 3 of the task prompt (fairness) for efficiency.
- `backend/app/core/{config,auth,database}.py`: settings, JWT, `get_current_user`, `require_project_member`.
- `backend/app/utils/{progress,workload}.py`: progress roll-up and the workload summary given to the AI. Drop `fairness.py` (the Gini index), or keep it only as a secondary signal.
- `backend/scripts/seed_demo.py`: seeds a demo through the API. Adapt it for an event project.

## Deadline plan (rebuild)

- **Fri 20 Nov:**
  - Done: repo, schema and first migration, dev login and JWT, the design system and app shell, TanStack Query and generated API types.
  - Still to do, by the user: the Google Cloud OAuth client (consent screen in Testing, pilot users added as test users), the Microsoft Entra app registration, and a Supabase project for v2.
- **Sat 21 Nov:**
  - Done Friday night: projects and members (invites as user rows), the one task write path (`services/tasks.py`), the list, board, task drawer and people views, bulk edit, undo, rebalance, and the wizard (`services/planner.py`, `services/llm.py`, `features/wizard/`) with the scheduler. 37 backend tests. Tested live with Groq (Sat 21 Nov): a 120-guest launch brief with four people gives 5 milestones and about 27 tasks in about 12 seconds, finishing well before the event; the tasks still at risk are real bottlenecks (one person holding a skill nobody else lists). Known limit: milestones are generated in parallel, so the same work can now and then appear in two milestones; the review step is where people delete it.
  - Done Saturday, pulled forward from Sunday:
    - Voice and the command bar: `POST /api/assist`, `services/assist.py`, and `features/assist/` on the project page (where it is also the plan's "ask Clovio to change it" box) and on My tasks (`/my`).
    - Notifications: written by the task write path (a task given to you; a blocked task, which goes to managers) and when a project starts (one summary each). Draft plans stay quiet. The bell is in the header and polls every 20 s.
    - The Overview tab (`services/metrics.py`, `GET /projects/{id}/overview`): predicted finish against the deadline, done by hours, on-time rate, overdue, median cycle time, workload bars with each person's free hours as the dashed line (bottleneck when open hours exceed it), and milestone progress.
    - 47 backend tests, all checked in the browser too.
    - Google and Microsoft sign-in, connected calendars (Settings), meetings in Google Calendar and Outlook (the Meetings tab), free/busy into the scheduler, and "Suggest a time". 56 backend tests, including fake Google and Microsoft endpoints. Checked in the browser up to the point that needs real credentials.
  - Waiting on the user: the Google OAuth client, the Entra app, and a Supabase project. Once they're in `backend/.env`, test sign-in, connecting, meetings and free/busy with real accounts.
  - Deploy to HTTPS.
- **Sun 22 Nov:**
  - Done: chat (`api/chat.py`, `features/chat/`).
    - Each project gets a team chat when it's created, readable by whoever is in the project.
    - Direct messages work between people who share a project.
    - It polls instead of using websockets: an open chat every 3 s, and the list and the sidebar's unread count every 10 s.
    - Reading a chat marks it read; `conversation_members.last_read_at` holds each person's read state.
    - Shown in the sidebar's Chat page and in each project's Chat tab.
    - 58 backend tests; checked in the browser with two users.
  - Done: the timeline view. The scheduler's slots now carry `start` as well as `finish` (`TaskOut.forecast_start`), so each open task is a bar from planned start to finish, with due dates, milestones, the deadline and weeks marked.
  - Done: invite-only sign-in. Google or Microsoft sign-in creates an account only for invited people or those in `NEW_ACCOUNT_EMAILS` (emails, `@domains`, or `*`).
  - Done: Supabase created and migrated, `render.yaml`, and `frontend/vercel.json`. Google credentials are in `.env`; Microsoft's aren't yet.
  - Tested with a real Google account (localhost):
    - sign-in created the account, with all five scopes granted and the refresh token stored;
    - `freeBusy` read the calendar in about 1 s;
    - a meeting created through the API appeared in Google Calendar, and "Suggest a time" then skipped its slot;
    - the scheduler's busy hours read 1.0 for that day, and 0.0 after `cancel_event` deleted it.
    - Not yet run against real Google: the `DELETE /api/meetings/{id}` route itself (it calls the same `cancel_event`), and everything Microsoft.
  - **Stop adding features at 4 pm.** Then test everything end to end on the deployed site with real Google and Microsoft accounts, and only fix bugs.
- **Mon 23 Nov, morning:** create the client's event project with the wizard from their brief, write a one-page how-to, and demo.

**If Saturday slips, cut in this order:** chat, the timeline view, Microsoft (if the client is on Google), "Suggest a time". Never cut sign-in, the wizard, the scheduler, task editing, Google Calendar or the testing time.

**Not for Monday:** live websockets, a mobile app, separate organisations/workspaces, budget and vendor tracking, email digests.

## Risks to tell the client

- **Google test mode:**
  - At most 100 test users, and only the listed ones can sign in.
  - Refresh tokens for calendar scopes **expire after 7 days**, so users reconnect weekly until Google verifies the app, which takes weeks.
  - The alternative is to publish the app unverified (Audience → Publish app). Any Google account can then sign in, up to 100 users in total, and tokens stop expiring weekly. Users see "Google hasn't verified this app" and must click Advanced → Go to Clovio (unsafe). `NEW_ACCOUNT_EMAILS` still keeps out people who weren't invited.
  - A Google Workspace admin can avoid all of this by creating the app inside their own Workspace with the Audience set to Internal.
- **Microsoft work tenants:** they may need their IT admin to approve calendar access.
- **AI limits:** Groq's free tier has rate limits, so get a paid key before real use.
- **Personal data:** these are real people's calendars. Encrypt stored tokens, ask for the fewest scopes that work, and add a short privacy note.

## Run it

- **Backend** (in `backend/`): copy `.env.example` to `.env` and set `SECRET_KEY` (and `GROQ_API_KEY` for the AI). Then `venv/Scripts/python.exe -m alembic upgrade head` and `venv/Scripts/python.exe -m uvicorn app.main:app --reload --timeout-graceful-shutdown 3` (without the timeout, an open live-update stream holds up every reload). API docs are at http://localhost:8000/docs. In development the web app calls `/api` on the Vite server, which passes it to `127.0.0.1:8000` (`vite.config.ts`); calling `localhost:8000` directly made Windows try IPv6 first and stalled requests by up to 2 s. Leave `VITE_API_URL` unset locally. Without `DATABASE_URL` it uses `backend/dev.db` (SQLite).
- **Tests:** `venv/Scripts/python.exe -m pytest`. They use their own temporary SQLite file and never touch `.env`'s database.
- **Frontend** (in `frontend/`): `npm ci`, then `npm run dev` (http://localhost:5173). Run `npm run gen:api` after changing the API, and `npm run build` and `npm run lint` before committing.
- **Schema change:** edit `app/models.py`, run `venv/Scripts/python.exe -m alembic revision --autogenerate -m "..."`, read the generated file, then `upgrade head`.
- **Deploy:**
  - **Database:** Supabase, region Singapore, Data API off. It's migrated: 14 tables, with RLS on, which doesn't affect the backend because it connects as the tables' owner.
  - **Hosting must be free, with no credit card** (decided 4–7 Dec 2026):
    - Azure for Students didn't work out.
    - The GitHub Student Pack no longer lists a DigitalOcean credit.
    - Render's free plan asks for a card.
    - Hugging Face Docker Spaces need a paid plan.
    - Koyeb's free instance is only in Frankfurt or Washington and sleeps after an hour.
  - **Backend: Vercel Hobby, as Python functions.** A Vercel project with root directory `backend`.
    - Vercel finds `app = FastAPI()` in `app/main.py` by itself.
    - `backend/.python-version` picks Python 3.14, and `backend/vercel.json` pins the functions to Singapore (`sin1`), next to Supabase.
    - Hobby functions run for up to 300 s, so the 120 s AI calls fit.
    - Requests can carry at most 4.5 MB, which limits attached briefs and voice clips.
  - **What serverless changes:**
    - There's no start command, so migrations don't run on deploy. After a schema change, run `alembic upgrade head` from the laptop with `DATABASE_URL` set to Supabase. Run it before deploying code that needs the new schema.
    - Each running copy of the function has its own memory, so the calendar access-token and busy-time caches fill per copy. That's slower (an extra Google call now and then), not wrong.
    - The database uses NullPool, so connections aren't held between requests.
    - A cold start takes a second or two. Nothing needs keeping awake.
    - Set `LIVE_UPDATES=false`. Live updates need one always-on process; without them the app polls.
  - **Frontend:** a second Vercel project with root directory `frontend` (`frontend/vercel.json` sends every path to the app), and env `VITE_API_URL` set to the backend's URL. Cloudflare Pages works too (build `npm run build`, output `dist`), and its free plan allows commercial use. Vercel's Hobby terms weren't checked for that.
  - **After the first deploy:** on the backend project, set `API_URL`, `FRONTEND_URL` and `ALLOWED_ORIGINS`, and redeploy. Add `{API_URL}/api/auth/google/callback` (and the Microsoft one) as redirect URIs at the providers.
  - **Local development stays on SQLite** (`DATABASE_URL` is commented out in `.env`). From Sri Lanka each Supabase query takes about 90 ms and a new connection about 1.4 s, so pages took seconds there.
- **Layout:** `backend/app/` has `main.py`, `models.py`, `core/` (config, db, security), `api/` (one router per area) and, from the wizard on, `services/`. `frontend/src/` has `api/` (client and generated types), `features/<area>/` (pages and hooks), `ui/` and `brand/` (design-system components) and `layout/` (the app shell).

## Working rules

- Never print or commit `.env` secrets. Keep `.env.example` current instead.
- Don't push or open PRs unless asked.
- Keep `.claude/` out of commits.
