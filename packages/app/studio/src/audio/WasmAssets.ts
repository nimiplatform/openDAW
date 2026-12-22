export namespace WasmAssets {
    export const resolve = (moduleUrl: string, development: boolean) => {
        const engine = new URL(development ? "/wasm-engine" : "wasm-engine", moduleUrl).href
        return {
            engine,
            stretch: `${engine}/wasm/stretch_wasm.wasm`,
            openDrum: `${engine}/wasm/opendrum_wasm.wasm`
        }
    }
    export const urls = resolve(import.meta.url, import.meta.env.DEV)
}
