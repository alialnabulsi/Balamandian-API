# Expo demo reservation API

The expo page at `https://balamandian.vercel.app` calls Balamandian-API over HTTPS.
The Android app uses its existing login endpoint. SIS remains the password
verifier. The reservation pool contains only synthetic, already verified and
active Balamandian accounts.

## Requests and responses

Base path `/api/v1/demo`. Send
`Authorization: Bearer demo_<64 lowercase hex characters>`. Generate the 32
random bytes in the browser, persist the token for that website origin and use
the same token for every request. The API retains only its SHA-256 digest.
The POST has an empty body. Browser preflights return `204` for the configured
origin. Responses include `Cache-Control: no-store`.

| Request            | Success                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /reserve`    | `200` with the existing live or used reservation, or a fresh five-minute reservation. A retry preserves the original deadline.                |
| `GET /reservation` | `200` with the visitor’s latest state. This endpoint never allocates an account.                                                              |
| `GET /download`    | `200` with `{ "data": { "url": "<HTTPS R2 URL>", "expiresIn": 60 } }`. The actual TTL is up to 60 seconds. Request a fresh URL when retrying. |

A successful reserve or status response has the following structure.

```json
{
  "data": {
    "status": "reserved",
    "serverTime": "2026-12-02T09:00:01.000Z",
    "reservedAt": "2026-12-02T09:00:00.000Z",
    "expiresAt": "2026-12-02T09:05:00.000Z",
    "usedAt": null,
    "remainingMs": 299000,
    "credentials": { "sisId": "EXPO001", "password": "fictional-example" }
  }
}
```

`status` is `none`, `reserved`, `expired` or `used`. A `none` result has
null reservation timestamps. Only `used` includes a non-null `usedAt`.
`remainingMs` is zero for all states other than `reserved`. `credentials` is
null for `none` and `expired`. Signing is authorized for a live reservation or
its activated visitor. For a live reservation, the link TTL is bounded by its
remaining time at whole-second resolution. R2 URLs are temporary bearer URLs.

Errors use `{ "error": { "code": "...", "message": "..." } }`.

| Status | Code                        | Meaning                                             |
| ------ | --------------------------- | --------------------------------------------------- |
| 401    | `DEMO_VISITOR_REQUIRED`     | Visitor token missing or malformed                  |
| 403    | `DEMO_ORIGIN_FORBIDDEN`     | Browser origin outside the configured site          |
| 403    | `DEMO_RESERVATION_REQUIRED` | Download requested before reservation               |
| 409    | `DEMO_POOL_EMPTY`           | No account available for allocation                 |
| 410    | `DEMO_RESERVATION_EXPIRED`  | Download authorization expired                      |
| 429    | `RATE_LIMITED`              | Wait for the number of seconds in `Retry-After`     |
| 503    | `DEMO_UNAVAILABLE`          | Feature disabled or service temporarily unavailable |
| 503    | `DEMO_APK_UNAVAILABLE`      | Private APK missing or R2 operation failed          |

The existing single-instance rate limiter allows 900 demo requests per IP per
minute, with separate caps of 60 reserves and 100 download URL requests per IP
per minute. Preflights have no access to the pool. Keep the existing Render
trusted ingress setting and exclude authorization headers, response bodies, and
signed URL query strings from request capture and analytics. CORS restricts
browser reads. The visitor bearer and rate limits apply to direct API clients
as well.

## Database and login

Migration `0025_demo_reservations.sql` creates an empty `demo_account` pool and
`demo_reservation` history. A pool account is available when it has no unreleased
reservation. A live reservation is usable strictly before its PostgreSQL
deadline. The next new allocation releases expired rows and appends their
accounts to the end of the sequence-backed FIFO queue in expiry order.
PostgreSQL serializes allocation and constrains each account and visitor to one
unreleased row. A used row stays unreleased permanently.

The existing login flow still verifies the password with SIS. For demo users
it locks the reservation and checks PostgreSQL time before consuming it.
Consumption and session creation commit together. Available and expired accounts
return `403 DEMO_RESERVATION_REQUIRED`. Used demo accounts can log in again.
Previously disclosed credentials can work when their account is reserved again
or has been used. Use synthetic identities exclusively.

The existing login rate limits also apply to demo logins. For a shared expo
network, verify expected throughput against the documented 20 combined login
and registration requests per source IP per 15 minutes. Visitors can use
cellular or an expo network with sufficient egress capacity. [Authentication errors and rate limits](authentication.md#errors-and-limits)

## Rollout and provisioning handoff

1. Keep `DEMO_ENABLED=false` in Render. After approving the rollout, apply
   migration `0025` with the application database owner using the existing
   `npm run db:migrate` workflow. Apply
   [`database/roles/production-runtime.sql`](../database/roles/production-runtime.sql)
   with the owner afterward. This creates an empty pool and grants the existing
   runtime role only the access it needs.
2. Generate an independent 32-byte key with
   `node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('hex'))"`.
   Save it privately as `DEMO_CREDENTIALS_KEY` in Render and make the same key
   available to the separate authorized seeding process. Keep an operational
   backup of this key alongside the database recovery plan.
