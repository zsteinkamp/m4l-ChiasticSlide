# Chiastic Slide

- Edit `src/*.ts`; `tsc` writes `Project/*.js` (commit both). Build in Docker: `docker compose run --rm node sh -c 'yarn install --frozen-lockfile && yarn build'`.
- Import sibling modules by bare name (`from 'utils'`, not `'./utils'`). Seen in standalone Max 9.1.1 and 9.2.2: `require('./x')` doesn't resolve and silently returns the `require` function.
- `drawDial()` is shared by the device UI (`paint`, jsui relative coords, y up) and Push (`pushFrame`, pixels, y down). Change the dial there, via `toX` / `toY` / `len`.
- Push display: `draw()` queues a frame (max ~30/sec) and `pushFrame` sends it to `live.push` as a 960x160 4-plane char matrix. Don't drive it from `live.push`'s outlets: in Live 13.0b31 they never fired (no bang, view state or `active`), despite the docs. A frame sent before Push is ready is lost (seen on Push 2), so `checkPath` resends one every second. Before Live 13, `live.push` has no outlets, so cords from it get deleted.
- Hot-reloading `chiasticSlide.js` deletes its matrix, so `live.push` logs "Push needs a 2D jit.matrix with 4 char planes" until you click Rescan.
- The parameter bank leaves encoder slots 4 and 5 empty because the dial is drawn there (x 360-600).
