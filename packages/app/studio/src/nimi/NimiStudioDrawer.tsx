import css from "./NimiStudioDrawer.sass?inline"
import {createElement, replaceChildren} from "@opendaw/lib-jsx"
import {Bytes, Errors, Lifecycle, Option, RuntimeNotifier} from "@opendaw/lib-std"
import {Events, Files, Html} from "@opendaw/lib-dom"
import {Promises} from "@opendaw/lib-runtime"
import {ProjectBundle} from "@opendaw/studio-core"
import type {StudioService} from "@/service/StudioService"
import {NimiDrawerState, type NimiDrawerTab} from "./drawer-state"
import {extractProjectContext} from "./project-context"
import {type ProducerChatMessage, streamProducerTurn} from "./ai-producer"
import {generateMusicLoop} from "./ai-music"
import {inferAudioUploadMime, separateAudioStems} from "./ai-separate"
import {importAudioTracksToTimeline, toExactArrayBuffer} from "./timeline-import"
import {
    type ArchivedProjectEntry,
    deleteArchivedProject,
    listArchivedProjects,
    loadProjectBundleFromArchive,
    saveProjectBundleToArchive
} from "./project-archive"
import {onNimiScopeCleared, requestNimiRuntime} from "./session"

const className = Html.adoptStyleSheet(css, "NimiStudioDrawer")

type Construct = {
    readonly lifecycle: Lifecycle
    readonly service: StudioService
}

const QUICK_PROMPTS: ReadonlyArray<{ readonly label: string, readonly text: string }> = [
    {
        label: "Chord Progression",
        text: "Suggest an 8-bar chord progression with voicings and rhythmic placement suited to this project's BPM."
    },
    {
        label: "Arrangement Plan",
        text: "Propose a clear song arrangement structure (Intro, Verse, Build, Drop/Chorus, Outro) with bar numbers for my tracks."
    },
    {
        label: "Mix & EQ Check",
        text: "Give me a practical EQ, headroom, and dynamics checklist for the current instruments and tracks."
    },
    {
        label: "Synth Patch",
        text: "Design a warm synth patch recipe I can dial into openDAW's Vaporisateur or Tubular synth."
    }
]

