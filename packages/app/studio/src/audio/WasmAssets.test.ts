import {describe, expect, it} from "vitest"
import {WasmAssets} from "./WasmAssets"

describe("WASM engine assets", () => {
    it.each([
        ["https://opendaw.nimi.xyz/_releases/1.2.3/assets/main.abc.js", false,
            "https://opendaw.nimi.xyz/_releases/1.2.3/assets/wasm-engine"],
        ["file:///app/payload/main.abc.js", false, "file:///app/payload/wasm-engine"],
        ["http://127.0.0.1:4415/src/audio/WasmAssets.ts?t=123", true, "http://127.0.0.1:4415/wasm-engine"]
    ] as const)("loads the engine and worker modules for %s", (moduleUrl, development, engine) => {
        expect(WasmAssets.resolve(moduleUrl, development)).toEqual({
            engine,
            stretch: `${engine}/wasm/stretch_wasm.wasm`,
            openDrum: `${engine}/wasm/opendrum_wasm.wasm`
        })
    })
})
