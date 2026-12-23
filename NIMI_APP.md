# openDAW Studio

Arrange audio clips on a browser timeline, adjust the mix and export a WAV. Save a project here to pick up the session later.

## Try it on Hosted Web

1. Choose **New Project**. Drag a WAV file onto the timeline to create an audio track. Add another clip to hear the two together.
2. Play the arrangement and adjust a fader. Use **Save As** to name the project and reopen it from the dashboard.
3. Choose **Export** → **Mixdown**. Check the range and audio settings, then export and save the WAV.

## Data and limits

Editing works without sign-in in a browser that supports cross-origin isolation, AudioWorklet and WebAssembly. Audio latency depends on your setup. External WebCLAP interfaces that require a service worker are unavailable here.

Local projects and samples use browser storage. Keep a separate .odb project bundle before clearing site data. A WAV contains the mix, not the editable tracks. Online sound libraries use external services. The app may collect usage and crash diagnostics. Optional PC archives and AI tools require sign-in and a connected Nimi PC. Model actions also need a compatible model.

## Help

[Report an issue](https://github.com/nimiplatform/openDAW/issues) · [Upstream project](https://github.com/andremichelle/openDAW)
