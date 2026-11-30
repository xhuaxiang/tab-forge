/**
 * improvPipeline — 「本地扫描计划 + AI 意图补全 + AI 表现扩展」的编排。
 *
 * 顺序固定：本地扫描 → 本地计划 →（可选）AI 意图解析 → 重新合并计划 →
 * 本地生成（窄把位 / 和声不可用时逐级放宽）→（可选）AI patch → 逐条校验后应用。
 *
 * 关键原则：本地底稿永远先产出。AI 只补本地未消费的残差；任何失败都只能
 * 降级为「没有 AI 扩展」，不能导致没有谱。本文件不碰 DOM；网络请求由
 * `improvService` 负责，测试可经 `deps` 注入假实现。
 */

import type { Note, TabScore } from '../../core/types/index.ts';
import type {
    ImprovBriefOptions,
    ImprovDescriptionScan,
    ImprovDroppedField,
    ImprovGenerationOptions,
    ImprovIntentExtensions,
    ImprovIntentFields,
    ImprovOptions,
    ImprovPlan,
    LocalImprovResult,
} from '../../core/types/improv/index.ts';
import { IMPROV_AI_CONFIG, LOCAL_IMPROV_CONFIG } from '../../core/config.ts';
import { t } from '../../core/i18n/index.ts';
import {
    applyPerformancePatches,
    buildGenerationOptions,
    findResidualEvidence,
    generateLocalImprovisation,
    matchGlobalPractice,
    resolveImprovPlan,
    resolveLocalImprovOptions,
    scanImprovDescription,
    type PatchApplyResult,
} from '../../core/utils/improv/index.ts';
import type { ImprovIntentResult, ImprovPatchResult } from './improvService.ts';
import {
    collectResidualText,
    requestImprovIntent,
    requestImprovPatches,
} from './improvService.ts';

export interface ImprovPipelineDeps {
    requestIntent?: (input: Parameters<typeof requestImprovIntent>[0]) => Promise<ImprovIntentResult>;
    requestPatches?: (input: Parameters<typeof requestImprovPatches>[0]) => Promise<ImprovPatchResult>;
    generate?: (input: Partial<ImprovOptions>) => LocalImprovResult;
}

export interface ImprovPipelineInput {
    score: TabScore;
    /** 面板选项 */
    base: ImprovBriefOptions;
    extraPrompt: string;
    apiKey: string | null;
    seed?: number;
    deps?: ImprovPipelineDeps;
}

/**
 * 面板未带有效拍号时用当前谱面兜底。
 *
 * 旧 API 的 `score.timeSignature` 一直参与生成；新计划层把面板值当成
 * ui 来源，如果不先补齐，缺拍号会让生成器回落到默认 4/4。
 */
function resolveBase(input: ImprovPipelineInput): ImprovBriefOptions {
    const { timeSignature, ...rest } = input.base;
    const supported = LOCAL_IMPROV_CONFIG.timeSignatures;
    const baseTime = timeSignature && supported.includes(timeSignature)
        ? timeSignature
        : undefined;
    const scoreTime = supported.includes(input.score.timeSignature)
        ? input.score.timeSignature
        : undefined;
    const effective = baseTime ?? scoreTime;
    return effective ? { ...rest, timeSignature: effective } : rest;
}

/**
 * patch 残差分片标签：全曲标 `[全曲]`，分段带 id 与 scope 原文。
 *
 * 标签在 service 截断前就拼好，按分片边界截断时作用域不会丢。
 */
function residualPartLabel(
    scan: ImprovDescriptionScan,
    segmentId: string | null,
): string {
    if (!segmentId) return t('ai.pipeline.residualGlobalLabel');
    const scopeText = scan.segments.find(segment => segment.id === segmentId)?.scopeText;
    return scopeText
        ? t('ai.pipeline.residualSegmentLabel', { id: segmentId, scope: scopeText })
        : `[${segmentId}]`;
}

