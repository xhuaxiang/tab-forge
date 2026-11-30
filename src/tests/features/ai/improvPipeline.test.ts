/**
 * improvPipeline — 本地底稿 + AI 意图解析 + AI 扩展的降级阶梯。
 *
 * 网络两段全部经 `deps` 注入假实现；核心断言是「本地底稿永远先产出」：
 * AI 失败只丢掉扩展，不丢谱；AI 证据不在残差里时字段被丢弃。
 */

import { describe, it, expect, vi } from 'vitest';
import { STANDARD_TUNING } from '../../../core/types/tuning/index.ts';
import type { TabScore } from '../../../core/types/index.ts';
import type {
    ImprovAiIntentFields,
    ImprovBriefOptions,
    ImprovOptions,
    LocalImprovResult,
} from '../../../core/types/improv/index.ts';
import { resolveLocalImprovOptions } from '../../../core/utils/improv/generate.ts';
import type { ImprovPipelineDeps } from '../../../features/ai/improvPipeline.ts';
import { runImprovPipeline } from '../../../features/ai/improvPipeline.ts';
import type {
    ImprovIntentResult,
    ImprovPatchResult,
} from '../../../features/ai/improvService.ts';

// 真实 improvService 会经 aiService → systemPromptEditor 拉进 app/dom.ts
// （模块顶层读 statusBar），node 测试环境没有 document。这里只测编排，
// 两段网络请求本来就全部经 deps 注入。
vi.mock('../../../features/ai/improvService.ts', () => ({
    requestImprovIntent: vi.fn(),
    requestImprovPatches: vi.fn(),
    collectResidualText: (scan: { residual: Array<{ text: string }> }) =>
        scan.residual.map(part => part.text).join('\n'),
}));

const SCORE: TabScore = {
    title: '测试谱',
    artist: '',
    bpm: 90,
    measures: [],
    key: 'C',
    timeSignature: '4/4',
    tuning: { ...STANDARD_TUNING },
};

const BASE: ImprovBriefOptions = {
    numMeasures: 2,
    key: 'C',
    scaleType: 'Major (Ionian)',
    style: 'Rock',
    density: '中',
    timeSignature: '4/4',
};

const EMPTY_INTENT: ImprovIntentResult = {
    fields: {},
    practice: null,
    unsupported: [],
    rationale: '',
    raw: '{}',
};

const EMPTY_PATCH: ImprovPatchResult = {
    patches: [],
    warnings: [],
    raw: '{}',
};

function intentWith(fields: ImprovAiIntentFields): ImprovIntentResult {
    return { ...EMPTY_INTENT, fields };
}

function fakeResult(input: Partial<ImprovOptions>): LocalImprovResult {
    return {
        notes: [],
        options: resolveLocalImprovOptions(input),
        harmony: [],
        phrases: [],
        maxLeapSemitones: 7,
    };
}

function noopDeps(overrides: Partial<ImprovPipelineDeps> = {}): ImprovPipelineDeps {
    return {
        requestIntent: async () => EMPTY_INTENT,
        requestPatches: async () => EMPTY_PATCH,
        generate: fakeResult,
        ...overrides,
    };
}

