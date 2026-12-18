/// <reference types="vite/client" />

declare module "*.sass?inline" {
    const css: string
    export default css
}

declare const __OPENDAW_MASTERING_WASM_AVAILABLE__: boolean

interface ImportMetaEnv {
    readonly BUILD_UUID: string
    readonly VITE_NIMI_MODE?: string
}

interface ImportMeta {
    readonly env: ImportMetaEnv
}
