/**
 * 本地即兴生成 — core 侧收口。
 *
 * 只导出编排入口与选项解析；中间表示（节奏/骨架/把位）供测试与后续
 * 扩展直接导入具体模块，不从 index 再铺一层。
 */

export {
    generateLocalImprovisation,
    resolveLocalImprovOptions,
} from './generate.ts';
export {
    detectUnsupportedDescription,
    detectUnsupportedDescriptionItems,
    matchDescriptionPractice,
    parseDescriptionChordChart,
    parseDescriptionFretRange,
    unsupportedDescriptionText,
} from './description.ts';
export {
    globalDescriptionText,
    matchGlobalPractice,
    scanImprovDescription,
} from './descriptionScan.ts';
export { findResidualEvidence } from './residualEvidence.ts';
export type { ResidualEvidenceLocation } from './residualEvidence.ts';
export { limitResidualParts } from './residualLimit.ts';
export type { LimitedResidual } from './residualLimit.ts';
export {
    buildGenerationOptions,
    resolveImprovPlan,
} from './resolveIntent.ts';
export type {
    BuildGenerationOptionsInput,
    ResolveImprovPlanInput,
} from './resolveIntent.ts';
export {
    buildChordChart,
    chordChartFromBars,
    formatChordSpec,
    formatProgression,
    formatProgressionStep,
    normalizeChordChart,
    parseChordChartText,
    parseProgressionText,
    parseProgressionToken,
    progressionEquals,
} from './progression.ts';
export { fingeringFretRange } from './fingering.ts';
export { applyPracticeProfile } from './practice.ts';
export {
    applyPerformancePatches,
    indexImprovSlots,
    serializeImprovSlots,
} from './performancePatch.ts';
export type {
    PatchApplyResult,
    RejectedPatch,
    SerializedImprovNote,
    SerializedImprovSlot,
} from './performancePatch.ts';
