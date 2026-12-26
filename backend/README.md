# Chime backend

- Use Node.js 22 or later and MongoDB with transaction support. From `backend`, run `npm ci` and `npm run dev` for development. The watcher rebuilds TypeScript before restarting Node.
- For deployment, run `npm ci` and `npm run build` in the build environment. Deploy `dist/` with `package.json`, `package-lock.json` and the production dependencies installed with `npm ci --omit=dev`. Start with `npm start` from the backend package directory. Keep this directory as the working directory for the server and scheduled commands.
- Point liveness checks at `GET /health/live` and readiness checks at `GET /health/ready`. The ready endpoint checks the database with a bounded timeout. Allow at least 10 seconds for shutdown after `SIGTERM`.
- Deploy the frontend and backend together for the Socket.IO `chat-ready` event and sequenced message history. Stop old backend writers before enabling the new versions so all new messages receive a sequence.
- Run `npm run type-check` for a compile-only check and `npm test` to build and test the emitted code. Set `CHIME_TEST_MONGO_PORT` to a local MongoDB replica-set port for integration coverage. CI starts an isolated replica set and tests its existing build with `npm run test:compiled`.
- Use `#app/...` for backend application imports. TypeScript resolves those imports to source files and Node resolves them to the compiled paths in `package.json`. Relative imports between test modules use the emitted `.js` suffix.
- For the migration and rollout checklist, see [TYPESCRIPT-MIGRATION.md](./TYPESCRIPT-MIGRATION.md).

## Backend modules

- Add feature code under `src/modules/<feature>`. Keep routes, controllers, services, Mongoose models and DTOs in the feature that owns them. A small module such as [feed](./src/modules/feed) handles its HTTP endpoints directly in the route file.
- Place request schemas and response contracts in each feature's `dto/` directory, using the `*.dto.ts` suffix. Derive input types with `z.output` where services consume parsed data. See the [voice call history DTO](./src/modules/voice/dto/call-history.dto.ts).
- Keep shared identifiers, pagination and HTTP errors in `src/shared`. Mount routes in `server.ts`, and import only the specific schema, service or handler a module needs.

## Authorization

- CASL policies live with the conversation, message, feed and session modules. The authorization module builds an ability for the current actor and converts database resources into explicit subjects. Missing account roles behave as members, and legacy group ownership falls back to the creator.
- Membership and ownership filters restrict database queries before pagination. Services check protected actions independently of their REST routes. Report queue access loads the current moderator role, while message delivery checks current membership and friendship in its transaction. Workers use the same send access service as HTTP sends.
- `GET /api/users/me` includes `user.permissions.reviewReports`. `GET /api/conversations/:conversationId/permissions` returns `permissions` with send, schedule, group and channel capabilities for that account. Both responses use `Cache-Control: no-store`. The frontend refreshes conversation capabilities after group changes, reconnection and denied operations.
- The permission matrix covers group ownership, private channel membership, message authorship, moderator review, owned device sessions and schedules, and friends-only feed access. Role and membership changes remain in MongoDB. Deploy the updated backend before the frontend.

## Incremental conversation synchronization

- `GET /api/conversations/:conversationId/sync?cursor=<cursor>` returns a snapshot on the first request, then pages of changes after the saved cursor. Each conversation has a transactionally allocated sequence for new messages, edits, deletion tombstones, receipts, read state and membership changes. Cursors belong to one conversation.
- The journal retains seven days of changes. An expired, incomplete or ahead-of-server cursor causes a bounded replacement snapshot. A snapshot captures its checkpoint before reading history so concurrent writes are replayed on the next request. Sync responses always check current access and use `Cache-Control: no-store`.
- IndexedDB stores each checkpoint and its message window in one transaction, partitioned by account. It retains up to ten conversations and the newest 200 messages per conversation. Older history remains available through normal pagination. Sign-out clears the account's offline history.
- Reconnect reconciles cached conversations, including inactive channels. Live events trigger debounced catch-up, and a visible active conversation is checked every 20 seconds and on returning to the tab. Parent directory changes also revalidate cached child channels. Permission revocation removes cached data. Online cache restoration waits for a server access check. Offline history reflects the last authorized checkpoint until the device can reconnect.
- A failed cache write leaves the previous checkpoint intact, allowing replay on reload. Conditional writes protect against stale pagination and older responses from other tabs. IndexedDB capacity and browser storage eviction can limit offline availability.
- Deploy all journal-aware backend writers before the frontend. Pending outbox and scheduled message workers also produce journal entries through the shared message creation path.

