# TournamentSystem-backend

API for the tournament platform: Node.js + Express. It holds the **tournament rules** and the
data. The frontend (the **TournamentSystem** project) only shows what this API returns.

## Getting started

```bash
npm install
npm run dev        # http://localhost:3000/api (restarts on change)
```

Node 22.18+ runs the `.ts` files directly, with no build step. That is why only erasable syntax
is used (`erasableSyntaxOnly`): no `enum`s and no `namespace`s.

**Everything is saved in PostgreSQL** (`DATABASE_URL`, required): a local one in development,
Supabase or another in production. The tables are created on start (`src/db/migrations.ts`).
In an empty database outside production the server creates the example tournament
(`open-nacional-2026`, 16 players) for the first account of `ACCOUNTS`.

## Configuration (`.env`, see `.env.example`)

| Variable       | Default                 | What                                                        |
| -------------- | ----------------------- | ----------------------------------------------------------- |
| `PORT`         | `3000`                  | Port.                                                       |
| `CORS_ORIGINS` | `http://localhost:5173` | Frontend origins allowed to call the API (comma separated). |
| `DATABASE_URL` | — (required)            | PostgreSQL connection string.                               |

## Data model

Relational (`src/db/migrations.ts`): `torneos` → `competencias` (category × division ×
modality) → `grupos`, `cuadros`, `partidos` (with `sets` and `tarjetas`); `inscripciones` and
`delegaciones` per tournament, `parejas` (→ `pareja_integrantes`) for doubles and mixed
doubles, and `equipos` (→ `equipo_integrantes`) for teams, whose encounters keep `alineaciones`,
`alineacion_dobles` and `juegos` (with `juego_sets` and `juego_tarjetas`); `programa_dias` → `programa_filas` → `programa_celdas`; catalogs (`deportes`,
`formatos`, `modalidades`, `categorias`); accounts (`usuarios`, `sesiones`, `tokens_cuenta`,
`suscripciones`);
`intentos` (attempt limits); and `eventos` (who changed which result, schedule or cards).

Individual plays groups, then the bracket (its positions are group qualifiers). Doubles and
mixed doubles have no groups: their pairs go straight into the bracket, and a match side is a
player (`lado_1`, `lado_2`) or a pair (`pareja_1`, `pareja_2`).

Pairs come from the federation's list: DB (doubles, "DM1"/"DF1") and DX (mixed, "DX1") label
the partners, and two players of the same delegation, category and label are a pair
(`src/domain/pairs.ts`); what doesn't fit is reported, not blocking. Other pairs (two
delegations or two categories) are made by hand and play the older category. Once a pair is
in its bracket, only a player can be replaced (kept in `eventos`).