describe('runImprovPipeline — 降级', () => {
    it('无 API Key 只出底稿，两段请求都不发', async () => {
        const requestIntent = vi.fn(async () => EMPTY_INTENT);
        const requestPatches = vi.fn(
            async (_input: { residualText: string }) => EMPTY_PATCH,
        );

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '随便来点',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ requestIntent, requestPatches }),
        });

        expect(result.fatal).toBe(false);
        expect(result.notes).toEqual([]);
        expect(result.local?.options.numMeasures).toBe(2);
        expect(result.intent).toBeNull();
        expect(requestIntent).not.toHaveBeenCalled();
        expect(requestPatches).not.toHaveBeenCalled();
        expect(result.messages)
            .toContain('未配置 API Key，已生成本地底稿（AI 扩展跳过）');
    });

    it('面板缺拍号时回退到当前谱面的拍号', async () => {
        const generate = vi.fn((input: Partial<ImprovOptions>) => fakeResult(input));
        const result = await runImprovPipeline({
            score: { ...SCORE, timeSignature: '3/4' },
            base: { ...BASE, timeSignature: undefined },
            extraPrompt: '',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        expect(generate.mock.calls[0][0].timeSignature).toBe('3/4');
        expect(result.local?.options.timeSignature).toBe('3/4');
        expect(result.merged.timeSignature).toBe('3/4');
    });

    it('有 Key 但残差为空时不发意图请求，仍可发 patch', async () => {
        const requestIntent = vi.fn(async () => EMPTY_INTENT);
        const requestPatches = vi.fn(
            async (_input: { residualText: string }) => EMPTY_PATCH,
        );

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({ requestIntent, requestPatches }),
        });

        expect(result.fatal).toBe(false);
        expect(result.scan.residual).toEqual([]);
        expect(requestIntent).not.toHaveBeenCalled();
        expect(requestPatches).toHaveBeenCalledTimes(1);
    });

    it('意图请求抛错时回落到本地关键词解析', async () => {
        const generate = vi.fn(fakeResult);
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => { throw new Error('超时'); },
                generate,
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.intent).toBeNull();
        expect(result.messages.some(message => message.startsWith('意图解析失败（超时）')))
            .toBe(true);
        expect(result.merged.style).toBe('Rock');
        expect(generate.mock.calls[0][0]).toMatchObject({ style: 'Rock' });
    });

    it('意图返回 error 时同样回落', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => ({ ...EMPTY_INTENT, error: 'JSON 坏了' }),
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.intent).toBeNull();
        expect(result.messages)
            .toContain('意图解析失败（JSON 坏了），按本地关键词生成');
        expect(result.merged.style).toBe('Rock');
    });

    it('patch 失败时保留本地底稿', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '',
            apiKey: 'key',
            seed: 2,
            deps: noopDeps({
                requestPatches: async () => ({
                    ...EMPTY_PATCH,
                    error: '网络错误',
                }),
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.local).not.toBeNull();
        expect(result.notes).toBe(result.local!.notes);
        expect(result.apply).toBeNull();
        expect(result.messages)
            .toContain('表现扩展失败（网络错误），使用本地底稿');
    });

    it('patch 请求抛错时保留本地底稿', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '',
            apiKey: 'key',
            seed: 2,
            deps: noopDeps({
                requestPatches: async () => { throw new Error('断网'); },
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.notes).toBe(result.local!.notes);
        expect(result.messages)
            .toContain('表现扩展失败（断网），使用本地底稿');
    });

    it('patch 解析警告进入状态提示', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '',
            apiKey: 'key',
            seed: 2,
            deps: noopDeps({
                requestPatches: async () => ({
                    ...EMPTY_PATCH,
                    patches: [],
                    warnings: ['第 1 条补丁: targetFret 已忽略'],
                }),
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.messages).toContain(
            '表现扩展解析提示：第 1 条补丁: targetFret 已忽略',
        );
    });
});

