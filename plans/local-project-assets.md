# Reopen a project while the factory catalogs are offline

The Dashboard used to wait for the full sample and soundfont libraries before checking a saved project. The app keeps retrying an unavailable factory index, so a project containing only an imported WAV could stay on Loading indefinitely.

## Design

1. For each asset type, compare the project's file UUIDs with the current local storage listing. Only samples with a positive duration qualify.
2. If all referenced UUIDs are present, finish the check immediately. Otherwise wait for the factory index and check the merged list before prompting for replacements.
3. Keep project checks read-only until the user chooses a replacement. Keep legacy sample cleanup on full library listing. The soundfont browser can still prefetch its catalog independently.

## Acceptance

Run `pnpm --dir packages/studio/core exec vitest run --config vitest.config.ts src/AssetServiceCatalogUnreachable.test.ts`. Cover pending and rejected catalogs, mixed local and factory projects, invalid samples, genuinely missing files and metadata precedence.

Serve the Web release locally with external requests blocked. Import a two-second WAV into a new project, play it, export a mix and save the project. Reload and reopen it from the Dashboard. Verify that the timeline appears, playback advances with a non-silent meter and the new mix matches the first export. This exercise passed with an imported WAV. The soundfont case is covered by the service test.
