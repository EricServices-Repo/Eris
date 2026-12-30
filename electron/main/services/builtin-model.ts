/** Compatibility exports for callers migrating to local-runtime. */
export * from './local-runtime'
export { streamLocalChat as streamBuiltinChat } from './local-runtime'
export { findLegacyEntry as findBuiltinEntry } from './legacy-model-metadata'
export { isLegacyModelRef as isBuiltinRef } from '../../../src/shared/legacy-model-ref'