describe('runImprovPipeline — 意图合并', () => {
    it('AI 补本地没识别的字段，并作为生成输入', async () => {
        const generate = vi.fn(fakeResult);

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    style: { value: 'Jazz', evidence: '慵懒' },
                    numMeasures: { value: 8, evidence: '一些' },
                }),
                generate,
            }),
        });

        expect(result.intent).not.toBeNull();
        expect(result.merged).toMatchObject({ style: 'Jazz', numMeasures: 8 });
        expect(result.plan.fields.style?.provenance.source).toBe('ai');
        expect(generate.mock.calls[0][0]).toMatchObject({
            style: 'Jazz',
            numMeasures: 8,
        });
    });

    it('AI 证据落在已消费区间时字段被丢弃，不提升', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '来点爵士',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    style: { value: 'Rock', evidence: '爵士' },
                }),
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.merged.style).toBe('Jazz');
        expect(result.plan.fields.style?.provenance.source).toBe('local');
        expect(result.plan.warnings.map(warning => warning.code))
            .toContain('aiEvidenceDropped');
    });

    it('AI 证据逐字来自残差时字段通过', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    style: { value: 'Jazz', evidence: '慵懒' },
                }),
            }),
        });

        expect(result.plan.fields.style?.provenance.source).toBe('ai');
        expect(result.plan.warnings.map(warning => warning.code))
            .not.toContain('aiEvidenceDropped');
    });

    it('本地明确识别与 AI 冲突时按本地执行', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: 'D 大调，氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    key: { value: 'C', evidence: '慵懒' },
                }),
            }),
        });

        expect(result.merged.key).toBe('D');
        expect(result.plan.fields.key?.provenance.source).toBe('local');
    });

    it('AI practice 只在本地没识别练习意图时生效', async () => {
        const withLocal = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '熟悉指板，练耳一下',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => ({
                    ...EMPTY_INTENT,
                    practice: { value: 'ear', evidence: '练耳一下' },
                }),
            }),
        });
        const withAi = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '练手感，氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => ({
                    ...EMPTY_INTENT,
                    practice: { value: 'technique', evidence: '练手感' },
                }),
            }),
        });

        expect(withLocal.local?.options.practice).toBe('fretboard');
        expect(withAi.local?.options.practice).toBe('technique');
    });

    it('本地分段里的 practice 不提升为整曲', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '前4小节 爵士 后面 熟悉指板',
            apiKey: null,
            seed: 1,
            deps: noopDeps(),
        });

        expect(result.scan.residual.some(part =>
            part.segmentId !== null && part.text.includes('熟悉指板'))).toBe(true);
        expect(result.local?.options.practice).toBe('none');
    });

    it('AI practice 证据落在分段残差时丢弃并出提示', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '前4小节 爵士 后面 练耳',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => ({
                    ...EMPTY_INTENT,
                    practice: { value: 'ear', evidence: '练耳' },
                }),
            }),
        });

        expect(result.local?.options.practice).toBe('none');
        expect(result.messages).toContain('AI 练习意图缺少全局残差证据，已忽略');
    });

    it('AI practice 缺少残差证据时丢弃并出提示', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => ({
                    ...EMPTY_INTENT,
                    practice: { value: 'ear' },
                }),
            }),
        });

        expect(result.local?.options.practice).toBe('none');
        expect(result.messages).toContain('AI 练习意图缺少全局残差证据，已忽略');
    });

    it('AI practice 证据不在残差里时丢弃', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '氛围慵懒一些',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => ({
                    ...EMPTY_INTENT,
                    practice: { value: 'technique', evidence: '练手感' },
                }),
            }),
        });

        expect(result.local?.options.practice).toBe('none');
        expect(result.messages).toContain('AI 练习意图缺少全局残差证据，已忽略');
    });
});

describe('runImprovPipeline — 表现扩展接线', () => {
    it('合法补丁经 validateNotes 后写进结果，底稿不变', async () => {
        const local: LocalImprovResult = {
            ...fakeResult({ numMeasures: 2 }),
            notes: [
                { string: 4, fret: 2, duration: 1 },
                { string: 4, fret: 3, duration: 1 },
            ],
        };

        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, numMeasures: 2 },
            extraPrompt: '',
            apiKey: 'key',
            seed: 2,
            deps: noopDeps({
                generate: () => local,
                requestPatches: async () => ({
                    ...EMPTY_PATCH,
                    patches: [{ measureIndex: 0, slotIndex: 0, dynamics: 'accent' }],
                }),
            }),
        });

        expect(result.fatal).toBe(false);
        expect(result.apply?.applied).toBe(1);
        expect(result.notes?.[0].dynamics).toBe('accent');
        expect(local.notes[0].dynamics).toBeUndefined();
    });

    it('patch 只收到未消费的残差', async () => {
        const requestPatches = vi.fn(
            async (_input: { residualText: string }) => EMPTY_PATCH,
        );

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '来点爵士，加点三连音',
            apiKey: 'key',
            seed: 2,
            deps: noopDeps({ requestPatches }),
        });

        expect(requestPatches).toHaveBeenCalledTimes(1);
        expect(requestPatches.mock.calls[0][0].residualText).toContain('三连音');
        expect(requestPatches.mock.calls[0][0].residualText).not.toContain('爵士');
        expect(result.apply).toBeNull();
    });

    it('patch 残差分片保留全曲/分段作用域标签', async () => {
        const requestPatches = vi.fn(
            async (_input: { residualParts?: readonly string[] }) => EMPTY_PATCH,
        );

        await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, numMeasures: 4 },
            extraPrompt: '前4小节 随便弹点 后面 加点三连音',
            apiKey: 'key',
            seed: 2,
            deps: noopDeps({ requestPatches }),
        });

        const parts = requestPatches.mock.calls[0][0].residualParts;
        expect(parts).toContain('[seg-0 前4小节] 随便弹点');
        expect(parts).toContain('[seg-1 后面] 加点三连音');
    });
});

