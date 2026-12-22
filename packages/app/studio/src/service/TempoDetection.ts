import {Nullable, RuntimeNotifier} from "@opendaw/lib-std"
import {AudioData} from "@opendaw/lib-dsp"
import {WasmBpmDetector} from "@opendaw/studio-core"
import {WasmAssets} from "@/audio/WasmAssets"

export namespace TempoDetection {
    /**
     * Run local WASM BPM detection using openDAW's built-in `stretch_wasm.wasm`
     * analyzer instead of bundling browser ONNX Runtime binaries.
     */
    export const runOne = async (audio: Float32Array,
                                 sampleRate: number,
                                 sampleName: string): Promise<Nullable<number>> => {
        const dialog = RuntimeNotifier.progress({
            headline: `Detecting tempo: ${sampleName}`,
            message: "Analyzing pulse via local WASM engine..."
        })
        try {
            const audioData = AudioData.create(sampleRate, audio.length, 1)
            audioData.frames[0].set(audio)
            const detector = new WasmBpmDetector(WasmAssets.urls.stretch)
            const detected = await detector.detect(audioData, () => undefined)
            if (detected.isEmpty()) {
                RuntimeNotifier.notify({
                    message: `Could not detect a steady tempo for "${sampleName}".`,
                    icon: "Warning"
                })
                return null
            }
            return detected.unwrap()
        } catch (error) {
            console.warn(error)
            RuntimeNotifier.notify({message: "Tempo detection failed.", icon: "Warning"})
            return null
        } finally {
            dialog.terminate()
        }
    }
}
