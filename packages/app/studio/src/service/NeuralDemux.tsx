import {DefaultObservableValue, isAbsent, RuntimeNotifier} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {Files} from "@opendaw/lib-dom"
import {StudioService} from "@/service/StudioService"
import {inferAudioUploadMime, separateAudioStems} from "@/nimi/ai-separate"
import {importAudioTracksToTimeline} from "@/nimi/timeline-import"

/**
 * Stem separation routed through Nimi Runtime `audio.separate` (`separate` slot)
 * instead of bundling heavy browser ONNX Runtime WASM binaries.
 */
export namespace NeuralDemux {
    export const run = async (service: StudioService): Promise<void> => {
        const approved = await RuntimeNotifier.approve({
            headline: "AI Stem Separator (Nimi)",
            message: "Uses your Nimi PC audio.separate model to split an audio file into vocals, drums, bass, other, and background tracks in openDAW.",
            approveText: "Browse Audio...",
            cancelText: "Cancel"
        })
        if (!approved) {return}
        const fileResult = await Promises.tryCatch(Files.open({
            types: [{
                description: "audio",
                accept: {"audio/*": [".wav", ".mp3", ".flac", ".m4a", ".ogg", ".aac", ".webm"]}
            }]
        }))
        if (fileResult.status === "rejected") {return}
        const fileMaybe = fileResult.value.at(0)
        if (isAbsent(fileMaybe)) {return}

        const bytes = new Uint8Array(await fileMaybe.arrayBuffer())
        const mimeType = inferAudioUploadMime(fileMaybe.name, fileMaybe.type)
        const progress = new DefaultObservableValue<number>(0)
        const controller = new AbortController()
        const progressDialog = RuntimeNotifier.progress({
            headline: "Separating Stems via Nimi",
            message: `Uploading "${fileMaybe.name}"...`,
            progress,
            cancel: () => controller.abort()
        })

        const result = await separateAudioStems({
            fileName: fileMaybe.name,
            mimeType,
            bytes,
            includeInstrumentParts: true,
            signal: controller.signal,
            onProgress: ({status, progressPercent}) => {
                progressDialog.message = `Separating stems (${status})...`
                if (Number.isFinite(progressPercent)) {
                    progress.setValue(Math.max(0, Math.min(1, progressPercent / 100)))
                }
            }
        })
        progressDialog.terminate()

        if (result.status === "connection-required" || result.status === "canceled") {
            return
        }
        if (result.status === "failed") {
            RuntimeNotifier.notify({message: result.error, icon: "Warning"})
            return
        }

        const importDialog = RuntimeNotifier.progress({
            headline: "Importing Separated Stems",
            message: `Adding ${result.stems.length} stem track(s)...`
        })
        const imported = await importAudioTracksToTimeline(
            service,
            result.stems.map(stem => ({name: stem.name, bytes: stem.bytes})),
            fileMaybe.name.replace(/\.[^.]+$/u, "") || "Separated Stems"
        )
        importDialog.terminate()

        if (imported.length === 0) {
            RuntimeNotifier.notify({message: "Could not decode separated stems.", icon: "Warning"})
            return
        }
        RuntimeNotifier.notify({
            message: `Imported ${imported.length} separated stem track(s).`,
            icon: "Checkbox"
        })
    }
}
