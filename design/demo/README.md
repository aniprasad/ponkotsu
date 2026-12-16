# Demo GIF

`docs/images/demo.gif`, the looping clip at the top of the README, is made by a script, not
a screen recording. To regenerate it:

```sh
npm install                      # once: the project's own packages (Vite, @tauri-apps/api)
node design/demo/build.mjs       # a minute or two; writes docs/images/demo.gif
```

It needs Node 22 and Edge or Chrome (set `BROWSER=<path>` for another Chromium). Nothing is
installed for it, and it never starts the app, records the screen or touches the mouse. Runs
on the same browser and fonts give the same clip (the speech bubbles use Segoe UI, so
regenerate it on Windows): most runs give the very same file, and the rest differ only in
how the browser smoothed the edge of one small moving shape in a frame or two (a few dozen
pixels, 1 or 2 levels out of 255), which can shift the palette a little. Options:

- `--keyframes DIR` also saves one PNG per beat of the scene (taken from the GIF) in `DIR`;
- `--frames DIR` saves every recorded frame;
- `--out FILE` writes the GIF somewhere else.

## How it works

- **The real app.** A Vite dev server (on a free port of its own) serves `index.html` and
  `src/` unchanged, so the engine's dev handle (`engine.debug`) is there to drive it.
- **A stand-in backend.** `stage/backend.js` answers the Rust commands and events in
  `src/ipc.ts` with the official Tauri mocks: one screen, one window, a calm CPU, someone at the
  keyboard, and the bundled skins.
- **A pretend desktop.** `stage/desktop.html` is a wallpaper, one plain window, a plain
  taskbar and a drawn cursor, with the app page on top in a transparent iframe the size of the
  work area, as the overlay window would be.
- **A virtual clock.** `stage/clock.js` takes over `performance.now`, `Date`, timers,
  animation frames and CSS animations, and seeds `Math.random`. The recorder steps it one
  display frame (1/60 s) at a time and takes a screenshot every 1/30 s, once the page has
  settled: new poses decoded, two screenshots in a row the same. The browser runs CSS
  animations on the page's thread and draws with one thread, and `stage/app.css` switches off
  `will-change`, so how a frame looks doesn't depend on timing. So the frames are the same
  however busy the machine is.
- **The scene.** `scene.mjs` says who is out, where they stand, and what happens when: a chat
  from Ice Pack's own `skin.json`, three pokes and a headache, a nap on the window, a climb up
  and a hop down. Behaviours are the engine's own, triggered at set times (`director.mjs`); the
  pokes are pointer events on the character. Spontaneous wandering, musing and dozing are
  turned off (long idle times), so only the scene happens.
- **A seamless loop.** Everyone ends the loop where and as they started. The build reports
  anyone who doesn't (`seam:`) and how many pixels the last frame differs from the first.
- **The GIF.** `gif.mjs` and `png.mjs` are small encoders written for this: one 255-colour
  palette for the whole clip (median cut and k-means in OKLab), pattern dithering fixed to the
  screen (smooth gradients, flat fills stay flat), each frame stored as the rectangle that
  changed with the unchanged pixels transparent, and identical frames merged into longer
  ones. The build decodes the GIF again and checks every pixel.

## Changing it

Edit `scene.mjs` and rebuild. `expect` checks stop the build if the scene doesn't play as
written (say, after a change to the engine's timings), rather than writing a different GIF.
If the frog's hop down lands somewhere new, the build says where: put that in `X.frog`.

The recorder needs two of the app's own names, and finds both itself, so renames don't break
it: the settings key (`const KEY` in `src/settings.ts`) and the dev handle (the global with
`engine.debug`, from `src/main.ts`).
