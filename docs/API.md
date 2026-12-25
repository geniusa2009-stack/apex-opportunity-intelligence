# API

Base `http://127.0.0.1:4817`. JSON. Sign in first; every non-GET needs `content-type: application/json` and the `x-csrf` value returned by login.

| Method and path | Body or query |
|---|---|
| GET `/api/session` | |
| POST `/api/setup`, `/api/login` | `password` |
| POST `/api/logout` | |
| GET `/api/events` | server-sent events: changed topics |
| GET `/api/overview`, `/api/system`, `/api/meta`, `/api/audit` | |
| POST `/api/system/backup` | |
| GET, POST `/api/accounts` | `label`, `role` |
| PATCH `/api/accounts/:id` | `label`, `role` |
| POST `/api/accounts/:id/{connect,disconnect,replace,cancel-replace,primary}` | |
| DELETE `/api/accounts/:id` | `confirm: "remove"` |
| GET `/api/accounts/:id/discover`, `/api/contacts` | |
| GET, POST `/api/sources` | `accountId`, `type`, `value`, `name` |
| PATCH, DELETE `/api/sources/:id` | `enabled`, `name`, `keywords`, `languages`, `categories` |
| POST `/api/sources/:id/import` | channels: fetch recent; groups and chats: request older |
| GET `/api/messages`; POST `/api/messages/reprocess` | |
| GET `/api/opportunities` | `state`, `category`, `q`, `source`, `sort` |
| GET, PATCH `/api/opportunities/:id` | editable fields |
| POST `/api/opportunities/:id/{state,verify}` | `state` / `verified` |
| POST `/api/opportunities/bulk` | `ids`, `state` |
| POST `/api/opportunities/merge` | `into`, `from` |
| GET `/api/opportunities/:id/preview` | `lang` |
| GET, POST `/api/destinations` | `accountId`, `type`, `value`, `category`, `language`, `consent`, `consentNote` |
| PATCH, DELETE `/api/destinations/:id` | `enabled`, `category`, `optedOut` |
| POST `/api/publish` | `opportunityId`, `destinationIds`, `body`, `image`, `scheduledAt`, `confirm: true` |
| GET `/api/jobs`; POST `/api/jobs/:id/{pause,resume,cancel,retry}` | `confirmDuplicateRisk` |
| POST `/api/emergency-stop` | `stop` |
| GET, POST `/api/rules`; POST `/api/rules/dry-run`; DELETE `/api/rules/:id` | |
| GET, PATCH `/api/settings` | |
| POST `/api/settings/ai-test` | sends one sample post to the provider |
| POST `/api/opportunities/:id/not-duplicate` | `other` |
| GET `/media/:messageRef` | |

`POST /api/test/message` exists only with `APEX_PROVIDER=fake`.