describe('runImprovPipeline — 无 AI 时与旧选项一致', () => {
    it('全局小节写法仍展开成 progression + chordChart', async () => {
        const generate = vi.fn(fakeResult);

        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, numMeasures: 4 },
            extraPrompt: '在 | C G | Am F | 里自由',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        const input = generate.mock.calls[0][0];
        expect(input.progression?.map(step =>
            typeof step === 'number' ? step : step.rootPitchClass))
            .toEqual([0, 7, 9, 5]);
        expect(input.chordChart?.map(event => event.measure))
            .toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
        expect(result.plan.fields.progression).toBeUndefined();
        expect(result.fatal).toBe(false);
    });

    it('分段小节写法不泄漏到全曲生成选项', async () => {
        const generate = vi.fn(fakeResult);

        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, numMeasures: 4 },
            extraPrompt: '前4小节 | C G | 后面 | D A |',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        const input = generate.mock.calls[0][0];
        expect(input.progression).toBeUndefined();
        expect(input.chordChart).toBeUndefined();
        expect(result.scan.unsupported.map(item => item.code))
            .toContain('pieceLevelInSegment');
    });

    it('超过 maxSegments 的溢出分段不泄漏成全曲和声', async () => {
        const generate = vi.fn(fakeResult);
        const heads = Array.from(
            { length: 8 },
            (_, index) => `第${index + 1}小节 摇滚`,
        );

        const result = await runImprovPipeline({
            score: SCORE,
            base: {
                ...BASE,
                numMeasures: 4,
                key: undefined,
                scaleType: undefined,
            },
            extraPrompt: `${heads.join(' ')} 第9小节 转调 D大调 | E A |`,
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        const input = generate.mock.calls[0][0];
        expect(result.plan.fields.key).toBeUndefined();
        expect(input.progression).toBeUndefined();
        expect(input.chordChart).toBeUndefined();
        expect(result.scan.unsupported.map(item => item.code))
            .toContain('segmentLimit');
    });
});

describe('runImprovPipeline — 指型未套用', () => {
    it('音阶缺该级时给出回退提示，不静默', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, scaleType: 'Pentatonic Major', fingering: 'Si' },
            extraPrompt: '',
            apiKey: null,
            seed: 1,
            deps: noopDeps(),
        });

        expect(result.fatal).toBe(false);
        expect(result.local?.options.fretRangeSource).toBe('style');
        expect(result.messages.some(message =>
            message.startsWith('指型 Si 未能换算到可演奏把位'))).toBe(true);
    });

    it('显式把位与指型并存时不提示未套用', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: {
                ...BASE,
                scaleType: 'Pentatonic Major',
                fingering: 'Si',
                fretRange: { min: 5, max: 8 },
            },
            extraPrompt: '',
            apiKey: null,
            seed: 1,
            deps: noopDeps(),
        });

        expect(result.local?.options.fretRangeSource).toBe('explicit');
        expect(result.messages.some(message =>
            message.startsWith('指型'))).toBe(false);
    });
});

