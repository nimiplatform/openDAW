import {Option, UUID} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AudioContentFactory, Project, ProjectMeta, ProjectProfile} from "@opendaw/studio-core"
import {InstrumentFactories, Sample, SampleLoader} from "@opendaw/studio-adapters"
import {AudioFileBox} from "@opendaw/studio-boxes"
import type {StudioService} from "@/service/StudioService"

export type TimelineAudioTrackInput = {
    readonly name: string
    readonly bytes: Uint8Array
}

export const toExactArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
    const buffer = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(buffer).set(bytes)
    return buffer
}

export const importAudioTracksToTimeline = async (
    service: StudioService,
    tracks: ReadonlyArray<TimelineAudioTrackInput>,
    defaultProjectName: string = "AI Session"
): Promise<ReadonlyArray<{ readonly name: string, readonly sample: Sample }>> => {
    if (tracks.length === 0) {return []}
    if (!service.hasProfile) {
        service.projectProfileService.setValue(Option.wrap(
            new ProjectProfile(
                UUID.generate(),
                Project.new(service),
                ProjectMeta.init(defaultProjectName),
                Option.None
            )
        ))
    }

    const project = service.project
    const sampleService = service.sampleService
    const imported: Array<{ readonly name: string, readonly sample: Sample }> = []

    for (const track of tracks) {
        const importResult = await Promises.tryCatch(sampleService.importFile({
            name: track.name,
            arrayBuffer: toExactArrayBuffer(track.bytes)
        }))
        if (importResult.status === "rejected") {
            console.warn(`[NimiAudioImport] Failed to import '${track.name}'`, importResult.error)
            continue
        }
        const sample = importResult.value
        await Promises.tryCatch(SampleLoader.loaded(service.sampleManager.getOrCreate(UUID.parse(sample.uuid))))
        imported.push({name: track.name, sample})
    }

    if (imported.length === 0) {return []}

    const {editing, boxGraph, api} = project
    editing.modify(() => {
        for (const {name, sample} of imported) {
            const {trackBox, instrumentBox} = api.createInstrument(InstrumentFactories.Tape)
            instrumentBox.label.setValue(name)
            const uuid = UUID.parse(sample.uuid)
            const audioFileBox = boxGraph.findBox<AudioFileBox>(uuid)
                .unwrapOrElse(() => AudioFileBox.create(boxGraph, uuid, box => {
                    box.fileName.setValue(name)
                    box.startInSeconds.setValue(0)
                    box.endInSeconds.setValue(sample.duration)
                }))
            AudioContentFactory.createNotStretchedRegion({
                boxGraph,
                sample,
                audioFileBox,
                position: 0,
                targetTrack: trackBox
            })
        }
    })

    return imported
}
