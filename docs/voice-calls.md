# Voice calls

Run `npm run db:migrate` and `npm start` with the existing `.env` and port 3000. Flutter uses the existing `dev-config.json`. Migration `0011_voice_calls.sql` adds calling preferences, call history, participant state and a short-lived signaling queue.

Accepted direct chats, private groups and study rooms can call. Official channels are excluded. The server enforces one joined device per account and four joined or invited participants. Participants explicitly accept invitations or choose to join an open room call. Invitations expire after 35 seconds. The API checks current membership, conversation type, block state and device session before signaling. Abandoned participants expire. Call history, compact chat events and missed-call Activity entries are durable. Signals expire after 90 seconds.

WebRTC sends DTLS-SRTP audio in a peer mesh. PostgreSQL stores call records and signaling. The app sends no audio to storage and makes no recordings. TURN relays the encrypted media packets when peers cannot connect directly. Reliable identity depends on the HTTPS signaling service. [WebRTC peer connections](https://webrtc.org/getting-started/peer-connections) · [TURN](https://webrtc.org/getting-started/turn-server)

## Routes

All paths require an app bearer session and use `/api/v1/messaging/calls`.

| Route                         | Purpose                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `PUT /start/:thread/:id`      | Start or join a call. `invite` optionally lists up to three member UUIDs.                         |
| `PUT /:id/state`              | Join, decline, leave, invite, restart, acknowledge connected media or fail.                       |
| `PUT /:id/signals/:operation` | Send a validated audio offer, answer or ICE candidate to a joined peer using both current epochs. |
| `GET /sync`                   | Conditional wait using `call`, `after` and `revision`. Renews the joined device lease.            |
| `GET /:id/ice`                | Short-lived relay credentials for the current joined device.                                      |
| `GET /history/:thread`        | Authorized history with optional `before` pagination.                                             |

Messaging settings accept `calling` with `everyone`, `directs` or `nobody` for incoming invitations. Call duration starts after two participants acknowledge native media connectivity.

## Network and Android

Omit ICE settings for local peer connectivity. For different networks, configure `VOICE_ICE_URLS` with comma-separated STUN and TURN URLs. Point it at an existing coturn-compatible relay configured with `use-auth-secret` and a strong `static-auth-secret`. Set the same secret in the API-only `VOICE_TURN_SECRET`. Allow the relay listener and UDP allocation range and configure the relay's public IP if behind NAT. Use `turns:` and a valid certificate for TLS. The API issues time-limited HMAC credentials. [coturn configuration](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf)

Incoming calls are shown in the foreground. Android plays the device ringtone in normal mode and vibrates in vibrate mode, subject to Do Not Disturb. Outgoing ringback stops when a peer joins. A call started or accepted in the foreground uses an Android microphone foreground service. On Android 12 and later, proximity protection follows the active earpiece route during a connected foreground call. Speaker switching and the device picker use the existing communication audio routing integration.

Background, locked-screen and terminated-app delivery need a registered push transport and actionable Android call notifications. The push should wake the app with an opaque call identifier. Recheck the current invite, participant and session before applying an action. PostgreSQL remains the source for call state and missed-call Activity. [Android CallStyle](https://developer.android.com/develop/ui/compose/notifications/call-style) · [Android microphone foreground services](https://developer.android.com/develop/background-work/services/fgs/service-types#microphone)

For a side-by-side demo build, opt in with `BALAMANDIAN_ISOLATED_VOICE_DEMO=true`. The debug application ID is then `com.example.balamandian.voiceqa`. Use distinct fixture accounts and the existing isolated server on port 3101. Use `adb -s <serial> reverse tcp:3101 tcp:3101` and debug API origin `http://127.0.0.1:3101` on USB-connected devices.