export interface ImprovPipelineResult {
    /** 最终计划合并后的 brief 字段（不含 tuning / seed） */
    merged: ImprovBriefOptions;
    local: LocalImprovResult | null;
    /** patch 应用统计；没跑 patch 或 patch 失败时为 null */
    apply: PatchApplyResult | null;
    /** AI 意图解析结果；没请求或失败时为 null */
    intent: ImprovIntentResult | null;
    /** 最终计划（含本地与已通过证据校验的 AI 字段） */
    plan: ImprovPlan;
    /** 本地扫描结果（残差、分段与 unsupported 仍在这里） */
    scan: ImprovDescriptionScan;
    /** 由计划算出的生成选项（摘要与调试共同口径） */
    built: ImprovGenerationOptions;
    /** 生成器 v1 未消费的意图组字段 */
    extensions: ImprovIntentExtensions;
    /** 已识别但 v1 未消费的字段路径 */
    dropped: ImprovDroppedField[];
    patch: ImprovPatchResult | null;
    /** 最终要写谱的音符；本地失败时为 null */
    notes: Note[] | null;
    /** 降级 / 冲突提示（按发生顺序） */
    messages: string[];
    /** 本地生成最终失败时的错误原文 */
    error?: string;
    /** true = 没有可写谱的底稿 */
    fatal: boolean;
}

interface GenerationOutcome {
    result?: LocalImprovResult;
    error?: string;
}

function attemptGenerate(
    generate: NonNullable<ImprovPipelineDeps['generate']>,
    input: Partial<ImprovOptions>,
): GenerationOutcome {
    try {
        return { result: generate(input) };
    } catch (error) {
        return {
            error: error instanceof Error ? error.message : String(error),
        };
    }
}

/**
 * 把位来源：用户显式 / AI 建议 / 由指型或风格推导。
 *
 * AI 编出来的把位不是硬约束，生成失败时可丢弃重试；只有本地明确写出的
 * 范围（面板或本地描述）才不允许降级。
 */
type FretRangeProvenance = 'explicit' | 'ai' | 'derived';

interface GenerationBuild {
    generation: Partial<ImprovOptions>;
    fretRangeProvenance: FretRangeProvenance;
    /** progression 是否全部来自 AI（本地未明确写和声、也没有小节写法） */
    progressionFromAI: boolean;
    /** AI 把位是否因本地指型而丢弃 */
    fretConflict: boolean;
}

function toBriefOptions(fields: ImprovIntentFields): ImprovBriefOptions {
    const options: ImprovBriefOptions = {};
    if (fields.numMeasures) options.numMeasures = fields.numMeasures.value;
    if (fields.key) options.key = fields.key.value;
    if (fields.scaleType) options.scaleType = fields.scaleType.value;
    if (fields.style) options.style = fields.style.value;
    if (fields.density) options.density = fields.density.value;
    if (fields.timeSignature) options.timeSignature = fields.timeSignature.value;
    if (fields.fingering) options.fingering = fields.fingering.value;
    if (fields.fretRange) options.fretRange = fields.fretRange.value;
    if (fields.progression) options.progression = fields.progression.value;
    if (fields.chordsPerMeasure) {
        options.chordsPerMeasure = fields.chordsPerMeasure.value;
    }
    return options;
}

/** 在统一生成选项上处理「AI 把位 vs 本地指型」的冲突标记 */
function buildGenerationInput(
    plan: ImprovPlan,
    built: ImprovGenerationOptions,
): GenerationBuild {
    const generation: Partial<ImprovOptions> = { ...built.options };

    const planFretRange = plan.fields.fretRange;
    let fretRangeProvenance: FretRangeProvenance = planFretRange
        ? planFretRange.provenance.source === 'ai' ? 'ai' : 'explicit'
        : 'derived';

    // 本地指型优先于 AI 把位：两者同时存在时丢掉 AI 范围，交给生成器按指型换算。
    const planFingering = plan.fields.fingering;
    let fretConflict = false;
    if (planFretRange?.provenance.source === 'ai'
        && planFingering
        && planFingering.provenance.source !== 'ai') {
        generation.fretRange = undefined;
        fretRangeProvenance = 'derived';
        fretConflict = true;
    }

    // 描述里的全局小节写法已在 core 展开；分段/溢出正文不会泄漏进来。
    const progressionFromAI = !built.descriptionChartExpanded
        && plan.fields.progression?.provenance.source === 'ai';

    return {
        generation,
        fretRangeProvenance,
        progressionFromAI,
        fretConflict,
    };
}

