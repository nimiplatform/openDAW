import type {StudioService} from "@/service/StudioService"

export type ProjectTrackSummary = {
    readonly label: string
    readonly type: string
    readonly muted: boolean
    readonly soloed: boolean
}

export type ProjectMusicalContext = {
    readonly hasProject: boolean
    readonly projectName: string
    readonly bpm: number | null
    readonly signature: string | null
    readonly loopEnabled: boolean
    readonly tracks: ReadonlyArray<ProjectTrackSummary>
}

export const extractProjectContext = (service: StudioService | null | undefined): ProjectMusicalContext => {
    if (!service || !service.hasProfile) {
        return {
            hasProject: false,
            projectName: "No open project",
            bpm: null,
            signature: null,
            loopEnabled: false,
            tracks: []
        }
    }
    try {
        const profile = service.profile
        const {project, meta} = profile
        const bpm = Number.isFinite(project.timelineBox.bpm.getValue())
            ? Math.round(project.timelineBox.bpm.getValue() * 10) / 10
            : null
        const nominator = project.timelineBox.signature.nominator.getValue()
        const denominator = project.timelineBox.signature.denominator.getValue()
        const signature = nominator > 0 && denominator > 0 ? `${nominator}/${denominator}` : null
        const loopEnabled = project.timelineBox.loopArea.enabled.getValue()
        const tracks: Array<ProjectTrackSummary> = project.rootBoxAdapter.audioUnits.adapters()
            .filter(unit => !unit.isOutput)
            .slice(0, 24)
            .map(unit => ({
                label: unit.label || unit.type || "Track",
                type: String(unit.type ?? "instrument"),
                muted: unit.box.mute.getValue(),
                soloed: unit.box.solo.getValue()
            }))
        return {
            hasProject: true,
            projectName: meta.name || "Untitled",
            bpm,
            signature,
            loopEnabled,
            tracks
        }
    } catch {
        return {
            hasProject: false,
            projectName: "Untitled",
            bpm: null,
            signature: null,
            loopEnabled: false,
            tracks: []
        }
    }
}

export const buildProducerSystemPrompt = (context: ProjectMusicalContext): string => {
    const lines = [
        "You are an expert AI Music Producer, Arranger, Sound Designer, and Mixing Coach embedded inside openDAW Studio.",
        "Give concrete, musically actionable advice (chord progressions with bar counts, BPM/key ideas, arrangement sections, synth patch parameters for openDAW instruments like Vaporisateur, Tubular, Nano, OpenDrum, and practical EQ/compression/reverb tips).",
        "Be concise, structured, and grounded in the active project state below."
    ]
    if (!context.hasProject) {
        lines.push("Active openDAW project: none open yet (user is on the Dashboard or planning a new track).")
        return lines.join("\n")
    }
    const trackSummary = context.tracks.length > 0
        ? context.tracks.map(track => {
            const flags = [track.muted ? "muted" : "", track.soloed ? "solo" : ""].filter(Boolean).join(", ")
            return `- ${track.label} (${track.type}${flags ? `, ${flags}` : ""})`
        }).join("\n")
        : "- No instrument or audio tracks yet"
    lines.push(
        `Active openDAW project: "${context.projectName}"`,
        `Tempo: ${context.bpm ?? "unknown"} BPM | Time Signature: ${context.signature ?? "4/4"} | Loop: ${context.loopEnabled ? "on" : "off"}`,
        `Tracks (${context.tracks.length}):\n${trackSummary}`
    )
    return lines.join("\n")
}