3. Prepare a release-signed Android APK built with the intended HTTPS
   `API_BASE_URL` (for the current production configuration,
   `https://balamandian-api.onrender.com`). Verify its signature and install it
   on an Android test device. Upload it to the existing private R2 bucket under
   a versioned key such as `demo/balamandian-expo-v1.apk`. Set the R2 object’s
   `Content-Type` to `application/vnd.android.package-archive`,
   `Content-Disposition` to `attachment; filename="balamandian-expo.apk"`,
   and `Cache-Control` to `private, no-store`. Set `DEMO_APK_OBJECT_KEY` to
   that exact key. Keep the existing `R2_ACCOUNT_ID`, `R2_BUCKET`,
   `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` bindings on Render.
   [Flutter Android release signing](https://docs.flutter.dev/deployment/android)
4. Set `DEMO_WEBSITE_ORIGIN=https://balamandian.vercel.app` in Render, or use
   that default. Set Vercel’s public build variable `DEMO_API_ORIGIN` to the
   same Render HTTPS origin used by the APK, without a trailing slash. Build
   the website using its checked-in Vercel configuration. Use matching,
   separately configured origins and resources for staging.
5. The separate seeding task creates synthetic SIS accounts with the intended
   passwords, then verified, active application accounts using their canonical
   SIS IDs. For each app user, call
   `encryptDemoPassword(Buffer.from(DEMO_CREDENTIALS_KEY, 'hex'), userId, password)`
   from the compiled `dist/modules/demo/demo.security.js` and insert
   `(user_id, encrypted_password)` into `public.demo_account` through the
   database owner. Use the UUID exactly as returned by PostgreSQL. Insert in
   intended FIFO order and let the queue sequence supply the position. Keep
   passwords in memory during provisioning and avoid logging them. The SIS
   password hash is still created by the existing SIS provisioning mechanism.
6. After seeding, set `DEMO_ENABLED=true` in Render and restart the API through
   the normal configuration deployment. Check one synthetic account end to
   end by scanning the website QR, reserving, downloading, installing, and
   logging in. That smoke login permanently consumes one pool account. Keep
   the QR pointed at the website homepage across APK versions.

After the expo, set `DEMO_ENABLED=false` and restart the API. The public demo
endpoints return `503`, demo logins are rejected, and previously issued demo
sessions no longer authenticate. Normal accounts continue to use the same
login and session flow. Already issued R2 links expire within 60 seconds. Keep
demo users enrolled in the pool so the flag continues to gate their access.
For permanent retirement, disable the synthetic identities and application
accounts through the existing account controls.

Implementation references.
[PostgreSQL locking](https://www.postgresql.org/docs/18/explicit-locking.html) ·
[PostgreSQL clock functions](https://www.postgresql.org/docs/18/functions-datetime.html) ·
[Node.js authenticated encryption](https://nodejs.org/docs/latest-v24.x/api/crypto.html) ·
[R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)
