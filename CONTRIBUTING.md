# About Project

## Engine

Redline Client uses one of the latest Electron versions, which supports the latest web standards. However, this Electron version is known for a bug that freezes any active WebSocket connection when run with the `--disable-frame-rate-limit` flag. ~~To prevent this issue, the client uses the [`node-enject`](https://www.npmjs.com/package/node-enject) workaround, which resolves the problem on Windows.~~
More information about dependencies:

- [`package.json`](https://github.com/robertpakalns/redline-client/blob/main/package.json).
- [`Cargo.toml`](https://github.com/robertpakalns/redline-client/blob/main/src-rust/Cargo.toml).

## Build Technologies

- **Electron's `nodeIntegration: false`** prevents Node.js API from being accessible directly in the renderer process.
- **Bun** generates 2 separate scripts: one for the main process (ESM) and one for the renderer process (CommonJS). This creates optimized bundles and a clear separation of main and renderer scripts.
- **TypeScript** ensures type safety and fewer runtime errors.
- **napi-rs** compiles Node modules which are used in the client.

# Build Project Locally

1. Prerequisites:

- [Bun](https://bun.com)
- [Rust & rustup](https://rustup.rs)

2. Clone the repository:

```bash
git clone https://github.com/robertpakalns/redline-client.git
cd redline-client
```

3. Build Rust plugins

```bash
bun install --ignore-scripts

# napi should be installed via bun install
bunx napi build --release --platform --no-js --cwd src-rust/analytics
bunx napi build --release --platform --no-js --cwd src-rust/drpc
```

These commands build one native module per plugin for the host architecture.

4. Package the client locally. Replace `--x64` with `--arm64` on ARM64 machines.

```bash
bun build.ts
bunx electron-builder --dir --x64 --publish never
```

The release workflow runs `bun run build` to package both x64 and arm64. Each OS job first builds `analytics` and `drpc` for both Rust targets using `--target`. The platform-specific `files` rules in `electron-builder.yml` expand `${arch}` for each package. Keep those filenames in sync with `src-rust/triplet.ts`.

Contributions are open and welcome! Feel free to open issues or submit a pull request.
