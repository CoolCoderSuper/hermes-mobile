# Hermes Mobile and Rune parity audit

14 December 2026 · Android

## Mobile 1.0.1 verification

The [phone guide](../gateway.md#working-in-a-chat) covers the new controls. Update the PC companion alongside the Android app for paired access to shared status and delivered files. Rune also waits for the latest reply to appear in a focused window before clearing its unread marker.

<p>
  <a href="mobile-101-list.png"><img src="mobile-101-list.png" width="31%" alt="One unread chat and one running chat. The conversation read on desktop stays clear."></a>
  <a href="mobile-101-features.png"><img src="mobile-101-features.png" width="31%" alt="Formatted answer with checklist, table, image link, code block and document."></a>
  <a href="mobile-101-confirmation.png"><img src="mobile-101-confirmation.png" width="31%" alt="Confirmation showing Discord, conversation title and outgoing text."></a>
</p>
<p>
  <a href="mobile-101-jump.png"><img src="mobile-101-jump.png" width="31%" alt="Search jumped to message 512 and highlighted the match."></a>
  <a href="mobile-101-tasks.png"><img src="mobile-101-tasks.png" width="31%" alt="Tasks showing one running process and a subagent chat."></a>
  <a href="mobile-101-steer.png"><img src="mobile-101-steer.png" width="31%" alt="Steer and Stop controls during an active response."></a>
</p>

These captures use the signed Android release with simulated conversations. The simulator received one read receipt for the 1,002-message chat, one pin change, and one steering request. Canceling the Discord confirmation preserved the draft and sent no prompt. Search found message 512, and the child transcript opened from Tasks.

The Mobile reader and Rune agreed on aggregate counts from the local profile in a read-only check. Live cross-device writes, paired downloads on a physical phone, and Rune's window behavior still need a live check. Search covers the history returned by Hermes. The task list depends on the gateway reporting child chats. Images support previews and Android can save other permitted documents up to 16 MiB.

## In-chat questions in Rune

Rune now shows clarification questions above the message composer. Pick a choice or type a response. For questions with multiple selections, choose any combination and optionally add a typed answer. **Answer** submits the group once all remaining questions have responses. **Skip all** dismisses the group without sending partial edits. On reconnect, Rune leaves answers already accepted by Hermes in place.

## Original audit of Mobile 1.0.0

The findings and screenshots below describe the earlier build at `ff2034d`. Rune has since adopted the visible-reply rule and in-chat clarification questions.

I would start with three changes. Give both clients the same answer to "what needs my attention?", make the destination clear before sending to another platform, and make formatted answers readable on a phone. The first change needs data from Hermes. The other two can start in Mobile.

| Review order | Decision | What changes on the phone |
| --- | --- | --- |
| 1 | Share read state and pins | Opening a reply on either device clears the same dot. A long press offers **Mark unread** and **Pin**. |
| 2 | Confirm external sends | A Discord chat identifies itself in the header. Sending asks **Send to Discord?** before uploading files or submitting text. |
| 3 | Fix Markdown and message attribution | Prompts, replies, and streaming text use the same formatting rules. Background reports appear under **Work**. |
| 4 | Make long chats navigable | Search inside a chat, jump to a turn, and return to the latest reply without losing your place. |
| 5 | Bring over active work controls | Steer a running response, check context usage, inspect child chats, and open delivered files where supported. |

## What the Android build showed

<p>
  <a href="unread.png"><img src="unread.png" width="31%" alt="A dot appears on Already read on desktop. Marked unread on desktop has no dot."></a>
  <a href="prompt.png"><img src="prompt.png" width="31%" alt="The prompt shows raw Markdown. The reply shows bold text, separated checklist labels, raw table pipes, and an image label."></a>
  <a href="stream.png"><img src="stream.png" width="31%" alt="A process report looks like a user message, a PDF appears as a Windows path, and a streaming table shows pipes."></a>
</p>

These are captures of the release APK with synthetic conversations. The first test supplied explicit read flags to check whether Mobile would honor them. The installed gateway's normal WebSocket list omits those flags. The Discord test used a local simulator. No message went to Discord.

## 1. Why unread threads disagree

Rune reads the active profile's `state.db` in read-only mode. It counts visible conversations across pages. It excludes hidden, archived, and background sessions, skips empty unpinned chats, and hides superseded compression segments. The read rule uses the latest activity or message timestamp.

| Shared `last_read_at` | Rune's interpretation |
| --- | --- |
| Missing or null in the database | The chat has never been tracked. Show it as read. |
| Zero | Someone explicitly marked it unread. |
| Positive timestamp | Show unread only if activity is newer. |

Rune sends `session.mutate` with operation `sidebar` to change `unread` or `pinned`. It can seed unread on a background completion when a chat has no read timestamp. Selecting a connected chat can clear its dot before the transcript finishes loading.

Mobile keeps a per-pairing `read.json`. It compares a hash of the last reply, the message count, and the time of the first local index. It also keeps an existing dot until the phone considers that chat read. No read receipt goes back to Hermes. This is documented in [Phone storage and alerts](../gateway.md#phone-storage-and-alerts).

I reproduced the mismatch in both directions.

* A stored row changed from 1,000 to 1,002 messages with a new preview and `unread: false`. Mobile added a dot. Opening the chat at the bottom cleared it locally. The simulator received no sidebar mutation.
* An older row with `unread: true` had no dot on first load. A separate test of `updateReadState` showed that a count increase of two can trigger a dot even when the preview stays identical.

The size of the chat alone does not trigger this behavior. A short chat can hit the same rule. Mobile also computes badges from stored rows only. Live-only chats can appear in the list without a new marker. A matched live row only updates `running`.

### How to share the state

1. **Check the read path first.** The installed WebSocket `session.list` picker supplies `pinned`, `last_reply`, and activity. Its stored row lacks `unread` and the revision needed for a sidebar edit. Adding an optional TypeScript field alone leaves existing clients guessing.
2. **Prefer one gateway contract for both connections.** Extend the picker or add a batch read that returns the authorized chat ID, current read state, pin, revision, and source. Include the total unread count and an unread filter across eligible pages. Distinguish an unavailable field from an actual null read timestamp. Supply enough information to preserve manual unread and handle the first background reply.
3. **If Hermes cannot change, test the existing HTTP route.** The installed dashboard code builds `GET /api/sessions` rows with `unread`, `last_read_at`, and `runtime_revision`. Verify that the Webapp listener, the paired identity, and a direct VPN connection can access equivalent rows. Check compressed IDs, visibility, and paging against Rune. The companion currently permits only pairing, socket tickets, and the WebSocket. A paired implementation would need a narrow, authenticated metadata route. Keep the deployment token on the PC. Avoid forwarding arbitrary dashboard requests.
4. **Use the same writes as Rune.** Resolve the stored owner, send a unique request ID and the expected revision, then refresh both the row and count. On conflict, fetch the new state and recheck intent before retrying once. A delayed automatic read must preserve a newer reply or a manual unread. Keep the active model revision current after sidebar edits.
5. **Retire local guesses on upgrade.** Once authoritative data arrives, ignore old dots. Never upload them or bulk-mark chats read. Preserve drafts, attachments, and notification settings. On older servers, suppress inferred dots by default and show that sync is unavailable. During an outage retain the last confirmed state with an offline indicator.

The phone already checks focus, connectivity, attachment to the chat, and proximity to the bottom. Keep that intent. Verify the latest row is actually visible after layout before writing a read receipt. Opening a cached preview, tapping a notification, or scrolling through old replies should never clear an unseen answer.

For the list, use **All**, **Unread**, and **Running** filters. Keep pins above recent activity in **All**. Today's **Active** section can put an unpinned run ahead of a pinned chat. Keep the phone's one-line previews, draft snippets, and pull-to-refresh. Show a count only when it covers the whole eligible list.

Evidence comes from the former `src/readState.ts` and `src/useReadState.ts` at `ff2034d`, [sessionPicker.ts](../../src/sessionPicker.ts), [sessionList.ts](../../src/sessionList.ts), [ConversationsScreen.tsx](../../src/ConversationsScreen.tsx), and [server.go](../../companion/server.go). Rune implements the rules in `src/sidebar_state.rs`, `src/app/history.rs`, `src/app/session.rs`, and `src/app/rpc.rs`.

## 2. Make the destination clear before sending

Rune distinguishes a desktop chat from a messaging platform. It reviews external and unknown destinations and checks the session and source again on confirmation. Mobile shows source icons in the list. Inside the conversation, the title and generic **Message Hermes** field give no reliable indication of the destination. One tap in the simulated Discord chat produced `prompt.submit`.

Keep a small source label beside the chat title. For an external or unknown destination, show the platform, available chat name, text preview, and attachment count in a confirmation sheet. Cancel keeps the draft. A changed destination invalidates the confirmation. Apply the same check to notification entry, reconnects, and future steering. Keep local sends at one tap.

Compare [Composer.tsx](../../src/Composer.tsx) and [useHermes.ts](../../src/useHermes.ts) with Rune's `src/chat_source.rs` and `src/app/composer.rs`.

## 3. Render the whole exchange consistently

The APK rendered assistant headings, bold, italics, inline code, link styling, and fenced code with **Copy code**. Streaming headings and emphasis also worked. The gaps were visible in the same conversation.

| What broke | Cause in Mobile | Proposed phone behavior |
| --- | --- | --- |
| A prompt showed literal asterisks and backticks. A preview began with `##`. | User bubbles and list previews bypass the renderer. | Use compact Markdown in user bubbles and a single line of readable text in previews. Preserve source when copying a message. |
| Tables showed pipes and separators during streaming and after loading history. | The block renderer falls back to raw text for table tokens. | Render cells with a distinct header. Let wide tables scroll sideways within the reply. Offer a full-screen view for dense results. |
| Task markers and labels landed on separate lines. | List items join child blocks with paragraph gaps. | Keep the checkbox beside the first line, indent nested items, and preserve ordered numbering. Treat checkboxes as read-only. |
| Code blended into prose. | Most blocks share one selectable text container. Copy actions collect below the reply. | Give each fence a code panel with its language, its own copy action, and horizontal scrolling. Keep inline code compact. |
| An image became `[Chart]`. A PDF appeared as a Windows path. | Markdown images reduce to labels. The transcript lacks Rune's file cards. | Use a thumbnail or file card with an explicit unavailable state. Open or share only files the gateway authorizes. Keep example paths inside code literal. |
| A job completion looked like my own message. | The projector accepts ordinary user roles after checking only hidden and internal kinds. | Separate process and delegation reports from human prompts. Skip model-only rows. Preserve steering labels and collapsible context summaries when supplied. |

Use one block renderer for saved and streaming messages. Retain native text selection, full-message copy, and accessible links. Show a useful error if a link fails. Keep incomplete fences readable while streaming. Reuse finished blocks so a long response does not require parsing its entire history on every update.

Relevant files include [Markdown.tsx](../../src/Markdown.tsx), [Transcript.tsx](../../src/Transcript.tsx), [transcriptRows.ts](../../src/transcriptRows.ts), and [ChatScreen.tsx](../../src/ChatScreen.tsx). Rune uses `src/transcript.rs`, `src/ui/deliveries.rs`, and the timeline in `vendor/session-view/src`.

## 4. Find your place in a long conversation

Rune searches rendered prompt and answer text, highlights matches, and steps through them in either direction. Its message rail previews the prompt and answer for each turn. Mobile searches conversation titles and IDs. Inside a chat, it offers **Show earlier messages** and **Jump to latest**.

Put **Find in chat** and **Jump to turn** in the header menu. Find needs a match count and previous and next buttons above the keyboard. A turn picker can show the prompt and a short answer excerpt in a bottom sheet. Returning from a match should restore the previous position. Keep new replies from pulling the reader away while searching.

The 1,000-row fixture opened at the latest reply. That proves the basic path works. It gives no measure of memory use on a real phone. Mobile requests a 60-row preview, then resumes with a full snapshot. It transforms all returned messages and mounts the last 60 visible rows. Each tap adds 60 more to a scroll view. Showing more rows does not request an older page from Hermes.

Use a virtualized list with stable row IDs and preserve the top visible row when older content arrives. Evaluate `session.resume` with `omit_messages` and `session.transcript` with latest-first pagination, `next_cursor`, and `reset`. Verify attachment and pending-message behavior before switching. Search needs to reach earlier pages or state how much history it covers. The gateway can limit history after a conversation rotates.

See [threadController.ts](../../src/threadController.ts), [Transcript.tsx](../../src/Transcript.tsx), and Rune's `src/find.rs` and `src/ui/messages.rs`.

## 5. What else belongs on the phone

| Area | Comparison | Recommendation |
| --- | --- | --- |
| Starting and resuming chats | Both support new chats, cached previews, resume, replay, and switching conversations. Rune also reads the local profile. | Keep Mobile's network-aware reconnect and preview. Clearly distinguish an offline preview from an attached chat. |
| Running turns | Both stop a response. Rune can send a text correction mid-run. Mobile replaces Send with Stop. | Add **Steer** when text is present and the generation is known. Keep **Stop** separate. Preserve attachments for the next regular send. Never resend a failed steer as a new turn. |
| Model and effort | Both have model search, provider choices, reasoning levels, speed options, and model confirmation. | Keep the mobile picker. Show queued changes and the effective effort. Test a desktop change while the phone has the picker open. |
| Context usage | Rune shows used, remaining, and estimated context and can request a breakdown. Mobile knows model limits but lacks a live meter. | Put a small percent beside the model when usage is known. Tap for used and remaining tokens. Hide unknown values. |
| Live work and failures | Rune tracks tools, activity, and errors. Mobile shows one live tool name and a folded history summary. Its event reducer misses standalone `error` frames. | Keep **Worked for...** collapsed. Expand to show tool status, elapsed time, available output, and failures. Reconcile final output after reconnect. Prioritize errors over animations. |
| Child chats | Rune lists subagents, status, and goals. It reads a child's transcript in the parent context. Mobile excludes children from the main list and has no child view. | Add a **Tasks** sheet with a running count and read-only child chats. Check gateway support. Rune also discovers historical children locally. |
| Background processes | Rune lists running processes and confirms termination. Mobile only stops the main turn. | Show processes in **Tasks**. Add a separate confirmed stop action only for a named process belonging to this chat. Pause polling when hidden. |
| Approvals and questions | Both handle approvals. Rune can offer permanent approval. Mobile checks target details, supports simple clarifications, and refers unsupported questions to Desktop. | Keep the phone's limited choices. Make pending requests reachable above the keyboard even while scrolled up. Add multiple selection when the protocol supports it. |
| Drafts and uploads | Both retain per-chat drafts and accept images and files. Mobile adds camera capture and persists staged attachments. | Keep drafts device-local. Surface a saved new-chat draft in the list as Rune does. Keep the warning for an unconfirmed send. |
| Returned media | Rune recovers user images and recognizes local file deliveries. Mobile can send photos but loses rich history. | Start with sent-image previews and delivered file names. Add zoom, save, and share after verifying authenticated media access through both transports. |
| Alerts | Rune has a taskbar count and Windows completion toasts. Mobile offers private reply, failure, approval, and question alerts for watched chats. | Keep tap-to-open and hidden message content. Refresh shared state on foreground. An alert can be missed when the app is stopped or disconnected. |
| Browser, notes, and Vault | Rune has tabs, page annotations, local file preview, developer tools, and Vault login filling. Mobile opens web links externally. | Keep the system browser. Consider Android **Share to Hermes** for a URL, selection, or screenshot and a note. Leave PC browser control and Vault filling on desktop. |
| Layout and navigation | Rune uses a sidebar, keyboard shortcuts, hover previews, and a dark palette. Mobile already shares the dark colors and follows the system theme. | Keep native back gestures, light mode, keyboard-aware scrolling, and haptics. Use labeled menus for long-press actions. Test large fonts and TalkBack. |
| Setup | Rune attaches to the local gateway. Mobile supports QR pairing, manual VPN access, and device removal through the companion. | Preserve both connection paths. A feature that needs the companion must explain its availability on direct connections. |

The comparison follows the app code in [chatState.ts](../../src/chatState.ts), [ModelPicker.tsx](../../src/ModelPicker.tsx), [draftStore.ts](../../src/draftStore.ts), [alerts.ts](../../src/alerts.ts), and [useGateway.ts](../../src/useGateway.ts). Rune's corresponding entry points are `src/app.rs`, `src/app/composer.rs`, `src/app/models.rs`, `src/app/tasks.rs`, `src/ui/composer.rs`, and `src/ui/browser.rs`.

## Changes worth considering in Rune

1. **Answer simple clarifications in Rune.** Mobile supports choices and typed answers. Rune directs non-approval requests to Hermes Desktop. This would remove a reason to switch apps mid-task.
2. **Keep unread until the reply is visible.** Mobile's focus and scroll checks are a better starting point than clearing on selection. Apply the same rule to both clients, including failed opens and explicit manual unread.
3. **Keep staged attachments after restart.** Rune saves draft text to `rune-drafts.db`. Mobile persists the attachment list and files and warns if one goes missing. Give pasted images the same recovery in Rune.
4. **Offer private, actionable notifications.** Allow title-free Windows toasts and alerts for approval or clarification. Borrow Mobile's check for a visible command, path, or host before offering permission.
5. **Offer optional list previews.** A second line with the draft or latest reply and a running filter helps distinguish similarly titled chats. Keep Rune's compact single-line view available.

## Checks before accepting the changes

| Scenario | Passing result |
| --- | --- |
| Upgrade with old local dots and unsent files | The shared list wins without writing old dots to Hermes. Drafts and files survive. |
| Read, manually mark unread, and pin from each client | Both clients converge after refresh. Check a chat beyond page one, a live-only chat, and a compressed chat with a distinct ID. |
| Receive a reply while scrolled up, offline, or switching chats | The unseen reply retains its dot. A stale write or a failed resume cannot erase it. A manual unread survives foreground refresh. |
| Send to local, Discord, and unknown sources | Only local sends bypass review. Cancel sends nothing and uploads nothing. A source change forces a fresh review. |
| Stream, finish, and reopen the same formatted message | Headings, nested lists, checkboxes, tables, quotes, links, and multiple fences remain readable. Code copies exactly. Test dark mode and a narrow screen. |
| Search a large chat during a run | Earlier matches are reachable. Paging, rotation of the conversation ID, and new deltas preserve the reading position. Internal reports never appear as human prompts. |
| Switch devices mid-task | A new user prompt, model change, pending request, failure, and completion each appear once. Steering targets only the intended run. |

## Evidence and limits

Mobile was at `ff2034d`. The Android 1.0.0 APK, version code 8, matched the checksum in `dist/SHA256SUMS.txt`. The test used an isolated Android 13 emulator and a local WebSocket simulator. The screenshots contain only test data.

The Rune review used the local working tree based on `c1b0f54`, including pending transcript and timeline edits. It covered the app's wired features, not every option in its vendored libraries. The read-state check used Rune's SQL against the local profile in read-only mode and returned aggregate counts only.

The installed Hermes Agent source was at `3158e0779a`. The main contract references are `gateway/session_listing.py`, `gateway/session_picker_fields.py`, `tui_gateway/contracts/canonical_sessions.py`, `tui_gateway/contracts/canonical_stored_reads.py`, `hermes_cli/web_routers/sessions.py`, and `persistence/sqlite/authority/_mutation.py`.

`npm test` passed all 53 tests. `npm run typecheck` and `go test ./...` in `companion` passed. The existing tests protect the current local badge rules. They do not establish cross-device agreement or visually test Markdown.

No live conversation was opened or changed for the audit. The installed phone's exact build and local markers, the HTTP route through a paired connection, and end-to-end sync between two live clients remain unverified.