export const NimiStudioDrawer = ({lifecycle, service}: Construct) => {
    let producerHistory: Array<ProducerChatMessage> = []
    let producerAbort: AbortController | null = null
    let musicAbort: AbortController | null = null
    let separateAbort: AbortController | null = null
    let previewObjectUrl: string | null = null
    let archivedProjects: ReadonlyArray<ArchivedProjectEntry> = []
    let archiveLoadedForSession = false
    let sessionEpoch = 0

    const contextPill: HTMLDivElement = <div className="context-pill"/> as HTMLDivElement
    const messagesContainer: HTMLDivElement = <div className="messages"/> as HTMLDivElement
    const producerInput: HTMLTextAreaElement = (
        <textarea rows={3} placeholder="Ask for chord ideas, arrangement plans, synth patches, or mix tips..."/>
    ) as HTMLTextAreaElement
    const producerStatus: HTMLDivElement = <div className="status-line"/> as HTMLDivElement
    const producerSendBtn: HTMLButtonElement = (
        <button className="primary-btn" type="button">Ask Producer</button>
    ) as HTMLButtonElement
    const producerStopBtn: HTMLButtonElement = (
        <button className="secondary-btn" type="button" disabled={true}>Stop</button>
    ) as HTMLButtonElement
    const producerClearBtn: HTMLButtonElement = (
        <button className="secondary-btn" type="button">Clear</button>
    ) as HTMLButtonElement

    // Audio AI controls
    const musicPromptInput: HTMLTextAreaElement = (
        <textarea rows={2} placeholder="e.g. 120 BPM warm analog house bassline and crisp percussion loop"/>
    ) as HTMLTextAreaElement
    const musicDurationSelect: HTMLSelectElement = (
        <select>
            <option value="8">8 seconds</option>
            <option value="16" selected={true}>16 seconds</option>
            <option value="30">30 seconds</option>
            <option value="60">60 seconds</option>
        </select>
    ) as HTMLSelectElement
    const musicInstrumentalCheckbox: HTMLInputElement = (
        <input type="checkbox" checked={true}/>
    ) as HTMLInputElement
    const musicLyricsInput: HTMLTextAreaElement = (
        <textarea rows={2} placeholder="Optional lyrics (ignored when Instrumental is checked)"/>
    ) as HTMLTextAreaElement
    const musicGenerateBtn: HTMLButtonElement = (
        <button className="primary-btn" type="button">Generate & Import to Timeline</button>
    ) as HTMLButtonElement
    const musicCancelBtn: HTMLButtonElement = (
        <button className="secondary-btn" type="button" disabled={true}>Cancel</button>
    ) as HTMLButtonElement
    const musicStatus: HTMLDivElement = <div className="status-line"/> as HTMLDivElement
    const musicPreviewWrap: HTMLDivElement = <div/> as HTMLDivElement

    const separateBtn: HTMLButtonElement = (
        <button className="primary-btn" type="button">Choose Audio & Separate Stems</button>
    ) as HTMLButtonElement
    const separateCancelBtn: HTMLButtonElement = (
        <button className="secondary-btn" type="button" disabled={true}>Cancel</button>
    ) as HTMLButtonElement
    const separateStatus: HTMLDivElement = <div className="status-line"/> as HTMLDivElement

    // Archive controls
    const archiveSaveBtn: HTMLButtonElement = (
        <button className="primary-btn" type="button">Save Current Project (.odb)</button>
    ) as HTMLButtonElement
    const archiveRefreshBtn: HTMLButtonElement = (
        <button className="secondary-btn" type="button">Refresh Archive</button>
    ) as HTMLButtonElement
    const archiveStatus: HTMLDivElement = <div className="status-line"/> as HTMLDivElement
    const archiveListEl: HTMLDivElement = <div className="archive-list"/> as HTMLDivElement

    const setStatus = (el: HTMLDivElement, text: string, tone: "normal" | "ok" | "error" = "normal"): void => {
        el.textContent = text
        el.className = tone === "normal" ? "status-line" : `status-line ${tone}`
    }

    const revokePreview = (): void => {
        if (previewObjectUrl !== null) {
            URL.revokeObjectURL(previewObjectUrl)
            previewObjectUrl = null
        }
        replaceChildren(musicPreviewWrap)
    }

    const refreshProjectContextBanner = (): void => {
        const ctx = extractProjectContext(service)
        if (!ctx.hasProject) {
            contextPill.textContent = "Project: None open (Local browser workspace)"
            archiveSaveBtn.disabled = true
            return
        }
        archiveSaveBtn.disabled = false
        contextPill.textContent =
            `Project: ${ctx.projectName} · ${ctx.bpm ?? "?"} BPM · ${ctx.signature ?? "4/4"} · ${ctx.tracks.length} track(s)`
    }

    const renderMessages = (streamingText?: string): void => {
        if (producerHistory.length === 0 && !streamingText) {
            replaceChildren(
                messagesContainer,
                <div className="empty-hint">
                    Ask the AI Music Producer for chord progressions, arrangement roadmaps, synth recipes, or mixing tips grounded on your active openDAW project.
                </div>
            )
            return
        }
        const nodes: Array<HTMLElement> = producerHistory.map(entry => (
            <div className={`msg ${entry.role}`}>{entry.text}</div>
        ) as HTMLElement)
        if (streamingText !== undefined) {
            nodes.push(<div className="msg assistant">{streamingText || "Thinking..."}</div> as HTMLElement)
        }
        replaceChildren(messagesContainer, ...nodes)
        messagesContainer.scrollTop = messagesContainer.scrollHeight
    }

    const renderArchiveList = (): void => {
        if (!archiveLoadedForSession) {
            replaceChildren(
                archiveListEl,
                <div className="status-line">
                    Choose Refresh Archive to load your saved .odb projects.
                </div>
            )
            return
        }
        if (archivedProjects.length === 0) {
            replaceChildren(
                archiveListEl,
                <div className="status-line">No projects archived on your Nimi PC yet.</div>
            )
            return
        }
        replaceChildren(
            archiveListEl,
            ...archivedProjects.map(entry => {
                const openBtn = <button className="secondary-btn" type="button">Open</button> as HTMLButtonElement
                const deleteBtn = <button className="danger-btn" type="button">Delete</button> as HTMLButtonElement
                openBtn.onclick = () => {void handleOpenArchived(entry)}
                deleteBtn.onclick = () => {void handleDeleteArchived(entry)}
                const savedLabel = new Date(entry.savedAt).toLocaleString()
                const sizeLabel = Bytes.toString(entry.sizeBytes)
                const metaParts = [sizeLabel, savedLabel]
                if (typeof entry.bpm === "number") {metaParts.unshift(`${entry.bpm} BPM`)}
                return (
                    <div className="archive-item">
                        <div className="archive-title">{entry.name}</div>
                        <div className="archive-meta">{metaParts.join(" · ")}</div>
                        <div className="row-actions">
                            {openBtn}
                            {deleteBtn}
                        </div>
                    </div>
                )
            })
        )
    }

    const handleSendProducer = async (overridePrompt?: string): Promise<void> => {
        if (producerAbort !== null) {return}
        const prompt = (overridePrompt ?? producerInput.value).trim()
        if (!prompt) {
            setStatus(producerStatus, "Enter a question or pick a quick prompt first.", "error")
            return
        }
        const epoch = sessionEpoch
        producerInput.value = ""
        const historyBefore = [...producerHistory]
        producerHistory = [...producerHistory, {role: "user", text: prompt}]
        renderMessages("")
        setStatus(producerStatus, "Streaming producer guidance...")
        producerAbort = new AbortController()
        producerSendBtn.disabled = true
        producerStopBtn.disabled = false

        const result = await streamProducerTurn({
            prompt,
            history: historyBefore,
            projectContext: extractProjectContext(service),
            signal: producerAbort.signal,
            onDelta: (_delta, accumulated) => {
                if (epoch === sessionEpoch) {renderMessages(accumulated)}
            }
        })

        producerAbort = null
        producerSendBtn.disabled = false
        producerStopBtn.disabled = true

        if (epoch !== sessionEpoch) {return}

        if (result.status === "connection-required") {
            producerHistory = historyBefore
            producerInput.value = prompt
            renderMessages()
            setStatus(producerStatus, "")
            return
        }
        if (result.status === "canceled") {
            if (result.partialText.trim().length > 0) {
                producerHistory = [...producerHistory, {role: "assistant", text: result.partialText}]
            }
            renderMessages()
            setStatus(producerStatus, "Generation stopped.")
            return
        }
        if (result.status === "failed") {
            if (result.partialText.trim().length > 0) {
                producerHistory = [...producerHistory, {role: "assistant", text: result.partialText}]
            }
            renderMessages()
            setStatus(producerStatus, result.error, "error")
            return
        }
        producerHistory = [...producerHistory, {role: "assistant", text: result.text}]
        renderMessages()
        const tokenNote = result.usage?.totalTokens ? ` (${result.usage.totalTokens} tokens)` : ""
        setStatus(producerStatus, `Done${tokenNote}.`, "ok")
    }

    const handleGenerateMusic = async (): Promise<void> => {
        if (musicAbort !== null) {return}
        const prompt = musicPromptInput.value.trim()
        if (!prompt) {
            setStatus(musicStatus, "Describe the style, mood, or instrumentation first.", "error")
            return
        }
        const durationSeconds = Number.parseInt(musicDurationSelect.value, 10) || 16
        const instrumental = musicInstrumentalCheckbox.checked
        const lyrics = instrumental ? "" : musicLyricsInput.value.trim()

        const epoch = sessionEpoch
        musicAbort = new AbortController()
        musicGenerateBtn.disabled = true
        musicCancelBtn.disabled = false
        setStatus(musicStatus, "Submitting music generation job to Nimi PC...")

        const result = await generateMusicLoop({
            prompt,
            lyrics,
            durationSeconds,
            instrumental,
            signal: musicAbort.signal,
            onProgress: ({status, progressPercent}) => {
                if (epoch !== sessionEpoch) {return}
                const pct = Number.isFinite(progressPercent) && progressPercent > 0
                    ? ` (${Math.round(progressPercent)}%)`
                    : ""
                setStatus(musicStatus, `Generating audio: ${status}${pct}...`)
            }
        })

        musicAbort = null
        musicGenerateBtn.disabled = false
        musicCancelBtn.disabled = true

        if (epoch !== sessionEpoch) {return}

        if (result.status === "connection-required") {
            setStatus(musicStatus, "")
            return
        }
        if (result.status === "canceled") {
            setStatus(musicStatus, "Music generation canceled.")
            return
        }
        if (result.status === "failed") {
            setStatus(musicStatus, result.error, "error")
            return
        }

        revokePreview()
        const previewBlob = new Blob([toExactArrayBuffer(result.bytes)], {type: result.mimeType || "audio/wav"})
        previewObjectUrl = URL.createObjectURL(previewBlob)
        const audioEl = <audio className="preview-player" controls={true} src={previewObjectUrl}/> as HTMLAudioElement
        replaceChildren(musicPreviewWrap, audioEl)

        setStatus(musicStatus, "Importing generated audio onto openDAW timeline...")
        const trackName = `AI Loop (${prompt.slice(0, 28)})`
        const imported = await importAudioTracksToTimeline(service, [{name: trackName, bytes: result.bytes}])
        if (imported.length === 0) {
            setStatus(musicStatus, "Audio generated (playable above), but could not decode into timeline.", "error")
            return
        }
        setStatus(musicStatus, `Imported "${trackName}" onto a new Tape track.`, "ok")
        refreshProjectContextBanner()
    }

    const handleSeparateStems = async (): Promise<void> => {
        if (separateAbort !== null) {return}
        const fileResult = await Promises.tryCatch(Files.open({
            types: [{
                description: "audio",
                accept: {"audio/*": [".wav", ".mp3", ".flac", ".m4a", ".ogg", ".aac", ".webm"]}
            }]
        }))
        if (fileResult.status === "rejected" || fileResult.value.length === 0) {return}
        const file = fileResult.value[0]
        const bytes = new Uint8Array(await file.arrayBuffer())
        const mimeType = inferAudioUploadMime(file.name, file.type)

        const epoch = sessionEpoch
        separateAbort = new AbortController()
        separateBtn.disabled = true
        separateCancelBtn.disabled = false
        setStatus(separateStatus, `Uploading "${file.name}" to Nimi Runtime...`)

        const result = await separateAudioStems({
            fileName: file.name,
            mimeType,
            bytes,
            includeInstrumentParts: true,
            signal: separateAbort.signal,
            onProgress: ({status, progressPercent}) => {
                if (epoch !== sessionEpoch) {return}
                const pct = Number.isFinite(progressPercent) && progressPercent > 0
                    ? ` (${Math.round(progressPercent)}%)`
                    : ""
                setStatus(separateStatus, `Separating stems: ${status}${pct}...`)
            }
        })

        separateAbort = null
        separateBtn.disabled = false
        separateCancelBtn.disabled = true

        if (epoch !== sessionEpoch) {return}

        if (result.status === "connection-required") {
            setStatus(separateStatus, "")
            return
        }
        if (result.status === "canceled") {
            setStatus(separateStatus, "Stem separation canceled.")
            return
        }
        if (result.status === "failed") {
            setStatus(separateStatus, result.error, "error")
            return
        }

        setStatus(separateStatus, `Importing ${result.stems.length} separated stem(s) into openDAW...`)
        const imported = await importAudioTracksToTimeline(
            service,
            result.stems.map(stem => ({name: stem.name, bytes: stem.bytes})),
            file.name.replace(/\.[^.]+$/u, "") || "Separated Stems"
        )
        if (imported.length === 0) {
            setStatus(separateStatus, "Stems separated, but audio decoding failed.", "error")
            return
        }
        setStatus(separateStatus, `Imported ${imported.length} stem track(s) into your project.`, "ok")
        refreshProjectContextBanner()
    }

    const handleRefreshArchive = async (): Promise<void> => {
        const epoch = sessionEpoch
        const guard = await requestNimiRuntime({
            feature: "Nimi PC Project Archive",
            action: "storage"
        })
        if (!guard.ok) {
            if (epoch === sessionEpoch) {setStatus(archiveStatus, "")}
            return
        }
        if (epoch !== sessionEpoch) {return}
        setStatus(archiveStatus, "Loading Nimi PC project archive...")
        try {
            const loaded = await listArchivedProjects(guard.scope.client.storage)
            if (epoch !== sessionEpoch) {return}
            archivedProjects = loaded
            archiveLoadedForSession = true
            renderArchiveList()
            setStatus(archiveStatus, `${archivedProjects.length} archived project(s) on Nimi PC.`, "ok")
        } catch (error) {
            if (epoch !== sessionEpoch) {return}
            setStatus(
                archiveStatus,
                `Could not load Nimi PC archive: ${error instanceof Error ? error.message : String(error)}`,
                "error"
            )
        }
    }

    const handleSaveToArchive = async (): Promise<void> => {
        if (!service.hasProfile) {
            setStatus(archiveStatus, "Open or create a project first before archiving to Nimi PC.", "error")
            return
        }
        const epoch = sessionEpoch
        const guard = await requestNimiRuntime({
            feature: "Save Project to Nimi PC Archive",
            action: "storage"
        })
        if (!guard.ok) {
            if (epoch === sessionEpoch) {setStatus(archiveStatus, "")}
            return
        }
        if (epoch !== sessionEpoch) {return}
        archiveSaveBtn.disabled = true
        setStatus(archiveStatus, "Encoding .odb bundle and saving to Nimi PC...")
        try {
            const profile = service.profile
            const ctx = extractProjectContext(service)
            const arrayBuffer = await ProjectBundle.encode(profile, () => undefined)
            if (epoch !== sessionEpoch) {return}
            const saved = await saveProjectBundleToArchive(guard.scope.client.storage, {
                name: profile.meta.name || "Untitled",
                bundleBytes: new Uint8Array(arrayBuffer),
                bpm: ctx.bpm,
                trackCount: ctx.tracks.length
            })
            if (epoch !== sessionEpoch) {return}
            archivedProjects = saved.projects
            archiveLoadedForSession = true
            renderArchiveList()
            setStatus(
                archiveStatus,
                `Confirmed saved "${saved.entry.name}" (${Bytes.toString(saved.entry.sizeBytes)}) to Nimi PC.`,
                "ok"
            )
        } catch (error) {
            if (epoch !== sessionEpoch) {return}
            setStatus(
                archiveStatus,
                `Archive save failed (local project untouched): ${error instanceof Error ? error.message : String(error)}`,
                "error"
            )
        } finally {
            refreshProjectContextBanner()
        }
    }

    const handleOpenArchived = async (entry: ArchivedProjectEntry): Promise<void> => {
        const epoch = sessionEpoch
        const guard = await requestNimiRuntime({
            feature: "Open Archived Project from Nimi PC",
            action: "storage"
        })
        if (!guard.ok) {
            if (epoch === sessionEpoch) {setStatus(archiveStatus, "")}
            return
        }
        if (epoch !== sessionEpoch) {return}
        if (!await service.projectProfileService.approveLosingChanges()) {return}
        if (epoch !== sessionEpoch) {return}
        setStatus(archiveStatus, `Loading "${entry.name}" from Nimi PC...`)
        try {
            const bytes = await loadProjectBundleFromArchive(guard.scope.client.storage, entry)
            if (epoch !== sessionEpoch) {return}
            const exclude = service.projectProfileService.getValue().map(({uuid}) => uuid).unwrapOrUndefined()
            const profile = await ProjectBundle.decode(service, toExactArrayBuffer(bytes), exclude)
            if (epoch !== sessionEpoch) {return}
            service.projectProfileService.setValue(Option.wrap(profile))
            setStatus(archiveStatus, `Opened "${entry.name}" from Nimi PC.`, "ok")
            refreshProjectContextBanner()
        } catch (error) {
            if (epoch !== sessionEpoch) {return}
            if (!Errors.isAbort(error)) {
                setStatus(
                    archiveStatus,
                    `Could not open "${entry.name}": ${error instanceof Error ? error.message : String(error)}`,
                    "error"
                )
            }
        }
    }

    const handleDeleteArchived = async (entry: ArchivedProjectEntry): Promise<void> => {
        const epoch = sessionEpoch
        const approved = await RuntimeNotifier.approve({
            headline: "Delete Archived Project?",
            message: `Remove "${entry.name}" from your Nimi PC project archive?`,
            approveText: "Delete",
            cancelText: "Cancel"
        })
        if (!approved || epoch !== sessionEpoch) {return}
        const guard = await requestNimiRuntime({
            feature: "Delete Archived Project",
            action: "storage"
        })
        if (!guard.ok) {
            if (epoch === sessionEpoch) {setStatus(archiveStatus, "")}
            return
        }
        if (epoch !== sessionEpoch) {return}
        setStatus(archiveStatus, `Removing "${entry.name}"...`)
        try {
            const nextProjects = await deleteArchivedProject(guard.scope.client.storage, entry.id)
            if (epoch !== sessionEpoch) {return}
            archivedProjects = nextProjects
            archiveLoadedForSession = true
            renderArchiveList()
            setStatus(archiveStatus, `Deleted "${entry.name}" from Nimi PC archive.`, "ok")
        } catch (error) {
            if (epoch !== sessionEpoch) {return}
            setStatus(
                archiveStatus,
                `Delete failed: ${error instanceof Error ? error.message : String(error)}`,
                "error"
            )
        }
    }

    producerSendBtn.onclick = () => {void handleSendProducer()}
    producerStopBtn.onclick = () => {producerAbort?.abort()}
    producerClearBtn.onclick = () => {
        producerAbort?.abort()
        producerHistory = []
        renderMessages()
        setStatus(producerStatus, "")
    }
    producerInput.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault()
            void handleSendProducer()
        }
    })

    musicGenerateBtn.onclick = () => {void handleGenerateMusic()}
    musicCancelBtn.onclick = () => {musicAbort?.abort()}
    musicInstrumentalCheckbox.onchange = () => {
        musicLyricsInput.disabled = musicInstrumentalCheckbox.checked
    }
    musicLyricsInput.disabled = true

    separateBtn.onclick = () => {void handleSeparateStems()}
    separateCancelBtn.onclick = () => {separateAbort?.abort()}

    archiveSaveBtn.onclick = () => {void handleSaveToArchive()}
    archiveRefreshBtn.onclick = () => {void handleRefreshArchive()}

    const producerTabBtn = <button className="tab-btn" type="button">Producer</button> as HTMLButtonElement
    const audioTabBtn = <button className="tab-btn" type="button">Audio AI</button> as HTMLButtonElement
    const archiveTabBtn = <button className="tab-btn" type="button">PC Archive</button> as HTMLButtonElement

    const producerPane: HTMLDivElement = (
        <div className="pane">
            <div className="card">
                <div className="slot-row">
                    <span className="slot-label">Producer Model</span>
                    <nimi-model-pill slot-id="producer"/>
                </div>
                {contextPill}
                <div className="quick-prompts">
                    {QUICK_PROMPTS.map(item => {
                        const chip = <button type="button">{item.label}</button> as HTMLButtonElement
                        chip.onclick = () => {void handleSendProducer(item.text)}
                        return chip
                    })}
                </div>
            </div>
            {messagesContainer}
            {producerInput}
            <div className="row-actions">
                {producerSendBtn}
                {producerStopBtn}
                {producerClearBtn}
            </div>
            {producerStatus}
        </div>
    ) as HTMLDivElement

    const audioPane: HTMLDivElement = (
        <div className="pane">
            <div className="card">
                <div className="slot-row">
                    <span className="slot-label">AI Loop & Backing Track (Optional)</span>
                    <nimi-model-pill slot-id="compose"/>
                </div>
                <span className="field-label">Prompt</span>
                {musicPromptInput}
                <div className="inline-row">
                    <span className="field-label">Duration</span>
                    {musicDurationSelect}
                </div>
                <label className="inline-row" style={{cursor: "pointer"}}>
                    <span className="field-label">Instrumental only</span>
                    {musicInstrumentalCheckbox}
                </label>
                {musicLyricsInput}
                <div className="row-actions">
                    {musicGenerateBtn}
                    {musicCancelBtn}
                </div>
                {musicStatus}
                {musicPreviewWrap}
            </div>
            <div className="card">
                <div className="slot-row">
                    <span className="slot-label">AI Stem Separator (Optional)</span>
                    <nimi-model-pill slot-id="separate"/>
                </div>
                <div className="status-line">
                    Split an audio file into vocals, drums, bass, other, and background tracks via Nimi Runtime and place them directly on the openDAW timeline.
                </div>
                <div className="row-actions">
                    {separateBtn}
                    {separateCancelBtn}
                </div>
                {separateStatus}
            </div>
        </div>
    ) as HTMLDivElement

    const archivePane: HTMLDivElement = (
        <div className="pane">
            <div className="card">
                <div className="status-line">
                    Save and restore self-contained .odb project bundles in your Nimi PC archive. Local browser projects stay on this device until you choose Save.
                </div>
                <div className="row-actions">
                    {archiveSaveBtn}
                    {archiveRefreshBtn}
                </div>
                {archiveStatus}
            </div>
            {archiveListEl}
        </div>
    ) as HTMLDivElement

    const syncTab = (tab: NimiDrawerTab): void => {
        producerTabBtn.classList.toggle("active", tab === "producer")
        audioTabBtn.classList.toggle("active", tab === "audio")
        archiveTabBtn.classList.toggle("active", tab === "archive")
        producerPane.classList.toggle("hidden", tab !== "producer")
        audioPane.classList.toggle("hidden", tab !== "audio")
        archivePane.classList.toggle("hidden", tab !== "archive")
        refreshProjectContextBanner()
    }

    producerTabBtn.onclick = () => NimiDrawerState.activeTab.setValue("producer")
    audioTabBtn.onclick = () => NimiDrawerState.activeTab.setValue("audio")
    archiveTabBtn.onclick = () => NimiDrawerState.activeTab.setValue("archive")

    const closeBtn = <button className="close-btn" type="button" title="Close AI Studio">✕</button> as HTMLButtonElement
    closeBtn.onclick = () => NimiDrawerState.close()

    const drawer: HTMLElement = (
        <aside className={`${className} closed`} data-nimi-keyboard-guard="true" aria-label="Nimi AI Producer Studio">
            <div className="drawer-header">
                <div className="title-group">
                    <h4>Nimi AI Producer Studio</h4>
                    <span className="subtitle">Arrangement · Audio AI · Nimi PC Archive</span>
                </div>
                {closeBtn}
            </div>
            <div className="drawer-tabs">
                {producerTabBtn}
                {audioTabBtn}
                {archiveTabBtn}
            </div>
            <div className="drawer-body">
                {producerPane}
                {audioPane}
                {archivePane}
            </div>
        </aside>
    ) as HTMLElement

    // Strictly isolate keyboard events inside the AI drawer from DAW transport & global shortcuts.
    const stopKeyPropagation = (event: KeyboardEvent): void => {
        event.stopPropagation()
    }

    lifecycle.ownAll(
        Events.subscribe(drawer, "keydown", stopKeyPropagation),
        Events.subscribe(drawer, "keyup", stopKeyPropagation),
        Events.subscribe(drawer, "keypress", stopKeyPropagation),
        NimiDrawerState.isOpen.catchupAndSubscribe(owner => {
            drawer.classList.toggle("closed", !owner.getValue())
            if (owner.getValue()) {
                refreshProjectContextBanner()
            }
        }),
        NimiDrawerState.activeTab.catchupAndSubscribe(owner => syncTab(owner.getValue())),
        service.projectProfileService.catchupAndSubscribe(() => refreshProjectContextBanner()),
        {
            terminate: onNimiScopeCleared(() => {
                // Clear private Nimi session caches (AI chat transcript, audio previews, PC archive list)
                // on explicit sign-out, revocation, or account switch; never wipe active DAW project or audio engine state.
                sessionEpoch += 1
                producerAbort?.abort()
                musicAbort?.abort()
                separateAbort?.abort()
                producerHistory = []
                renderMessages()
                setStatus(producerStatus, "")
                revokePreview()
                setStatus(musicStatus, "")
                setStatus(separateStatus, "")
                archivedProjects = []
                archiveLoadedForSession = false
                renderArchiveList()
                setStatus(archiveStatus, "")
            })
        },
        {terminate: () => revokePreview()}
    )

    renderMessages()
    renderArchiveList()
    refreshProjectContextBanner()
    return drawer
}