## Bidirectional message history

- `GET /api/conversations/:conversationId/messages?cursor=<messageId>&direction=older|newer&limit=50` uses an exclusive anchor in the same conversation. `older` remains the default. `newer` requires a cursor. Both directions return chronological `messages` and a `nextCursor` for that direction, or null when exhausted.
- Context responses also include `olderCursor` and `newerCursor` so a search result or reply can be explored in both directions. Each query has a bounded page size and message-read timeout, and checks membership again before responding. Sequence ordering preserves the existing legacy-message boundary.
- The frontend virtualizes variable-height rows and keeps at most 500 loaded messages per conversation window. Evicted edges become cursors so scrolling back can reload them. A window away from the live tail does not append across an unloaded gap. Reconnect deltas update known history rows, while a replacement snapshot discards the outdated window. IndexedDB remains a separate cache of up to 200 recent messages.

## Message acknowledgements

- A saved message is shown as Sent. Delivered means at least one recipient device acknowledged that exact message. Read means a recipient acknowledged viewing the message. Group tooltips show distinct recipient account counts. Each browser login session identifies a device, so its tabs share acknowledgement records.
- Clients acknowledge up to 100 exact IDs through `POST /api/conversations/:conversationId/receipts`, with `deliveredIds` and `readIds`. The server derives the account and session from authentication, validates membership and message ownership by conversation, and keeps timestamps monotonic. Reading implies delivery.
- Per-device receipts and their cross-instance `message-receipts` event commit together in MongoDB. The UI batches acknowledgements, retries temporary failures, merges status monotonically and reloads durable summaries from message history after reconnect. Device identifiers stay on the server.
- A read is submitted after the message is visible in a focused foreground tab. Receiving background messages acknowledges delivery. Existing `seenBy` remains available for the latest message and unread counters. Deploy every backend instance before the updated frontend.

## Device sessions

- `GET /api/auth/sessions?before=<cursor>` lists up to 20 active browser sessions for the signed-in account. `DELETE /api/auth/sessions/:sessionId` revokes another session and is safe to retry. Use sign-out for the current session.
- The device label comes from the browser's user-agent at sign-in. The verification time records sign-in or the last successful refresh. Existing sessions may show an unknown browser and acquire a session-bound access token on refresh.
- Session deletion blocks subsequent authenticated requests and future push eligibility. A session-specific Socket.IO room disconnects its tabs across instances. Each instance also checks its local session rooms every 15 seconds to recover missed disconnects and enforce session expiry. Deploy the updated backend on every instance before exposing the controls in the frontend.

## Running multiple backend instances

