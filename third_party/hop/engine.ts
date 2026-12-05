// The ONE Hangul engine of Workbench. The gateway (codec, save fingerprint, census, CLI, previews,
// new documents, Ieum's text reader) imports it from here, and the studio build
// (scripts/build-hwp-studio.mjs) builds the studio around the folder named here — so the gateway
// and the studio cannot run different engines (apps/host/src/hwp-engine-one.test.ts fails if anything
// imports an engine folder directly, or if the built studio's WASM is not this engine's).
//
// Rebuild the selected engine with scripts/rebuild-hwp-engine.mjs --target 0.9.1,
// then build the office and host packages so both use its glue and WASM bytes.
export * from "./rhwp-core-0.9.1/rhwp.js";
export { default } from "./rhwp-core-0.9.1/rhwp.js";
export { default as enginePackage } from "./rhwp-core-0.9.1/package.json" with { type: "json" };
/** The engine's folder, relative to the repository root (its rhwp_bg.wasm, rhwp.js, package.json). */
export const ENGINE_DIR = "third_party/hop/rhwp-core-0.9.1";
