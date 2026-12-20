# Roadmap

What's next for Ponkotsu, what's known to be rough, and ideas. For how the app
works, see [architecture.md](architecture.md); for how it's tested,
[testing.md](testing.md).

## Next

- **The first release.** Run the Release workflow so the `v0.1.0` draft release
  has the latest `main` (see "Making a release" in the
  [README](../README.md#making-a-release)), try both installers on a real
  Windows 10 and 11 machine (the checklist in
  [testing.md](testing.md#before-a-release)), then publish it.
- **Code signing.** Until the installers are signed, SmartScreen warns on first
  run (the README explains the workaround). Signing needs a code-signing
  certificate or a signing service, plus a signing step in the Release
  workflow.

## macOS and Linux (pending)

The code for both is kept: the Rust side has its macOS and Linux branches
(transparency, tray, autostart, idle time on macOS, the X11 backend on Linux)
and [architecture.md](architecture.md#platform-notes) describes them. There
are no builds yet, and nothing has been tested on real machines. Turning them
back on needs:

1. **Testing on real machines** first: macOS on Apple silicon and Intel, and a
   couple of Linux distributions under both X11 and Wayland.
2. **Release builds.** Add these entries back to the build matrix in
   `.github/workflows/release.yml`:

   ```yaml
          - name: macOS Apple silicon
            os: macos-latest
            target: aarch64-apple-darwin
            args: --target aarch64-apple-darwin
          - name: macOS Intel
            os: macos-latest
            target: x86_64-apple-darwin
            args: --target x86_64-apple-darwin
          - name: Linux x64
            # Building on 22.04's older glibc keeps the AppImage/.deb working on more distros.
            # GitHub retires this runner on 2027-04-17, so move to a newer runner
            # (or an ubuntu:22.04 container) before then.
            os: ubuntu-22.04
            target: x86_64-unknown-linux-gnu
            args: ''
   ```

   and this step before `actions/setup-node` (the Tauri CLI bundles whichever
   appindicator library it finds and adds it to the .deb/.rpm dependencies;
   Ayatana is the maintained one, and the tray icon needs it):

   ```yaml
         - name: Install Linux system dependencies
           if: runner.os == 'Linux'
           run: |
             sudo apt-get update
             sudo apt-get install -y \
               libwebkit2gtk-4.1-dev \
               libayatana-appindicator3-dev \
               librsvg2-dev \
               libxdo-dev \
               libssl-dev \
               patchelf
   ```

   Then restore the per-platform download table in the release notes
   (`.dmg` for each Mac, `.AppImage`, `.deb` and `.rpm` for Linux).
3. **CI on each platform.** Code behind `#[cfg(...)]` only compiles on its own
   platform, so clippy and `cargo test` need a job per platform (Linux with the
   packages above, minus `patchelf`).
4. **Docs.** Restore the platform sections:
   - *Install:* a table of the download per computer (Apple silicon or Intel
     Mac, 64-bit Linux).
   - *First launch on macOS:* the app isn't signed or notarized, so macOS
     blocks it ("Apple could not verify…"): click **Done**, then **System
     Settings → Privacy & Security → Open Anyway**. On macOS 14 or older,
     Control-click the app, **Open**, then **Open** again. If macOS says the
     app "is damaged", run `xattr -cr /Applications/Ponkotsu.app`.
   - *First launch on Linux:* the AppImage needs `chmod +x` and FUSE 2
     (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04 and newer;
     `fuse fuse-libs` on Fedora; `fuse libfuse2` on openSUSE). The .deb and
     .rpm install with `apt`, `dnf` or `zypper --allow-unsigned-rpm`. On
     GNOME the tray icon needs the AppIndicator extension.
   - *Good to know:* on macOS the characters walk just above the Dock; on
     Linux, Wayland runs through XWayland, so the cursor is only seen over X11
     windows, and transparency needs a compositing desktop.
   - The app data paths in [skins.md](skins.md#where-skins-live):
     `~/Library/Application Support/dev.ponkotsu.desktop/skins/` (macOS) and
     `~/.local/share/dev.ponkotsu.desktop/skins/` (Linux).
   - Where a setting can't work, the settings window already says "Not
     available on this system" (see the gaps below).
5. **Known gaps there:**
   - one screen only, and no sitting on windows or climbing (window tracking,
     `windows_watch.rs`, is Windows-only);
   - Linux has no idle time, so "Notice when I'm away" and break reminders
     are unavailable (it would need extra system libraries);
   - macOS needs `macOSPrivateApi` for transparency, so the app can't go on
     the Mac App Store, and it needs signing and notarization to open without
     warnings.

## Known issues

- **Parade gathering:** when a sleeping character is right behind the leader,
  a follower can end up level with the leader instead of behind it
  (`Parade.clear()`). Cosmetic.
- **A late break reminder:** a reminder that's due waits until a character is
  free to say it. It was seen once to come 5 minutes late (at 35 instead of
  30 minutes) and hasn't been reproduced. Options: count the next interval
  from when it was due, or let any character that's out say it once it's
  overdue.
- **Mixed display scaling:** the overlay is one window with one scale, so on a
  display scaled differently from the others the characters look bigger or
  smaller there (positions and clicks stay exact).
- **Night Owl's pupils** touch the rim of its white eye discs at full gaze.
  Invisible at real size.
- **Crossing between screens** (walking across or hopping down) is rare on
  purpose; `screens.acrossChance` and `screens.hopChance` in
  `src/engine/tuning.ts` are the knobs if it feels too rare.
- **Dev and installed copies** share the app identifier, so only one of them
  runs at a time, and they share their settings and skins folder.

## Follow-ups

- **Penalty Shootout:** after trying Crown Tag, try five shots at a little
  goal on the taskbar. Launch one character past a keeper who glances
  towards its dive. Use the same overlay, without opening a game window.
- **A browser playground:** try Ponkotsu without installing it. The
  [demo's pretend desktop](../design/demo/README.md) already runs the real
  engine with a stand-in backend. Give it live controls for picking friends,
  poking, throwing and Taskbar Toss instead of the recorded scene.
- **More pair banter:** of the 136 distinct pairs in the bundled cast, 81
  have targeted chats in only one direction and 40 have none. Let either
  partner speak first when they meet, then fill the gaps in the voices.

## Ideas

- **Sounds:** there are none, and lines deliberately avoid noises. Any sound
  would be opt-in.
- **More characters:** the pipeline and rules are in
  [skins.md](skins.md#adding-a-bundled-character).
- **A simulator check in CI:** run `tools/sim/run.mjs` with a fixed seed and
  compare the hash with an expected value kept in the repo, updated whenever
  a change is meant to alter behaviour.