- Point every instance at the same MongoDB database and JWT signing secret. The Socket.IO MongoDB adapter uses a Change Stream on `socket_events`, with a ten-minute TTL for transport events. The frontend uses WebSocket transport. Configure the load balancer to forward WebSocket upgrades, and use sticky sessions if a client enables HTTP long-polling. HTTP auth and upload rate limits are per instance. [Socket.IO MongoDB adapter](https://socket.io/docs/v4/mongo-adapter/)
- A message, its conversation update, and its `messageoutboxes` entry commit together. A worker moves a batch of entries into the adapter collection in a second MongoDB transaction. If an instance stops before that transaction commits, another instance can dispatch the same pending entries. Pending entries have no TTL. Monitor pending outbox count and dispatch errors when operating the service.
- Socket.IO delivery is transient at the client. On reconnect, clients wait for their user room and reload missing history from MongoDB, merging by message ID. Per-conversation message sequences determine the order across instances. Legacy messages keep their previous order ahead of sequenced messages. Presence is reconciled across instances every 15 seconds while there are local clients.
- With `CHIME_TEST_MONGO_PORT` set, `npm test` automatically starts two isolated backend processes, stops one after a burst of concurrent sends, and checks live delivery, duplicate retries and history recovery. The transaction suite also forces a failure after writing the socket batch to exercise outbox rollback.

## S3 attachments

Set `AWS_REGION` and `S3_ATTACHMENTS_BUCKET` on the backend. The AWS SDK uses its default credential provider chain. Use an IAM role in production and an AWS profile for local development. Text messages work without S3 configuration.

- Use a dedicated private S3 bucket with Block Public Access, Bucket owner enforced and default SSE-S3 encryption. Use an unversioned bucket for this cleanup command. Give the backend role `s3:PutObject` and `s3:GetObject` on `arn:aws:s3:::YOUR_BUCKET/attachments/*`. The cleanup identity also needs `s3:DeleteObject` on that prefix.
- Configure bucket CORS with the exact frontend origins. For example, for local Vite development use `[{"AllowedOrigins":["http://localhost:5173"],"AllowedMethods":["POST"],"AllowedHeaders":["content-type"]}]`. Include the deployed frontend origin for production. [AWS S3 CORS](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html)
- Each message accepts one attachment up to 10 MiB. Supported extensions are JPG, PNG, WebP, GIF, PDF, TXT and ZIP. The browser POSTs directly to S3 with a five-minute policy that binds the object key, file size, declared MIME type and SHA-256 checksum. The API verifies S3 metadata before committing the message. The API checks current conversation membership before issuing a 60-second download or image preview URL. Anyone who already has that URL can use it until it expires. [Amazon S3 POST policy](https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sigv4-HTTPPOSTConstructPolicy.html)
- Schedule `npm run attachments:cleanup` hourly with the backend environment. Each run removes up to 500 expired unused uploads and up to 500 attachments from deleted messages after a one-hour grace period. Deleted messages stop issuing new download URLs immediately. Retain files referenced by active messages when configuring bucket lifecycle rules.

## Message actions

- Replies reference a message within the same conversation. History and realtime events resolve the original preview from the current message, including a deletion notice when the original was removed.
- Only the sender may edit or delete a message while they are a member of its conversation. PATCH and DELETE requests include the last known message revision. A stale edit that would overwrite newer text returns HTTP 409. Deletion preserves the message ID and order while clearing text and attachment access for everyone.

## Message moderation

- Grant an existing account access from `backend` with `npm run moderation:role -- <username> moderator`. Use `member` to revoke it. Review APIs read the account role from MongoDB on each request.
- A conversation member can report another member's message once. The case stores the reason, optional details, and the reported text and revision. Attachment presence is recorded without storing its URL or storage key. Only moderators can read the case and its evidence. Report evidence and decisions remain available after message deletion for review.
- A moderator can dismiss a case or remove its message. The decision records the moderator, time, action, and note. A removal writes the normal deletion marker and realtime event in the same transaction as the decision. Use the S3 cleanup task for attachments scheduled for removal.

## Friends feed

- The feed uses cursor pagination and includes text posts by the signed-in account and its accepted friends. The post and comment endpoints recheck current friendship. Viewers do not see comments from accounts they have blocked or that have blocked them.
- Sharing sends a post ID through the existing chat outbox. A chat bubble shows a generic link. Opening it uses the same authorization as opening any post. Unfriending, blocking, or deleting the post can make an existing link unavailable.
- Authors can delete their own posts. Deletion clears the post text and hides its comments. The remaining record preserves request deduplication and leaves existing chat references intact.

## Browser notifications

- To enable Web Push, run `npm exec -- web-push generate-vapid-keys` from `backend`. Set `WEB_PUSH_SUBJECT` to a `mailto:` contact and set `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY` on every backend instance. Keep the private key server-side and keep the key pair stable across deployments. Leaving these options unset disables push. [Web Push library](https://github.com/web-push-libs/web-push)
- Serve the frontend over HTTPS and make sure the frontend origin serves `push-worker.js`. Enable notifications from the account menu. Group chats can insert an `@username` mention from the composer. The bell in the chat header mutes both unread and mention notifications for that conversation. [Push API subscription](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe)
- Every newly published message can queue one delivery per subscribed device. Regular notifications require the recipient to be offline across the Socket.IO cluster. Mentions can notify online users if the message is still unread. The service checks membership, mute settings, the read sequence and the active device session before delivery. Lock-screen notifications contain a generic prompt and open the conversation in Chime.
- The worker retries temporary provider failures and removes subscriptions when the provider returns HTTP 404 or 410. Deliveries expire after one hour. A stable push topic and notification tag reduce duplicate notifications if a provider response is lost and the request is retried.

## Group discussion channels

- The existing group conversation is shown as **General**. Its ID and message history stay in place. The owner can add up to 20 topic channels per group, rename them and edit the members of private channels.
- Group channels follow the parent group's membership. Private channels admit selected group members and the current owner. Newly admitted members can read that channel's history. Ownership transfer grants the new owner access to private channels. Leaving or being removed from the group revokes access to all of its channels.
- Each channel is a child conversation with its own messages, cursor, search, unread counts and notification setting. Membership changes update the parent and affected children in the same MongoDB transaction. Realtime delivery rechecks recipients against current membership when publishing queued messages.
- Use `GET /api/conversations/:groupId/channels/search?q=<phrase>` to search General and the channels the caller can read in that group. The endpoint supports `senderId`, inclusive UTC `from`, exclusive UTC `until`, `hasAttachment=true` and `cursor`. It returns 20 messages per page in timestamp and message ID order. Searches use the existing content text index and recheck channel membership before returning snippets.
- Use `GET|POST /api/conversations/:groupId/channels` to list or create channels, and `PATCH /api/conversations/:groupId/channels/:channelId` for `rename` or `set-members`. Once selected, a channel uses the ordinary conversation and message endpoints with its own conversation ID. Production needs the MongoDB replica set or sharded cluster already required by Chime.
- Finish updating every backend instance before enabling channel traffic. Once channels exist, keep the channel-aware membership writer in service so future group membership changes also update channels.

## Scheduled messages

- Use the calendar button in a conversation to schedule a text message or text reply. Chime stores the selected instant in UTC. A schedule can be set up to 30 days ahead and sends once a backend worker is available. Attachment drafts can use the regular send flow.
- Use `POST /api/conversations/:conversationId/scheduled-messages` with `content`, `sendAt`, `clientRequestId` and optional `replyToId`. Reuse the same request ID for a retry of the same text, reply and time. `GET` supports `view=pending|history` and a `cursor`. `DELETE /api/conversations/:conversationId/scheduled-messages/:scheduleId` cancels a pending schedule. The sender owns its schedule.
- All backend instances can process due schedules. MongoDB commits the schedule, message, conversation counters and outbox entry in one transaction. Delivery rechecks access and the reply target. Temporary failures back off and become visible in history if all attempts fail. The worker polls every second while idle and resumes pending schedules after downtime.
- Completed schedules remain in history for about 30 days. Sent and cancelled jobs discard their text. Failed jobs retain it during the history window so the sender can recover it.

## Voice calls

- Open a direct conversation between accepted friends and select the phone button. Live calls require an open, connected Chime tab on both sides. The browser requires microphone permission and a secure context such as HTTPS or localhost. [Microphone access](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
- Set `VOICE_STUN_URLS` to a comma-separated list of STUN endpoints. For users behind restrictive NAT or firewalls, provision coturn and configure `VOICE_TURN_URLS` and `VOICE_TURN_SECRET` identically on each Chime backend. Enable coturn's shared-secret authentication and set its `static-auth-secret` to the same secret. Chime issues time-limited client credentials. Keep the shared secret on the servers. Test from two networks before deployment. [coturn configuration](https://github.com/coturn/coturn/blob/master/README.turnserver)
- Socket.IO carries call control, SDP, and ICE between the selected tabs. WebRTC sends audio directly between peers or via TURN when a relay is needed. MongoDB reserves one call per account across instances. Reservations expire when a browser stops renewing its lease. [WebRTC signaling](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling)
- The history button in a direct conversation opens the latest calls and offers redial. Either participant can see direction, result and timing for 90 days. Call records contain timing and participants. Audio stays in the media connection.
- An unanswered call becomes missed after 30 seconds. A valid attempt to a friend who is offline becomes missed immediately. A decline or a cancellation before timeout remains a separate result. Each backend can process expired calls, and MongoDB allows only one instance to finalize a reservation and publish its result.
- When Web Push is enabled, the backend queues a generic missed-call notification for the recipient. Delivery checks the current friendship, conversation mute setting, device session and whether the recipient has opened that part of history. Repeated missed calls from the same caller in the same chat within one minute are grouped for push delivery. The notification opens the chat's call history.
- Deploy the frontend and all voice-signaling instances together. The new `voicecallrecords` collection starts recording history after deployment. Let active calls drain before switching versions so all remaining call traffic uses the same reservation collection.
