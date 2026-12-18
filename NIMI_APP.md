# openDAW Studio

openDAW Studio is an open-source digital audio workstation (DAW) for Nimi Desktop and Hosted Web. Compose with built-in synthesizers, drum machines, samplers, MIDI effects, and studio audio effects; sequence and mix on the timeline; export mixdowns, stems, or `.odb` project bundles; and use Nimi AI for arrangement coaching, optional loop generation, stem separation, and Nimi PC project archiving.

## First steps

1. Open openDAW Studio and click **New Project** (or **Open Bundle** to load an existing `.odb` bundle).
2. Compose, sequence, play, mix, and export immediately in Guest mode—no sign-in is required for core DAW workflows.
3. Click **AI Studio** in the top header to open the collapsible **Nimi AI Producer Studio** drawer for arrangement coaching (`producer`), optional audio loop generation (`compose`), stem separation (`separate`), or saving and opening `.odb` project archives on your Nimi PC.

## Models and configuration

All AI model routing and credentials are managed in Nimi Center on your Nimi PC. openDAW never requests or stores third-party API keys.

- **AI Music Producer & Arranger (`producer`, required for AI):** Text model for chord progressions, arrangement structures, BPM/key ideas, and mixing or synthesis guidance grounded on the active project.
- **AI Loop & Backing Track Generator (`compose`, optional):** Music generation model (`music.generate`) that creates audio loops or backing tracks and imports them directly as a new Tape track.
- **AI Stem Separator (`separate`, optional):** Audio separation model (`audio.separate`) that splits an imported audio file into vocals, background, drums, bass, and other stems as separate Tape tracks (also accessible via **Import → Neural Demux...**).

## Data handling and storage

- **Guest / local working projects:** Projects, samples, soundfonts, and templates created locally stay inside your browser's Origin Private File System (OPFS) and are never silently uploaded when you connect Nimi.
- **Nimi PC Project Archive:** In the **Archive** tab of the Nimi AI Producer Studio drawer, you can explicitly save the active project as a self-contained `.odb` bundle into your Nimi PC Runtime managed storage (`assets`) and open or delete archived projects later.
- **Sign-out or revocation:** Disconnecting or switching accounts immediately cancels any in-flight AI generations or stem separation jobs and clears authenticated archive listings and session history from memory.

## Known limitations

- **Cross-origin isolation required:** openDAW's real-time WebAssembly DSP engine and AudioWorklet require `SharedArrayBuffer` (enabled via `cross_origin_isolation: true`).
- **WebCLAP plugin UI frames:** External WebCLAP plugin UI frames that depend on Service Worker registration are disabled in Nimi carriers.
- **Optional music and stem models:** Loop generation (`compose`) and stem separation (`separate`) require a matching capability model configured in Nimi Center; core DAW editing and AI Producer coaching remain available without them.
- **Separate Desktop and Web partitions:** Desktop (`managed-web`) and Hosted Web (`web`) use separate Nimi Runtime storage partitions. Use **Save Bundle File to Disk...** (`.odb`) to move a copy between environments.

## Help and source

- Upstream project: https://github.com/andremichelle/openDAW
- Nimi adaptation repository: https://github.com/nimiplatform/openDAW
- Issue tracker and support: https://github.com/nimiplatform/openDAW/issues
