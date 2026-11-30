/**
 * improvService — 「本地底稿 + AI 扩展」两段请求。
 *
 * intent：只把本地未消费的描述残差结构化成意图字段；
 * patch：在已合法的本地底稿上产出表现层补丁。
 *
 * 两者都走 `callDeepSeek`，失败只返回 `error`，不抛异常；调用方据此降级，
 * 本地底稿永远不依赖 AI 成功。
 */

import type { TabScore } from '../../core/types/index.ts';
import type {
    ImprovBriefOptions,
    ImprovDescriptionScan,
    ImprovFieldRecord,
    ImprovIntentFields,
    ImprovPlan,
    LocalImprovResult,
    PerformancePatch,
} from '../../core/types/improv/index.ts';
import { IMPROV_AI_CONFIG, LOCAL_IMPROV_CONFIG } from '../../core/config.ts';
import {
    formatChordSpec,
    limitResidualParts,
    serializeImprovSlots,
} from '../../core/utils/improv/index.ts';
import { callDeepSeek } from './aiService.ts';
import { parseImprovIntentResponse } from './improvIntentParser.ts';
import type { ImprovIntentParseResult } from './improvIntentParser.ts';
import { parseImprovPatchesResponse } from './improvPatchParser.ts';
import { getEffectiveIntentPrompt, getEffectivePatchPrompt } from './improvPromptEditor.ts';

export interface ImprovIntentResult extends ImprovIntentParseResult {
    /** AI 原始响应（调试面板展示用） */
    raw: string;
}

export interface ImprovPatchResult {
    patches: PerformancePatch[];
    warnings: string[];
    /** AI 原始响应（调试面板展示用） */
    raw: string;
    error?: string;
}

export interface ImprovIntentRequest {
    score: TabScore;
    /** 面板选项（用户明确选择的） */
    base: ImprovBriefOptions;
    /** 本地扫描结果；AI 只处理 residual */
    scan: ImprovDescriptionScan;
    /** 未合并 AI 的本地计划；用于展示已识别值 */
    plan: ImprovPlan;
    apiKey: string;
}

export interface ImprovPatchRequest {
    score: TabScore;
    local: LocalImprovResult;
    /** 本地未消费的描述残差；AI patch 只参考这部分 */
    residualText: string;
    /** 残差分片；有它时按分片边界截断，避免切碎半句 */
    residualParts?: string[];
    apiKey: string;
}

function optionLine(label: string, value: unknown): string {
    const shown = value === undefined || value === null || value === ''
        ? '未指定'
        : String(value);
    return `- ${label}：${shown}`;
}

function summaryLine(label: string, value: unknown): string {
    return `- ${label}：${value === undefined || value === '' ? '未指定' : String(value)}`;
}

/** 只保留本地/AI 已识别字段的值，不把来源与证据原文带进 prompt */
function recognizedValues(fields: ImprovIntentFields): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const key of Object.keys(fields) as (keyof ImprovIntentFields)[]) {
        const record = fields[key] as ImprovFieldRecord<unknown> | undefined;
        if (!record || record.provenance.source === 'ui') continue;
        values[key] = record.value;
    }
    return values;
}

function recognizedSegmentValues(
    scan: ImprovDescriptionScan,
    plan: ImprovPlan,
): string[] {
    const lines: string[] = [];
    for (const segment of plan.segments) {
        const values = recognizedValues(segment.fields);
        if (Object.keys(values).length === 0) continue;
        const source = scan.segments.find(item => item.id === segment.id);
        const scope = source?.scopeText ? `（${source.scopeText}）` : '';
        lines.push(`- ${segment.id}${scope}：${JSON.stringify(values)}`);
    }
    return lines;
}

/**
 * 把已消费区间替换成等长下划线，保留换行。
 *
 * 前端只把「哪里被消费了」作为位置参考；残差原文在后面单独给出，
 * 避免把整段原始描述喂给 AI 当证据来源。
 */
function maskConsumedText(scan: ImprovDescriptionScan): string {
    const chars = scan.text.split('');
    for (const span of scan.consumedSpans) {
        const start = Math.max(0, Math.min(chars.length, span.start));
        const end = Math.max(start, Math.min(chars.length, span.end));
        for (let index = start; index < end; index++) {
            if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = '_';
        }
    }
    return chars.join('');
}

/** 所有未消费残差（全局 + 分段）拼接，供 patch 阶段参考 */
export function collectResidualText(scan: ImprovDescriptionScan): string {
    return scan.residual.map(part => part.text).join('\n');
}

function truncationHint(limit: number): string {
    return `（残差已截断：只展示前 ${limit} 字符内的完整分片）`;
}