A doubles bracket is drawn with its pairs (`POST /llaves/sorteo` on the competition): the best
by the sum of both rankings are seeded (1 at the top, 2 at the bottom, 3-4 in the middle…; a
quarter of the bracket), the byes go against the best seeds, and pairs of the same delegation
meet as late as possible. A slot is then `{ kind: 'entry', id }` (the pair's id). A competition
with a single pair (and no bracket) has nobody to play: that pair is its champion and the
competition is over; a second pair opens it again. In the program (Programación) a doubles
competition only has rounds of its bracket, once it has 2 pairs (its default codes are DM, DF
and XD; individual, IM and IF).

Teams (Equipos) play like Individual: groups, then the bracket, with men's and women's teams
apart (no mixed teams). One system for the whole tournament (`teamSystem` in the settings:
`olimpico`, `olimpico-modificado` or `corbillon`; it can't change once a team competition is
drawn). Column TEAM of the federation's list forms them: players of the same delegation,
category and code (3 or 4 players; 2 to 4 in Corbillon). Others are made by hand. A team is
named after its delegation, numbered when it has more than one in its competition
("ANTIOQUIA", "ANTIOQUIA 2"), and is seeded by the sum of its 3 best rankings (2 in
Corbillon). An encounter is 5 matches and ends when a team wins 3 (2/1/0 points in the
groups; ties by matches, then sets, then points): the captains hand in the lineup (A, B, C /
X, Y, Z, by player) and each side's doubles, then each match is entered as a single one. A
match with results keeps its players (the lineup or doubles can't change them), and nothing is
entered after the encounter is decided. The `/wo` routes of a team encounter mean the whole
team didn't show up (3-0); the set and score routes of single matches answer 409 there.

Each request is one transaction (`src/db/context.ts`): the tournament in the URL is read from
its tables (locked when the request changes it), the services apply the rules of `domain/` to
it, and before the answer goes out only the rows that changed are written
(`src/db/tournamentMapper.ts`). An error answer rolls everything back.

## Layers

`server.ts → app.ts → routes → controllers → services → repositories → models`

| Folder / file   | Does                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| `server.ts`     | Starts the HTTP server.                                                                                     |
| `app.ts`        | Express: CORS, JSON, `/api`, 404 and errors (`HttpError` → status + message).                               |
| `routes/`       | URL + method → controller.                                                                                  |
| `controllers/`  | Read the request (type checks, 400), call a service, respond.                                               |
| `services/`     | The actions: validate, apply the rules (`domain/`), save. `tournament.view.ts` builds what the API returns. |
| `domain/`       | **Tournament rules**: pure functions (registration, groups, ITTF tie-breaks, brackets).                     |
| `repositories/` | Storage in PostgreSQL (SQL through `db/`).                                                                  |
| `db/`           | Connection, migrations, catalogs, the unit of work per request and the tournament ↔ tables mapper.          |
| `models/`       | What is stored for a tournament.                                                                            |
| `data/`         | Example tournament (seed).                                                                                  |

Group tables, positions and qualifiers are **not** stored: they are computed from the results
on every request.

## Endpoints

Base: `/api/torneos/:tournamentId`. Every change returns the updated tournament (the same as
the `GET`), with everything already computed.

| Method | Route                                                     | Body                                           |
| ------ | --------------------------------------------------------- | ---------------------------------------------- |
| GET    | `/`                                                       | —                                              |
| POST   | `/participantes`                                          | `{ name, delegation?, ranking?, bib? }`        |
| POST   | `/participantes/planilla`                                 | `{ files, dryRun? }` (`dryRun`: read only)     |
| POST   | `/parejas`                                                | `{ modality, playerIds: [a, b], category? }`   |
| PUT    | `/parejas/:pairId`                                        | `{ playerIds: [a, b], category? }`             |
| DELETE | `/parejas/:pairId`                                        | —                                              |
| POST   | `/equipos`                                                | `{ playerIds, category? }`                     |
| PUT    | `/equipos/:teamId`                                        | `{ playerIds, category? }`                     |
| DELETE | `/equipos/:teamId`                                        | — (not once in its groups)                     |
| GET    | `/grupos/vista-previa?tamano=4`                           | —                                              |
| POST   | `/grupos/sorteo`                                          | `{ groupSize }`                                |
| PUT    | `/grupos/:groupIndex/jugadores`                           | `{ playerIds }`                                |
| PUT    | `/grupos/:groupIndex/partidos/:matchIndex/sets/:setIndex` | `{ side: 0 \| 1, value }`                      |
| PUT    | `/grupos/:groupIndex/partidos/:matchIndex/wo`             | `{ absent: 0 \| 1 \| null }`                   |
| POST   | `/llaves/sorteo`                                          | —                                              |
| DELETE | `/llaves/sorteo`                                          | — (only without results)                       |
| PUT    | `/llaves/posiciones/:position`                            | `{ slot }`                                     |
| PUT    | `/encuentros/sorteo` (qué equipo es ABC)                  | `{ …match, abc: 0 \| 1 \| null }`              |
| PUT    | `/encuentros/alineacion`                                  | `{ …match, side, players: [A, B, C] \| null }` |
| PUT    | `/encuentros/dobles`                                      | `{ …match, side, players: [a, b] \| null }`    |
| PUT    | `/encuentros/eleccion` (A o B / X o Y)                    | `{ …match, side, player: id \| null }`         |
| PUT    | `/encuentros/partidos/:game/sets/:setIndex`               | `{ …match, side, value }`                      |
| PUT    | `/encuentros/partidos/:game/marcador`                     | `{ …match, side, value }`                      |
| PUT    | `/encuentros/partidos/:game/wo`                           | `{ …match, absent: 0 \| 1 \| null }`           |

Group, bracket and encounter routes go under `/categorias/:category` (the competition's key).
`…match` names the encounter: `{ phase: "groups", groupIndex, matchIndex }` or
`{ phase: "knockout", round, matchIndex }`; `game` is its match, 0-4. In a team encounter the
cards (`PUT /tarjetas`) are given in one of its matches: `{ …match, side, cards, game }`.

A pair's `category` is chosen by hand: any of the tournament's, never younger than the older
player's own one. Without it, a new pair plays that older category, and a changed pair keeps
its own (raised if a new player is older). Pairs formed from the DB/DX labels play their
players' category. A team's `category` works the same way (the oldest of its players').

### Roles and subscriptions

A new account is a **visor**: it sees, and runs the broadcasts shared with it. With an active
subscription (`suscripciones`: `mensual`, `anual` or `sin_vencimiento`) it is an
**organizador**: `POST /api/torneos` needs one (else 403, code `sin-suscripcion`). Once it
ends, the account's tournaments are read only for everyone (owner, broadcasters, referees: 403,
code `solo-lectura`); they can still be read and deleted, and their public page stays. The
**superusuario** (`usuarios.superusuario`, set only in the database:
`UPDATE usuarios SET superusuario = true WHERE email = '…'`) opens and changes any tournament,
and activates subscriptions by hand until the payment gateway:

| Method | Route (`/api/admin`, superuser only; anyone else 404) | Body / query                   |
| ------ | ----------------------------------------------------- | ------------------------------ |
| GET    | `/`                                                   | — (the platform's totals)      |
| GET    | `/cuentas`                                            | `?buscar=&rol=&pagina=`        |
| POST   | `/cuentas/:userId/suscripcion`                        | `{ plan }` (a renewal adds on) |
| DELETE | `/cuentas/:userId/suscripcion`                        | — (ends it now)                |
| POST   | `/cuentas/:userId/confirmar`                          | — (its email, by hand)         |
| GET    | `/torneos`                                            | `?buscar=&pagina=`             |

The accounts that had tournaments before (migration 35) and the fixed accounts (`ACCOUNTS`)
that never had one get a subscription without end. `GET /api/sesion` gives the account's
`role` and `subscription`.

Plus `GET /api/health`: `{ status: 'ok', database: 'ok' }` once the database answers a query,
503 if it doesn't within 5 s (for the host's health check). Errors answer `{ error, details? }`
(e.g. one message per invalid line of an imported list). JSON bodies are up to 5 MB; a larger
one answers 413.

The response shapes are in `src/services/tournament.view.ts`. The frontend copies them in its
`src/api/types.ts`: when they change, update both.

## Scripts

| Script              | Does                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `npm run dev`       | Development (restarts on change).                                 |
| `npm start`         | Production.                                                       |
| `npm test`          | Rules and API tests (real HTTP, on PGlite: PostgreSQL in memory). |
| `npm run typecheck` | TypeScript.                                                       |
| `npm run lint`      | ESLint.                                                           |
| `npm run format`    | Prettier.                                                         |

## Deployment

Render (web service, `npm start`), with the variables of `.env.example`: `DATABASE_URL`
(Supabase), `CORS_ORIGINS` set to the frontend's domain, `TRUST_PROXY=1`, `ACCOUNTS`, and
`RESEND_API_KEY` / `MAIL_FROM` for the emails. `GET /api/health` answers ok only when the
database does (for the host's health check and to keep the service awake).

## Next steps

1. A table of people (`jugadores`) reused between tournaments.