describe('runImprovPipeline — 本地重试阶梯', () => {
    it('指型窗口失败 → 清掉指型/练习后重试', async () => {
        const generate = vi.fn((input: Partial<ImprovOptions>) => {
            if (input.fingering === 'La') throw new Error('窗口过窄');
            return fakeResult(input);
        });

        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, fingering: 'La' },
            extraPrompt: '',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        expect(generate).toHaveBeenCalledTimes(2);
        expect(generate.mock.calls[0][0]).toMatchObject({ fingering: 'La' });
        expect(generate.mock.calls[1][0].fingering).toBeUndefined();
        expect(generate.mock.calls[1][0].fretRange).toBeUndefined();
        expect(generate.mock.calls[1][0].practice).toBe('none');
        expect(result.fatal).toBe(false);
        expect(result.messages).toContain(
            '指型/练习窗口不可用（窗口过窄），已退回风格把位',
        );
    });

    it('和声进行失败 → 去掉进行退回 I 级重试', async () => {
        const generate = vi.fn((input: Partial<ImprovOptions>) => {
            if (input.progression !== undefined) throw new Error('进行不可用');
            return fakeResult(input);
        });

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '和弦进行 I-V',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        expect(generate).toHaveBeenCalledTimes(2);
        expect(generate.mock.calls[1][0].progression).toBeUndefined();
        expect(generate.mock.calls[1][0].chordChart).toBeUndefined();
        expect(result.fatal).toBe(false);
        expect(result.messages).toContain(
            '和声进行不可用（进行不可用），已退回 I 级',
        );
    });

    it('AI 建议的把位失败 → 丢掉 AI 把位重试，不丢底稿', async () => {
        const generate = vi.fn((input: Partial<ImprovOptions>) => {
            if (input.fretRange !== undefined) throw new Error('AI 窗口过窄');
            return fakeResult(input);
        });

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '窄一点',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    fretRange: { value: { min: 5, max: 6 }, evidence: '窄一点' },
                }),
                generate,
            }),
        });

        expect(generate).toHaveBeenCalledTimes(2);
        expect(generate.mock.calls[0][0].fretRange).toEqual({ min: 5, max: 6 });
        expect(generate.mock.calls[1][0].fretRange).toBeUndefined();
        expect(result.fatal).toBe(false);
        expect(result.messages)
            .toContain('AI 建议的把位不可用（AI 窗口过窄），已退回本地把位');
    });

    it('本地指型压过 AI 把位并提示冲突', async () => {
        const generate = vi.fn(fakeResult);

        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: 'C 的 La 指型，窄一点',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    fretRange: { value: { min: 1, max: 4 }, evidence: '窄一点' },
                }),
                generate,
            }),
        });

        expect(generate.mock.calls[0][0].fretRange).toBeUndefined();
        expect(generate.mock.calls[0][0].fingering).toBe('La');
        expect(result.messages)
            .toContain('AI 建议的把位与本地指型冲突，按指型执行');
    });

    it('显式把位 + AI 独有和声失败 → 只丢 AI 和声，保留显式把位', async () => {
        const generate = vi.fn((input: Partial<ImprovOptions>) => {
            if (input.progression !== undefined) throw new Error('AI 和声不可用');
            return fakeResult(input);
        });

        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, fretRange: { min: 5, max: 8 } },
            extraPrompt: '用这个进行',
            apiKey: 'key',
            seed: 1,
            deps: noopDeps({
                requestIntent: async () => intentWith({
                    progression: { value: [1, 6, 4, 5], evidence: '这个进行' },
                }),
                generate,
            }),
        });

        expect(generate).toHaveBeenCalledTimes(2);
        expect(generate.mock.calls[1][0].fretRange).toEqual({ min: 5, max: 8 });
        expect(generate.mock.calls[1][0].progression).toBeUndefined();
        expect(result.fatal).toBe(false);
        expect(result.messages)
            .toContain('AI 建议的和声进行不可用（AI 和声不可用），已退回 I 级');
    });

    it('显式把位失败不重试，直接中止', async () => {
        const generate = vi.fn(() => {
            throw new Error('显式窗口过窄');
        });

        const result = await runImprovPipeline({
            score: SCORE,
            base: { ...BASE, fretRange: { min: 5, max: 8 } },
            extraPrompt: '',
            apiKey: null,
            seed: 1,
            deps: noopDeps({ generate }),
        });

        expect(generate).toHaveBeenCalledTimes(1);
        expect(result.fatal).toBe(true);
        expect(result.notes).toBeNull();
        expect(result.error).toBe('显式窗口过窄');
        expect(result.messages).toContain('显式把位范围内无法生成，已中止');
    });

    it('本地最终失败时 fatal 并带上错误原文', async () => {
        const result = await runImprovPipeline({
            score: SCORE,
            base: BASE,
            extraPrompt: '',
            apiKey: null,
            seed: 1,
            deps: noopDeps({
                generate: () => { throw new Error('生成器内部错误'); },
            }),
        });

        expect(result.fatal).toBe(true);
        expect(result.notes).toBeNull();
        expect(result.error).toBe('生成器内部错误');
    });
});
