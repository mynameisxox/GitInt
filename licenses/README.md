# Third-party licenses

GitInt itself is under the MIT license (see [`../LICENSE`](../LICENSE)). This
folder holds the licenses of the third-party software it uses, and says how each
one is used.

## External tools

GitInt does not ship these tools. When you ask it to, it installs them from
their official source into its own tools folder
(`~/.local/share/gitint/tools`, or `GITINT_TOOLS_DIR`). It then runs them as
separate programs, with their own command line, and reads their output (JSON or
logs). GitInt does not link to them, embed them, or change them. Their licenses
apply to them, not to GitInt.

| Tool | License | Source | How GitInt gets it | License file |
| --- | --- | --- | --- | --- |
| [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT) (OSINT Experts Society) | GPL-3.0-or-later | `consensus-osint` package on PyPI | `pip install "consensus-osint[modules,pdf]"`, in a virtual environment of its own | [`consensus-osint.GPL-3.0.txt`](consensus-osint.GPL-3.0.txt) |
| [TruffleHog](https://github.com/trufflesecurity/trufflehog) (Truffle Security Co.) | AGPL-3.0 | GitHub releases of `trufflesecurity/trufflehog` | Latest release binary, checksum verified | [`trufflehog.AGPL-3.0.txt`](trufflehog.AGPL-3.0.txt) |
| [Gitleaks](https://github.com/gitleaks/gitleaks) (Zachary Rice) | MIT | GitHub releases of `gitleaks/gitleaks` | Latest release binary, checksum verified | [`gitleaks.MIT.txt`](gitleaks.MIT.txt) |

If a tool is already on your `PATH`, GitInt uses that copy and installs nothing.

The license texts were copied from each project's repository on 2026-12-03:
Consensus-OSINT `main` at `3f7fd19`, TruffleHog `main` at `f317040`, and
Gitleaks `master` at `5f6ec56`.

### GPL and AGPL

Running a GPL or AGPL program as a separate process and reading its output does
not make GitInt a derivative work. The two programs only communicate at arm's
length, through the command line and files. GitInt can stay under MIT. If you
change one of these tools and distribute it, or offer TruffleHog to others over
a network, its own license applies to that copy. That includes providing its
source code.

## Web view

The graph page (`src/gitint/web/static/`) is built from `ui/` and ships with
GitInt. It bundles the code and fonts below, so their notices are included here.

| Package | License | File |
| --- | --- | --- |
| react, react-dom, scheduler, react-compiler-runtime (Meta Platforms) | MIT | [`react.MIT.txt`](web-ui/react.MIT.txt), [`react-dom.MIT.txt`](web-ui/react-dom.MIT.txt), [`scheduler.MIT.txt`](web-ui/scheduler.MIT.txt), [`react-compiler-runtime.MIT.txt`](web-ui/react-compiler-runtime.MIT.txt) |
| @xyflow/react, @xyflow/system (webkid GmbH) | MIT | [`xyflow-react.MIT.txt`](web-ui/xyflow-react.MIT.txt), [`xyflow-system.MIT.txt`](web-ui/xyflow-system.MIT.txt) |
| zustand | MIT | [`zustand.MIT.txt`](web-ui/zustand.MIT.txt) |
| classcat | MIT | [`classcat.MIT.txt`](web-ui/classcat.MIT.txt) |
| d3-color, d3-dispatch, d3-drag, d3-interpolate, d3-selection, d3-timer, d3-transition, d3-zoom (Mike Bostock) | ISC | `web-ui/d3-*.ISC.txt` |
| d3-ease (Mike Bostock, Robert Penner) | BSD-3-Clause | [`d3-ease.BSD-3-Clause.txt`](web-ui/d3-ease.BSD-3-Clause.txt) |
| lucide-react (Lucide Icons and Contributors) | ISC | [`lucide-react.ISC.txt`](web-ui/lucide-react.ISC.txt) |
| Geist and Geist Mono fonts, via @fontsource-variable (The Geist Project Authors) | SIL OFL 1.1 | [`fontsource-variable-geist.OFL-1.1.txt`](web-ui/fontsource-variable-geist.OFL-1.1.txt), [`fontsource-variable-geist-mono.OFL-1.1.txt`](web-ui/fontsource-variable-geist-mono.OFL-1.1.txt) |

Tools used only to build the page (Vite, Tailwind CSS, TypeScript) are not
shipped. Tailwind only generates the CSS. The Python dependencies (typer,
rich, httpx, questionary) are installed by pip from PyPI with their own
licenses. They are not bundled.

## Updating

After you upgrade a front-end dependency, copy its `LICENSE` from
`ui/node_modules/<package>/` into `web-ui/`. If one of the external tools
changes its license, replace its file here and update the table.
