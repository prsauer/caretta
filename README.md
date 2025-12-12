# caretta

Watches files/folders for changes (using Node's `fs.FSWatcher`) and logs, per file:

`<alias> <timestamp> <absolute line numbers written>`

Line numbers are computed **without diffing** by tracking **append offsets** and counting newlines in the appended byte range.

Caretta **does not scan files at startup**; it only creates aliases and baselines a file **after that file changes**. The first observed event for a file is logged as `lines=unknown,reason=first_seen` (since we don't diff and can't know prior changes).

File deletions are logged when the OS reports them (typically via `fs.watch` `rename` events) as `lines=unknown,reason=deleted` for files that have already been assigned an alias.

## Outputs

- `.session/caretta-aliases.json`: alias directory (alias ⇄ full path)
- `.session/caretta_<alias>.csv`: one CSV file per unique file that changes (header row included, with per-file `write_number` and byte offsets)

## Install / build

```bash
npm i
npm run build
```

## Run

Watch current directory:

```bash
node dist/index.js --watch .
```

Watch multiple roots:

```bash
node dist/index.js --watch src --watch README.md
```
