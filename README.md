# Amalgative Redline

A desktop application for reviewing and marking up construction drawings in PDF:
markups and takeoff measurements, sheet sets, comparison, stitching, forms,
signatures, redaction and real-time collaboration. It runs as a Tauri desktop
app on Linux, Windows and macOS, and in a browser.

## Build and test

You need Node.js and npm. The desktop build also needs Rust and the Tauri
prerequisites for your platform.

```sh
npm ci          # install exactly the locked dependencies
npm run dev     # the app in a browser, served by Vite
npm run gate    # every check the project's gate runs, on this machine
```

`npm test` runs the test suite on its own; `npm run tauri dev` starts the
desktop app.

## Downloads and documentation

- **Product overview:** <https://amalgative.com/software/redline/>
- **Web app (no install):** <https://redline.amalgative.com/>
- **Documentation:** <https://amalgative.com/docs/redline/>
- **Desktop installers (GitHub Releases):** <https://github.com/amalgative/Redline/releases/latest>
  - **macOS:** Apple Silicon (`.dmg`) · Intel (`.dmg`)
  - **Windows:** x64 (`.exe`, `.msi`) · ARM64 (`.exe`)
  - **Linux x64:** AppImage · `.deb` · `.rpm` · Flatpak · Arch (`.pkg.tar.zst`)
  - **Linux ARM64:** AppImage · `.deb` · `.rpm` · Flatpak · Arch (`.pkg.tar.zst`)

## Source, issues and releases

The source is at <https://github.com/amalgative/Redline>. Report a problem or
ask for a feature in its [issues](https://github.com/amalgative/Redline/issues),
or from the app under Help. Releases are built from this repository and
published to [GitHub Releases](https://github.com/amalgative/Redline/releases),
where the installed app looks for updates and where release highlights are
published alongside the full [`CHANGELOG.md`](CHANGELOG.md).

## License

Copyright 2026 Amalgative LLC. Licensed under the Apache License, Version 2.0
— see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). The third-party components
the application is built on, and their licenses, are listed under Help ▸
Acknowledgements.

"Amalgative", "Amalgative Redline" and the Amalgative marks are trademarks of
Amalgative LLC. The license does not grant permission to use them (Apache
License 2.0, section 6), except as needed to describe where the software came
from.
