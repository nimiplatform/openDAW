# Desktop project navigation

## Design

Nimi opens the desktop app at `/index.html`. The Web dashboard opens at `/`. The desktop path used the fallback wrapper, so the router saw a different page factory when opening `/create`. The second workspace tried to bind a panel still owned by the first.

## Plan

1. Exercise the real app routes, project navigation and workspace panel bindings in the studio Vitest suite with a simulated project profile.
2. Register both dashboard paths with the same reusable workspace factory as `/create`. Apply the existing close decision to either path and keep the current history entry when already on the dashboard.
3. Leave unrelated routes, panel checks, error reporting and host permissions unchanged.

## Acceptance

- Run the studio tests. Opening a project from either dashboard mounts the workspace once. Back followed by Cancel preserves the project. Back followed by confirmation returns to the original dashboard.
- In the installed desktop app, choose **New Project** and add an empty audio track. Check for a usable timeline without a browser extension warning. With unsaved changes, try Back, cancel and then confirm closure. Repeat from the Web root when verifying that carrier.
