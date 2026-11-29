---
title: Development Setup
---

This guide will help you set up your development environment for contributing to Actual.

## Prerequisites

:::tip
If you prefer not to install Node and npm locally, you can use the [Dev Container](#dev-container) or run [Docker Compose](#docker-compose) directly.
:::

Before you begin, ensure you have the following installed:

- **Node.js**: Version 22 or greater. You can download it from the [Node.js website](https://nodejs.org/en/download) (we recommend the LTS version).
  - Consider using a version manager like [nvm](https://github.com/nvm-sh/nvm) or [asdf](https://asdf-vm.com) to manage multiple Node.js versions.
  - On Windows, during Node.js installation, be sure to select _Automatically install the necessary tools_ from the _Tools for Native Modules_ page. This is required to build better-sqlite3.

- **npm**: Version 11.20.0 or newer. Run `npm --version` to check your version.

- **Git**: Required for cloning the repository and version control.

## Initial Setup

1. Clone the Actual repository:

   ```bash
   git clone https://github.com/actualbudget/actual.git
   cd actual
   ```

2. Install all dependencies:

   ```bash
   npm ci
   ```

   This installs the dependencies for every workspace from `package-lock.json`.

3. Verify your setup by running type checking:
   ```bash
   npm run typecheck
   ```

## Dev Container

The repo includes a [`.devcontainer/`](https://github.com/actualbudget/actual/tree/master/.devcontainer) configuration that follows the [Dev Containers spec](https://containers.dev/). Any tool that supports the spec can use it — for example VS Code or Cursor (with the [Dev Containers extension](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers)), JetBrains IDEs (via Gateway), GitHub Codespaces, or the [`@devcontainers/cli`](https://github.com/devcontainers/cli).

In an editor that supports the spec, open the cloned repo and accept the **Reopen in Container** prompt (or run the equivalent command from your editor's command palette). The container will build, `npm ci` will run automatically via `postCreateCommand`, and you'll be dropped into a shell with the toolchain ready.

To start the dev server, open a terminal inside the container and run:

```bash
npm start
```

The dev server will be available at `http://localhost:3001/`. Most editors automatically forward the port from the container to your host.

## Docker Compose

For other editors, run from the repo root:

```bash
docker compose up --build
```

This starts a container that runs `npm run start:browser` on port 3001. Open `http://localhost:3001/` in your browser.

:::note
The container mounts your repo at `/app`. If you've already run `npm ci` on your host, the native modules (`better-sqlite3`, `bcrypt`, `electron`, `sharp`) will be compiled for your host OS and won't work inside the Linux container. Either delete `node_modules/` first and let the container reinstall, or run the dev container path above (which rebuilds them automatically).
:::

## Essential Development Commands

All commands should be run from the **root directory** of the repository. Never run npm run commands from child workspace directories.

### Type Checking

```bash
# Run TypeScript type checking (ALWAYS run before committing)
npm run typecheck
```

### Linting and Formatting

```bash
# Check for linting and formatting issues
npm run lint

# Auto-fix linting and formatting issues
npm run lint:fix
```

### Testing

```bash
# Run all tests across all packages
npm test

# Run tests without cache (for debugging)
npm run test:debug
```

For more details on testing, see the [Testing Guide](./testing.md).

### Starting Development Servers

```bash
# Start browser development server
npm start
# or explicitly:
npm run start:browser

# Start with sync server (for testing sync functionality)
npm run start:server-dev

# Start desktop app development
npm run start:desktop
```

### Building

```bash
# Build browser version
npm run build:browser

# Build desktop app
npm run build:desktop

# Build API package
npm run build:api

# Build CLI package
npm run build:cli

# Build sync server
npm run build:server
```

## Workspace Structure

Actual uses npm workspaces to manage a monorepo with multiple packages. For detailed information about each package, see the [Project Structure](./project-details/index.md) documentation.

## Running Workspace-Specific Commands

To run commands for a specific workspace, use:

```bash
npm run <command> --workspace=<workspace-name>
```

Examples:

```bash
# Run tests for @actual-app/core
npm run test --workspace=@actual-app/core

# Start the docs development server
npm run start --workspace=docs

# Build the API package
npm run build --workspace=@actual-app/api
```

## Common Development Tasks

### Running Specific Tests

See [Testing Guide](./testing.md).

### Debugging

```bash
# Run tests in debug mode (without cache)
npm run test:debug

# Run E2E tests with headed browser
npm run playwright --workspace=@actual-app/web -- test --headed --debug accounts.test.ts
```

### Type Checking

TypeScript uses project references. Always run `npm run typecheck` from the root to check all packages.

### Building for Production

```bash
# Browser build
npm run build:browser

# Desktop build
npm run build:desktop

# API build
npm run build:api

# CLI build
npm run build:cli

# Sync server build
npm run build:server
```

## Development Workflow

When making changes:

1. Read relevant files to understand the current implementation
2. Make focused, incremental changes
3. Run type checking: `npm run typecheck`
4. Run linting: `npm run lint:fix`
5. Run relevant tests
6. Fix any linter errors that are introduced

For more details, see the [Development Workflow](./index.md#development-workflow) section.

## Troubleshooting

If you encounter issues:

- **Type errors**: Run `npm run typecheck` to see all type errors
- **Linter errors**: Run `npm run lint:fix` to auto-fix many issues
- **Test failures**: See the [Testing Guide](./testing.md) for debugging tips
- **Build failures**: Clean build artifacts and reinstall dependencies:
  ```bash
  rm -rf packages/*/dist packages/*/lib-dist packages/*/build
  npm ci
  ```

For more troubleshooting help, see the [Troubleshooting Guide](./troubleshooting.md).

## Next Steps

- Read the [Contributing Guide](./index.md) for information about submitting changes
- Review the [Code Style Guide](./code-style.md) for coding conventions
- Check out the [Testing Guide](./testing.md) for testing strategies
- Explore the [Project Structure](./project-details/index.md) to understand the codebase organization
