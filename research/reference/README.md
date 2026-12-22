# BrineVault

**Keep every byte. Choose what AI can find.**

A build brief and executable research starter for a developer storage engine. The name is provisional. This is a reference lab, not the production vault. No live cloud or AI services are configured.

The starter lab retains its original implementation, tests and synthetic baseline. See the [current acceptance matrix](../../acceptance.csv).

## Run the lab on Linux or macOS

Use Python 3.11 or 3.12. Only package installation requires internet.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest -v
python lab.py
```

For local measurements, disconnect the network after installation. Choose **one** command. A curated folder of ordinary local files is safest.

```sh
python lab.py --root "$HOME/Downloads/BenchmarkSamples"
python lab.py --downloads
```

The second command walks the local Downloads tree. It reads up to 500 eligible files, 16 MiB each, 512 MiB total, in sorted traversal order. It skips common sensitive names, hidden paths, symlinks and hardlinked files. Filename rules cannot identify all private files. Use a curated root without cloud placeholders, nested mounts or sensitive documents. Files stay in memory. No upload, extraction, indexing, telemetry, file writes or external AI call by the lab. Python may create its own bytecode cache. Keep aggregate results private. No Windows scanning in this starter.

## Interpret output

The synthetic run uses two identical text buffers plus generated high-entropy bytes. See synthetic.json. Every unique input is encoded as identity, gzip 6 and Zstandard 1/3/9 then decoded and compared byte for byte. The chosen payload must save at least 32 bytes and 3% over raw to switch codecs. Totals are bytes. First occurrence gets credit for a unique file. Counts with zero values may be omitted. Timing covers the whole lab. This is an in-memory comparison, without dictionaries, browser timing, chunking, persistent storage, indexing or overhead. It cannot predict a cloud bill. Never feed arbitrary untrusted compressed frames to this reference decoder.

The policy oracle uses an in-memory substring match even for a semantic permission check. It tests visibility and revision logic only. No embeddings, actual FTS, provider, browser, HTTP service, encryption, database or ACL infrastructure is implemented here. The prompt defines those implementation requirements. The CI starter runs only the reference tests. Review naming and licensing before public release.
