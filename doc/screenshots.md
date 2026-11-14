# Screenshots

`just shots` takes still screenshots of the VR features without a headset. It writes them to
`doc/screenshots/`. Each shot takes about 5–15 s.

```sh
just shots                         # all of them
just shots wrist-panel station     # some of them, by name
just shots --spots                 # list the building's navigation points, for s.goTo()
```

Set `TAKO_SHOTS_DIR` to write somewhere else. Set `TAKO_SHOTS_HEADED=1` to watch the browser.

## How it works

- `viewer/shots/run.mjs` starts its own Vite dev server and a Playwright Chromium. Each shot gets a
  fresh browser profile, so edits made in one shot don't carry over to the next.
- The page is opened with `?shots`. In dev builds only, `main.ts` then skips the login and loads
  `viewer/src/dev/shots.ts`. That file installs [IWER](https://github.com/meta-quest/immersive-web-emulation-runtime)
  (Meta's WebXR emulator) as a Quest 3 with Touch controllers, and exposes a small API as
  `window.__takoShots`.
- The app runs a normal immersive session with the real code: the wrist panel, the station,
  the arcs, spray and the change highlight. Every pose and button press comes from the shot script.
  IWER renders one eye at the window's size.

## Keeping it out of production

- The import in `main.ts` sits behind `import.meta.env.DEV`. A production build drops it, along
  with IWER and the dev `__tako` hook.
- To check, run `npm run build` in `viewer/` and then
  `grep -lE "iwer|__takoShots|metaQuest3" dist/assets/*.js`. It should print nothing.
- `iwer` and `playwright` are dev dependencies.
- The Docker image doesn't copy `viewer/shots/` at all.

## Writing a shot

Shots live in `viewer/shots/shots.mjs`. Each one has a `name`, an `about` line and a `run(s)` function.
`run` is evaluated inside the page, so it can only use `s` and browser globals. It cannot use imports
or variables from the file.

Poses are in the headset's tracking space: metres above the floor, `-z` straight ahead, angles in degrees.
The app moves the rig around the building, not the headset, so the same pose works wherever the user stands.

| Call | What it does |
|---|---|
| `await s.enter()` | Enters VR and waits until the user stands in the building with the navmesh loaded |
| `await s.openView()` | Moves to the navigation point and heading with the longest views across the building |
| `await s.goTo(spot, turn)` | Moves to a navigation point by index or name (see `--spots`), turned `turn`° left |
| `s.pose('head' \| 'left' \| 'right', { pos, yaw, pitch, roll })` | Sets a tracked pose |
| `await s.aim(target, worldPoint)` | Turns the head, or a controller's actual ray, onto a world point |
| `s.button(hand, id, value)`, `s.stick(hand, x, y)` | `trigger`, `squeeze`, `x-button`, `y-button`, `a-button`, `b-button` |
| `await s.aimLanding(hand, near, far)` | With the stick held forward, swings until the teleport or placement aim is valid |
| `await s.placeStation(distance)` | Places the mini model's table with the left stick, as a user would |
| `s.where()` | World positions of the wrist panel, table, lip, pins, cards and latest change |
| `s.gaze()`, `s.ahead(distance, height, side)` | What the head looks at; a point ahead on the floor |
| `await s.tool(name, args)` | Runs a browser tool as the agent would, e.g. `move_elements` or `delete_elements` |
| `s.notify(text, kind)` | Shows an agent message on the wrist (`working`, `progress`, `done`, `error`) |
| `s.panel(button)`, `s.opacity(value)` | Presses a wrist panel button; sets the mini model's opacity |
| `s.fov(degrees)` | Vertical field of view; narrower for close-ups |
| `s.xr` | The app's `XRWalk`, for anything else |

The runner waits 0.3 s after `run` returns before it takes the screenshot. Shots that catch something
in motion, such as the return ring, allow for that delay.

If a shot fails, the runner saves `<name>.failed.png` next to the others and prints the page errors.
