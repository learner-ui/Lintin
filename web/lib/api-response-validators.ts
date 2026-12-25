// Compatibility entry: pure DTO validators live in the platform-neutral domain package so iOS can
// share them without importing the Web HTTP layer. Web callers keep this path.
// @ts-expect-error Node type-stripping tests require the explicit TypeScript extension.
export * from "../../packages/podcast-domain/src/api-response-validators.ts";