/** 解析把位来源；输入非法时按风格处理，交给生成器报错 */
function resolveRangeSource(input: Partial<ImprovOptions>): string {
    try {
        return resolveLocalImprovOptions(input).fretRangeSource;
    } catch {
        return 'style';
    }
}

/**
 * 跑完整流程。
 *
 * @returns 本地失败时 `fatal: true`、`notes: null`；其余情况一定带底稿。
 */
export async function runImprovPipeline(
    input: ImprovPipelineInput,
): Promise<ImprovPipelineResult> {
    const messages: string[] = [];
    const base = resolveBase(input);
    const scan = scanImprovDescription(input.extraPrompt);
    const localPlan = resolveImprovPlan({ scan, base });
    const deps = input.deps ?? {};
    const requestIntent = deps.requestIntent ?? requestImprovIntent;
    const requestPatches = deps.requestPatches ?? requestImprovPatches;
    const generate = deps.generate ?? generateLocalImprovisation;

    let intent: ImprovIntentResult | null = null;
    const hasResidual = scan.residual.length > 0;
    if (input.apiKey && hasResidual) {
        try {
            intent = await requestIntent({
                score: input.score,
                base,
                scan,
                plan: localPlan,
                apiKey: input.apiKey,
            });
        } catch (error) {
            messages.push(t('ai.pipeline.intentFailed', {
                message: error instanceof Error ? error.message : String(error),
            }));
            intent = null;
        }
        if (intent?.error) {
            messages.push(t('ai.pipeline.intentFailed', { message: intent.error }));
            intent = null;
        }
    } else if (!input.apiKey) {
        messages.push(t('ai.pipeline.noApiKey'));
    }

    const plan = intent
        ? resolveImprovPlan({ scan, base, ai: intent.fields })
        : localPlan;
    const localPractice = matchGlobalPractice(scan)?.value;
    let aiPractice: ImprovOptions['practice'];
    if (intent?.practice) {
        const evidence = findResidualEvidence(scan, intent.practice.evidence);
        // practice 是 piece-level：段内残差或没有证据都不能让整首变成练习曲
        if (evidence && evidence.segmentId === undefined) {
            aiPractice = intent.practice.value;
        } else {
            messages.push(t('ai.pipeline.practiceEvidenceDropped'));
        }
    }
    const practice = localPractice ?? aiPractice;
    const built = buildGenerationOptions({
        plan,
        scan,
        score: {
            key: input.score.key,
            tuning: { ...input.score.tuning },
        },
        seed: input.seed,
        practice,
    });
    const build = buildGenerationInput(plan, built);
    let generation = build.generation;
    let rangeProvenance: FretRangeProvenance = build.fretRangeProvenance;
    const requestedFingering = generation.fingering;

    if (build.fretConflict) {
        messages.push(t('ai.pipeline.fretConflict'));
    }

    let source = resolveRangeSource(generation);
    let outcome = attemptGenerate(generate, generation);

    // AI 给的把位不是硬约束：先丢它，再轮到指型/练习窗口
    if (!outcome.result && rangeProvenance === 'ai') {
        messages.push(t('ai.pipeline.fretUnavailable', {
            message: outcome.error ?? t('ai.pipeline.generationFailed'),
        }));
        generation = { ...generation, fretRange: undefined };
        rangeProvenance = 'derived';
        source = resolveRangeSource(generation);
        outcome = attemptGenerate(generate, generation);
    }

    if (!outcome.result && rangeProvenance !== 'explicit'
        && (source === 'fingering' || source === 'practice')) {
        messages.push(t('ai.pipeline.windowUnavailable', {
            message: outcome.error ?? t('ai.pipeline.generationFailed'),
        }));
        generation = {
            ...generation,
            fingering: undefined,
            fretRange: undefined,
            practice: 'none',
        };
        source = resolveRangeSource(generation);
        outcome = attemptGenerate(generate, generation);
    }

    // AI 补的和声不是硬约束；显式把位只锁把位，不锁和声
    if (!outcome.result
        && (rangeProvenance !== 'explicit' || build.progressionFromAI)
        && (generation.progression !== undefined || generation.chordChart !== undefined)) {
        messages.push(t(
            build.progressionFromAI
                ? 'ai.pipeline.progressionAiUnavailable'
                : 'ai.pipeline.progressionUnavailable',
            { message: outcome.error ?? t('ai.pipeline.generationFailed') },
        ));
        generation = {
            ...generation,
            progression: undefined,
            chordChart: undefined,
        };
        outcome = attemptGenerate(generate, generation);
    }

    const merged = toBriefOptions(plan.fields);

    if (!outcome.result) {
        if (rangeProvenance === 'explicit') {
            // 尊重用户显式把位：不降级，直接报错
            messages.push(t('ai.pipeline.explicitRangeFailed'));
        }
        return {
            merged,
            local: null,
            apply: null,
            intent,
            plan,
            scan,
            built,
            extensions: built.extensions,
            dropped: built.dropped,
            patch: null,
            notes: null,
            messages,
            error: outcome.error ?? t('ai.pipeline.localFailed'),
            fatal: true,
        };
    }

    const local = outcome.result;

    // 指型换算不出可演奏把位时不能静默：摘要与状态栏都要说明实际用了什么
    if (requestedFingering !== undefined
        && build.fretRangeProvenance === 'derived'
        && local.options.fretRangeSource !== 'fingering') {
        messages.push(t(
            local.options.fretRangeSource === 'practice'
                ? 'ai.pipeline.fingeringFallbackPractice'
                : 'ai.pipeline.fingeringFallbackStyle',
            { fingering: requestedFingering },
        ));
    }

    let notes: Note[] = local.notes;
    let apply: PatchApplyResult | null = null;
    let patch: ImprovPatchResult | null = null;

    if (input.apiKey) {
        try {
            patch = await requestPatches({
                score: input.score,
                local,
                residualText: collectResidualText(scan),
                residualParts: scan.residual.map(part =>
                    `${residualPartLabel(scan, part.segmentId)} ${part.text}`),
                apiKey: input.apiKey,
            });
        } catch (error) {
            messages.push(t('ai.pipeline.patchFailed', {
                message: error instanceof Error ? error.message : String(error),
            }));
            patch = null;
        }
        if (patch?.error) {
            messages.push(t('ai.pipeline.patchFailed', { message: patch.error }));
        }
        if (patch && patch.warnings.length > 0) {
            const shown = patch.warnings.slice(0, 3).join(t('ai.pipeline.warningSeparator'));
            const more = patch.warnings.length > 3
                ? t('ai.pipeline.patchMore', { count: patch.warnings.length })
                : '';
            messages.push(t('ai.pipeline.patchWarnings', { shown, more }));
        }
        if (!patch?.error && patch && patch.patches.length > 0) {
            apply = applyPerformancePatches(
                local.notes,
                patch.patches,
                local.options,
                LOCAL_IMPROV_CONFIG.playability,
                local.harmony,
                local.phrases,
                local.maxLeapSemitones,
                IMPROV_AI_CONFIG.patch.maxPatches,
            );
            notes = apply.notes;
            if (apply.reverted) {
                messages.push(t('ai.pipeline.patchRejected'));
            } else if (apply.dropped.length > 0) {
                messages.push(t('ai.pipeline.patchDropped', {
                    count: apply.dropped.length,
                    reason: apply.dropped[0].reason,
                }));
            }
        }
    }

    return {
        merged,
        local,
        apply,
        intent,
        plan,
        scan,
        built,
        extensions: built.extensions,
        dropped: built.dropped,
        patch,
        notes,
        messages,
        fatal: false,
    };
}
