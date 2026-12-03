// Open Privacy Protocol (OPP) for JavaScript and TypeScript.
export * from "./core.js";
export {
  EngineClient,
  EngineError,
  mustEnforce,
  type CheckOptions,
  type CheckResult,
  type CheckStage,
  type Decision,
  type DecisionDestination,
  type Detector,
  type EngineClientOptions,
  type Finding,
} from "./client.js";
export const VERSION = "0.2.0-alpha.2";
