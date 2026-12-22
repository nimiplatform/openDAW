import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {BoxGraph} from "@opendaw/lib-box"
import {isDefined, RuntimeNotification, RuntimeNotifier, UUID} from "@opendaw/lib-std"
import {PPQN, TimeBase} from "@opendaw/lib-dsp"
import {AudioFileBox, AudioRegionBox, SoundfontFileBox, TrackBox, ValueEventCollectionBox} from "@opendaw/studio-boxes"
import {BpmDetector, ProjectSkeleton, Sample, Soundfont, TrackType} from "@opendaw/studio-adapters"
import {AssetService} from "./AssetService"
import {FactoryCatalog} from "./FactoryCatalog"
import {FilePickerAcceptTypes} from "./FilePickerAcceptTypes"
import {SampleService} from "./samples/SampleService"
import {SampleStorage} from "./samples/SampleStorage"
import {SoundfontService} from "./soundfont/SoundfontService"
import {SoundfontStorage} from "./soundfont/SoundfontStorage"

// Reproduces live error 1096 (TypeError: Failed to fetch). Opening a project runs replaceMissingFiles, which
// awaits the stock catalog over the network. A rejected fetch escaped all the way out of
// ProjectProfileService.load, leaving the "Loading..." monolog on screen forever. The catalog must not be
// degraded to an empty list either: every stock asset would then look missing and open a browse dialog.

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

const approvals: Array<string> = []
RuntimeNotifier.install({
    info: async () => {},
    approve: async (request: RuntimeNotification.ApproveRequest) => {
        approvals.push(request.message)
        return false
    },
    progress: () => ({message: "", terminate: () => {}}),
    notify: () => {}
})

class TestSampleService extends AssetService<Sample, void> {
    protected readonly nameSingular: string = "Sample"
    protected readonly namePlural: string = "Samples"
    protected readonly boxType = AudioFileBox
    protected readonly filePickerOptions: FilePickerOptions = FilePickerAcceptTypes.WavFiles

    constructor(readonly catalog: () => Promise<ReadonlyArray<Sample>>) {super()}

    acceptsFile(): boolean {return true}

    async importFile(): Promise<Sample> {return Promise.reject("not expected")}

    protected async collectAllFiles(): Promise<ReadonlyArray<Sample>> {return this.catalog()}
}

const createGraphWithMissingFile = () => {
    const {boxGraph, mandatoryBoxes: {primaryAudioUnitBox}} =
        ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
    boxGraph.beginTransaction()
    const trackBox = TrackBox.create(boxGraph, UUID.generate(), box => {
        box.type.setValue(TrackType.Audio)
        box.tracks.refer(primaryAudioUnitBox.tracks)
        box.target.refer(primaryAudioUnitBox)
    })
    const audioFileBox = AudioFileBox.create(boxGraph, UUID.generate(), box => {
        box.fileName.setValue("missing.wav")
        box.endInSeconds.setValue(1.0)
    })
    const events = ValueEventCollectionBox.create(boxGraph, UUID.generate())
    AudioRegionBox.create(boxGraph, UUID.generate(), box => {
        box.position.setValue(0)
        box.duration.setValue(PPQN.Bar)
        box.loopDuration.setValue(PPQN.Bar)
        box.timeBase.setValue(TimeBase.Musical)
        box.regions.refer(trackBox.regions)
        box.file.refer(audioFileBox)
        box.events.refer(events.owners)
    })
    boxGraph.endTransaction()
    return boxGraph
}

const manager = {invalidate: () => {}}

describe("replaceMissingFiles with an unreachable catalog (live error 1096)", () => {
    it("resolves instead of rejecting when the catalog fetch fails", async () => {
        approvals.length = 0
        const service = new TestSampleService(() => Promise.reject(new TypeError("Failed to fetch")))
        await expect(service.replaceMissingFiles(createGraphWithMissingFile(), manager)).resolves.toBeUndefined()
    })

    it("does not report stock assets as missing when the catalog is unreachable", async () => {
        approvals.length = 0
        const service = new TestSampleService(() => Promise.reject(new TypeError("Failed to fetch")))
        await service.replaceMissingFiles(createGraphWithMissingFile(), manager)
        expect(approvals).toEqual([])
    })

    it("still asks about a genuinely missing file when the catalog is reachable", async () => {
        approvals.length = 0
        const service = new TestSampleService(() => Promise.resolve([]))
        await service.replaceMissingFiles(createGraphWithMissingFile(), manager)
        expect(approvals).toHaveLength(1)
        expect(approvals[0]).toContain("missing.wav")
    })

    // offline the catalogue may never arrive: a project without such files must not wait for it
    it("does not ask for the catalog when the project has no such files", async () => {
        let asked = false
        const service = new TestSampleService(() => {
            asked = true
            return new Promise(() => {})
        })
        const {boxGraph} = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
        await expect(service.replaceMissingFiles(boxGraph, manager)).resolves.toBeUndefined()
        expect(asked).toBe(false)
    })
})

