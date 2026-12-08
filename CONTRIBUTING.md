# Contributing to GitInt

Thanks for your interest! Bug reports, wrong results and ideas are all welcome.

## Issues

- **Bug**: GitInt crashes or misbehaves. Use the *Bug report* template.
- **Wrong result**: a false positive or a missed secret, email or account. Use
  the *Wrong result* template, one finding per issue.
- **Idea**: use the *Feature request* template, after a look at [IDEAS.md](IDEAS.md).
- **Security problem in GitInt**: never in a public issue, see [SECURITY.md](SECURITY.md).

**Never paste a real secret, token or private personal data** in an issue or a
PR, even one found by GitInt in someone else's repo: describe it and redact it.
Only use public targets in examples.

## Pull requests

1. For anything bigger than a small fix, open an issue first so we can agree on
   the approach before you spend time on it.
2. Fork the repo and branch off `dev`. PRs go to `dev`; `master` only gets
   merges from it.
3. Keep the PR focused on one change, and describe how you tested it (the
   commands you ran, screenshots for the graph view).

## Local setup

Python 3.11+ and git:

```sh
git clone https://github.com/<you>/GitInt.git && cd GitInt
git checkout dev
python -m venv .venv && source .venv/bin/activate
pip install -e .
gitint --help
```

The graph view is a React app in `ui/`. Its build is committed to
`src/gitint/web/static`, so after changing `ui/`:

```sh
cd ui && npm install && npm run build
```

`GITINT_PORT=7878 npm run dev` serves it with hot reload against a running GitInt.

## Ground rules for the code

GitInt clones and reads repos written by strangers. Treat everything from a
repo (commit authors, emails, file contents) as hostile input: no shell
strings, fixed argv for subprocesses, and nothing from a repo ever executed.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE), like the rest of the project.
