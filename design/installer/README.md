# Installer pictures

The pictures in the Windows installers, in `src-tauri/installer/`, are made by a script from the
skins' own files, not drawn by hand. To regenerate them:

```sh
node design/installer/build.mjs
```

It needs Node 22 and Edge or Chrome (set `BROWSER=<path>` for another Chromium). It takes a few
seconds and installs nothing, and the same browser gives the very same files. Then rebuild the
installers with `npm run tauri build`.

| File | Size (px) | Setting in `src-tauri/tauri.conf.json` (`bundle > windows`) | Where it shows |
|---|---|---|---|
| `nsis-sidebar.bmp` | 164×314 | `nsis > sidebarImage` | left of the setup's Welcome and Finish pages |
| `nsis-header.bmp` | 150×57 | `nsis > headerImage` | left end of the header on the setup's other pages, and the uninstaller's |
| `wix-dialog.bmp` | 493×312 | `wix > dialogImagePath` | the MSI's Welcome and Finish dialogs |
| `wix-banner.bmp` | 493×58 | `wix > bannerPath` | the top of the MSI's other dialogs |

The setup's and the uninstaller's icon (`nsis > installerIcon`, `uninstallerIcon`) is the app
icon, `src-tauri/icons/icon.ico`.

## What's in them

- **The sidebar** is a little desktop on the README lineup's wallpaper: Night Owl naps on a plain
  window, Tree Frog hops up to join it, and Ice Pack and Capybara watch from the taskbar. The
  MSI's dialog picture is the same scene, with white to its right.
- **The header** is Ice Pack and Tree Frog looking at each other; **the banner** is Ice Pack at
  its right end. Both are on white.
- The characters are drawn the way the app draws them, with their pupils and floor shadow, at
  75% (sidebar) or 60% (header, banner) of their size on screen, so the art stays crisp.
- No text: the installers show the name themselves.

## What the build checks

The installers write their own text over parts of these pictures, so the build stops, before
writing anything, if something is drawn there:

- `wix-dialog.bmp` must be white right of x = 164: the Welcome and Finish dialogs write from
  x = 180.
- `wix-banner.bmp` must be white left of x = 412: the other dialogs write their title and
  description on the left (on the install dialogs, the description's box ends at x = 407).
- `nsis-header.bmp` must be white in its last 8 px, so it blends into the header, with the page
  title beside it.

They're 24-bit uncompressed BMPs, which NSIS and WiX both read.

## Changing them

Edit the scenes in `build.mjs` (`desktop`, `header` and `banner`) and run it again. It also
writes `installer.html`: open it in a browser to see all four at once. To see them in place:

```sh
node design/installer/build.mjs --preview DIR
```

This also writes PNG copies of the four pictures in `DIR`, and rough mock-ups of the pages they're
on (`mock-*.png`, with grey bars for the installers' text and buttons).