/** 拼 intent 的 user prompt（调试面板同源） */
export function buildIntentUserPrompt(input: Omit<ImprovIntentRequest, 'apiKey'>): string {
    const { score, base, scan, plan } = input;
    const limit = LOCAL_IMPROV_CONFIG.description.maxResidualChars;
    const globalLimited = limitResidualParts(
        scan.residual
            .filter(part => part.segmentId === null)
            .map(part => part.text),
        limit,
    );
    const globalResidual = globalLimited.truncated
        ? `${globalLimited.text}\n${truncationHint(limit)}`
        : globalLimited.text;
    const segmentResidual = scan.segments
        .filter(segment => segment.residual.length > 0)
        .map(segment => {
            const limited = limitResidualParts(
                segment.residual.map(part => part.text),
                limit,
            );
            return [
                `### ${segment.id}（${segment.scopeText}）`,
                limited.text,
                ...(limited.truncated ? [truncationHint(limit)] : []),
            ].join('\n');
        });
    const segmentValues = recognizedSegmentValues(scan, plan);
    const locallyKnown = recognizedValues(plan.fields);

    return [
        '## 当前乐谱',
        summaryLine('调性', score.key),
        summaryLine('拍号', score.timeSignature),
        summaryLine('小节数', score.measures.length),
        '',
        '## 面板选项（用户已选）',
        optionLine('小节数', base.numMeasures),
        optionLine('调性', base.key),
        optionLine('音阶', base.scaleType),
        optionLine('风格', base.style),
        optionLine('密度', base.density),
        optionLine('拍号', base.timeSignature),
        '',
        '## 本地已识别值（只供对照，不要重复输出）',
        JSON.stringify(locallyKnown, null, 2),
        ...(segmentValues.length > 0
            ? ['分段：', ...segmentValues]
            : []),
        '',
        '## 描述位置参考（下划线为本地已消费内容，不可作为 evidence）',
        maskConsumedText(scan) || '（无）',
        '',
        '## 全局残差（可解析）',
        globalResidual || '（无）',
        '',
        '## 分段残差（只描述对应段）',
        ...(segmentResidual.length > 0 ? segmentResidual : ['（无）']),
        '',
        '只输出 JSON。所有 evidence 必须从上方残差原文逐字复制。',
    ].join('\n');
}

/** 拼 patch 的 user prompt（调试面板同源） */
export function buildPatchUserPrompt(input: Omit<ImprovPatchRequest, 'apiKey'>): string {
    const { local, residualText, residualParts } = input;
    const limit = LOCAL_IMPROV_CONFIG.description.maxResidualChars;
    const limitedResidual = limitResidualParts(
        residualParts && residualParts.length > 0
            ? residualParts
            : (residualText.trim() === '' ? [] : [residualText]),
        limit,
    );
    const { options } = local;
    const fretLabel = options.fretRange
        ? `${options.fretRange.min}-${options.fretRange.max} 品（来源：${options.fretRangeSource}）`
        : '风格把位';
    const chords = local.harmony.map(measure => (
        measure.segments.map(segment => formatChordSpec(segment.chord)).join('/')
    ));
    const chordLines = chords.length > 0
        ? chords.map((chord, index) => `- 第 ${index + 1} 小节：${chord || '—'}`).join('\n')
        : '- （无和声信息）';
    const slots = serializeImprovSlots(local.notes, options);

    return [
        '## 本地底稿',
        summaryLine('调性', options.key),
        summaryLine('音阶', options.scaleType),
        summaryLine('风格', options.style),
        summaryLine('练习意图', options.practice),
        summaryLine('把位', fretLabel),
        summaryLine('拍号', options.timeSignature),
        summaryLine('小节数', options.numMeasures),
        '',
        '## 每小节和弦',
        chordLines,
        '',
        '## 拍位表（JSON；休止也占 slotIndex）',
        JSON.stringify(slots, null, 1),
        '',
        '## 本地未处理的描述残差',
        limitedResidual.text.trim() || '（无）',
        ...(limitedResidual.truncated ? [truncationHint(limit)] : []),
        '',
        `最多返回 ${IMPROV_AI_CONFIG.patch.maxPatches} 条补丁。请输出 JSON。`,
    ].join('\n');
}

/** 请求意图解析；失败只返回 error */
export async function requestImprovIntent(input: ImprovIntentRequest): Promise<ImprovIntentResult> {
    const system = await getEffectiveIntentPrompt();
    const user = buildIntentUserPrompt(input);
    const response = await callDeepSeek({
        system,
        user,
        apiKey: input.apiKey,
        temperature: IMPROV_AI_CONFIG.intent.temperature,
        maxTokens: IMPROV_AI_CONFIG.intent.maxTokens,
    });

    if (response.error) {
        return {
            fields: {},
            practice: null,
            unsupported: [],
            rationale: '',
            raw: '',
            error: response.error,
        };
    }

    return {
        ...parseImprovIntentResponse(response.content),
        raw: response.content,
    };
}

/** 请求表现扩展（patch）；失败只返回 error */
export async function requestImprovPatches(input: ImprovPatchRequest): Promise<ImprovPatchResult> {
    const system = await getEffectivePatchPrompt();
    const user = buildPatchUserPrompt(input);
    const response = await callDeepSeek({
        system,
        user,
        apiKey: input.apiKey,
        temperature: IMPROV_AI_CONFIG.patch.temperature,
        maxTokens: IMPROV_AI_CONFIG.patch.maxTokens,
    });

    if (response.error) {
        return {
            patches: [],
            warnings: [],
            raw: '',
            error: response.error,
        };
    }

    return {
        ...parseImprovPatchesResponse(
            response.content,
            IMPROV_AI_CONFIG.patch.maxPatches,
        ),
        raw: response.content,
    };
}
