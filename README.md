# lofig — Banking API

A banking service with customer login, account setup, and card issuing. Cards
are issued through **pluggable external providers** (Stripe Issuing, Marqeta,
or a built-in mock), while **all customer data lives in our own database** —
the provider only holds the PCI-sensitive card material and we store opaque
references to it.

## Requirements

- Node.js >= 22.5 (uses the built-in `node:sqlite` module)

## Getting started

```bash
npm install
npm start          # http://localhost:3000, SQLite file lofig.db
npm test           # end-to-end API tests (in-memory DB, mock provider)
```

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./lofig.db` | SQLite database file (`:memory:` for tests) |
| `CARD_PROVIDER` | `mock` | Which card provider to use: `mock`, `stripe`, `marqeta` |
| `STRIPE_API_KEY` | — | Required when `CARD_PROVIDER=stripe` |
| `MARQETA_BASE_URL` | sandbox | Marqeta API base URL |
| `MARQETA_APP_TOKEN` / `MARQETA_ADMIN_TOKEN` | — | Required when `CARD_PROVIDER=marqeta` |
| `MARQETA_CARD_PRODUCT_TOKEN` | — | Marqeta card product used for issuing |

## How customer data is handled

- Customers, accounts, cards, and transactions are stored in **our** SQLite
  database (`src/db.js`) — the single source of truth, independent of which
  provider issues the cards.
- `provider_customers` maps each customer to their ID at each provider, so we
  can enroll customers lazily and switch providers without losing data.
- We **never** store PANs, CVVs, or other PCI-scope card secrets. Card rows
  hold only display metadata (brand, last4, expiry) and the provider's opaque
  card token.
- Passwords are hashed with scrypt; sessions are random bearer tokens stored
  hashed with a 24h TTL. Login uses a uniform error for unknown email vs.
  wrong password and locks the account for 15 minutes after 5 failures.

## API

All routes are JSON. Authenticated routes need `Authorization: Bearer <token>`.

### Auth

| Route | Description |
| --- | --- |
| `POST /api/auth/register` | `{email, password, fullName, phone?, address?}` → customer + session token |
| `POST /api/auth/login` | `{email, password}` → session token |
| `POST /api/auth/logout` | Invalidate the current token |
| `GET /api/auth/me` | Current customer profile |

### Accounts

| Route | Description |
| --- | --- |
| `POST /api/accounts` | `{type: "checking"\|"savings", currency?}` — open an account |
| `GET /api/accounts` | List my accounts |
| `GET /api/accounts/:id` | Account detail |
| `GET /api/accounts/:id/transactions` | Ledger history |
| `POST /api/accounts/:id/deposit` | `{amountCents}` |
| `POST /api/accounts/:id/withdraw` | `{amountCents}` — rejects overdrafts |

### Cards

| Route | Description |
| --- | --- |
| `POST /api/cards/apply` | `{accountId, cardType: "debit"\|"credit"}` — issue via the configured provider |
| `GET /api/cards` | List my cards |
| `POST /api/cards/:id/activate` | Activate an approved card |
| `POST /api/cards/:id/freeze` | `{frozen?: boolean}` — freeze/unfreeze |
| `POST /api/cards/:id/purchase` | `{amountCents, merchant?}` — authorize with provider, debit the account |

### Example

```bash
TOKEN=$(curl -s -X POST localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"a@b.com","password":"password123","fullName":"Ada Lovelace"}' | jq -r .token)

curl -s -X POST localhost:3000/api/accounts \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"type":"checking"}'
```

## Project layout

```
server.js               entry point
src/app.js              express app wiring
src/db.js               sqlite connection + schema
src/auth.js             password hashing, sessions, auth middleware
src/routes/             auth, accounts, cards endpoints
src/providers/          provider abstraction: mock, stripe, marqeta
test/api.test.js        end-to-end API tests (node:test)
```