describe("project assets already in local storage", () => {
    const sample: Sample = {
        uuid: UUID.toString(UUID.generate()), name: "Take.wav", duration: 2, sample_rate: 48000, bpm: 0, origin: "import"
    }
    const soundfont: Soundfont = {
        uuid: UUID.toString(UUID.generate()), name: "Piano.sf2", size: 128, url: "", license: "", origin: "import"
    }
    const project = (samples: ReadonlyArray<Sample>, fonts: ReadonlyArray<Soundfont>) => {
        const graph = new BoxGraph()
        graph.beginTransaction()
        for (const file of samples) {
            AudioFileBox.create(graph, UUID.parse(file.uuid), box => box.fileName.setValue(file.name))
        }
        for (const file of fonts) {
            SoundfontFileBox.create(graph, UUID.parse(file.uuid), box => box.fileName.setValue(file.name))
        }
        graph.endTransaction()
        return graph
    }
    beforeEach(() => {
        approvals.length = 0
        vi.stubGlobal("AudioContext", class {})
    })
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it("opens a local recording and soundfont while both factory indexes remain pending", async () => {
        const samples = vi.spyOn(FactoryCatalog.get(), "samples").mockReturnValue(new Promise(() => {}))
        const fonts = vi.spyOn(FactoryCatalog.get(), "soundfonts").mockReturnValue(new Promise(() => {}))
        vi.spyOn(SampleStorage.get(), "list").mockResolvedValue([sample])
        vi.spyOn(SoundfontStorage.get(), "list").mockResolvedValue([soundfont])
        const graph = project([sample], [soundfont])
        const soundfonts = new SoundfontService()
        await new SampleService(new AudioContext(), BpmDetector.Unknown).replaceMissingFiles(graph, manager)
        await soundfonts.replaceMissingFiles(graph, manager)
        expect(samples).not.toHaveBeenCalled()
        expect(fonts).toHaveBeenCalledTimes(1) // Background prefetch only.
        expect(approvals).toEqual([])
    }, 1000)

    it("checks unresolved UUIDs against the factory and only prompts for genuinely missing samples", async () => {
        const stock: Sample = {...sample, uuid: UUID.toString(UUID.generate()), origin: "openDAW"}
        const invalid: Sample = {...sample, uuid: UUID.toString(UUID.generate()), name: "Broken.wav", duration: 0}
        vi.spyOn(SampleStorage.get(), "list").mockResolvedValue([sample, invalid])
        const remove = vi.spyOn(SampleStorage.get(), "deleteItem").mockResolvedValue()
        const samples = vi.spyOn(FactoryCatalog.get(), "samples").mockResolvedValue([stock])
        const service = new SampleService(new AudioContext(), BpmDetector.Unknown)
        await service.replaceMissingFiles(project([sample, stock, invalid], []), manager)
        expect(samples).toHaveBeenCalledOnce()
        expect(approvals).toEqual([expect.stringContaining(invalid.name)])
        expect(remove).not.toHaveBeenCalled()
    })

    it("preserves factory soundfonts and prompts for a missing soundfont with a different UUID", async () => {
        const stock: Soundfont = {...soundfont, uuid: UUID.toString(UUID.generate()), origin: "openDAW"}
        const missing: Soundfont = {...soundfont, uuid: UUID.toString(UUID.generate()), name: "Missing.sf2"}
        vi.spyOn(SoundfontStorage.get(), "list").mockResolvedValue([soundfont])
        vi.spyOn(FactoryCatalog.get(), "soundfonts").mockResolvedValue([stock])
        const service = new SoundfontService()
        await service.replaceMissingFiles(project([], [soundfont, stock, missing]), manager)
        expect(approvals).toEqual([expect.stringContaining(missing.name)])
    })

    it("still lists the full catalog with local metadata taking precedence", async () => {
        const stock: Sample = {...sample, uuid: UUID.toString(UUID.generate()), origin: "openDAW"}
        vi.spyOn(FactoryCatalog.get(), "samples").mockResolvedValue([stock, {...sample, name: "Original.wav"}])
        vi.spyOn(SampleStorage.get(), "list").mockResolvedValue([sample])
        const service = new SampleService(new AudioContext(), BpmDetector.Unknown)
        expect(await service.list()).toEqual([stock, sample])
    })
})
