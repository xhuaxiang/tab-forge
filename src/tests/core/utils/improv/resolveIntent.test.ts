/**
 * resolveIntent — 子键级合并、优先级、分段覆盖与 dropped 精确性测试。
 */

import { describe, it, expect } from 'vitest';
import {
    buildGenerationOptions,
    resolveImprovPlan,
} from '../../../../core/utils/improv/resolveIntent.ts';
import { scanImprovDescription } from '../../../../core/utils/improv/descriptionScan.ts';
import type {
    ImprovDescriptionScan,
    ImprovFieldKey,
    ImprovFieldRecord,
    ImprovFieldSource,
    ImprovIntentFields,
    ImprovResidualPart,
    ImprovSegment,
    ImprovSegmentScopeSpec,
    ImprovTextSpan,
} from '../../../../core/types/improv/index.ts';

interface RecordOptions {
    source?: ImprovFieldSource;
    evidence?: string;
    span?: ImprovTextSpan;
    derivedFrom?: readonly ImprovFieldKey[];
}

function rec<T>(value: T, options: RecordOptions = {}): ImprovFieldRecord<T> {
    return {
        value,
        provenance: {
            source: options.source ?? 'local',
            ...(options.evidence ? { evidence: options.evidence } : {}),
            ...(options.span ? { span: options.span } : {}),
            ...(options.derivedFrom ? { derivedFrom: options.derivedFrom } : {}),
        },
    };
}

function emptyScan(
    text: string,
    fields: ImprovIntentFields = {},
    residual?: ImprovResidualPart[],
): ImprovDescriptionScan {
    return {
        text,
        fields,
        segments: [],
        residual: residual ?? (text === ''
            ? []
            : [{ text, span: { start: 0, end: text.length }, segmentId: null }]),
        consumedSpans: [],
        unsupported: [],
    };
}

function segment(
    id: string,
    scope: ImprovSegmentScopeSpec,
    fields: ImprovIntentFields = {},
    reset = false,
): ImprovSegment {
    return {
        id,
        scope,
        scopeText: '',
        scopeSpan: { start: 0, end: 0 },
        region: { start: 0, end: 0 },
        reset,
        fields,
        residual: [],
    };
}

describe('resolveImprovPlan — 子键级合并', () => {
    it('本地与 AI 各命中部分子键时按子键合并', () => {
        const scan = emptyScan('八分音符 摇摆一点', {
            rhythm: rec({ subdivision: 'eighth' }, {
                evidence: '八分音符',
                span: { start: 0, end: 4 },
            }),
        });

        const plan = resolveImprovPlan({
            scan,
            ai: {
                rhythm: {
                    value: { feel: 'swing' },
                    evidence: '摇摆一点',
                },
            },
        });

        expect(plan.fields.rhythm?.value).toEqual({
            feel: 'swing',
            subdivision: 'eighth',
        });
        expect(plan.fields.rhythm?.subkeyProvenance?.feel?.source).toBe('ai');
        expect(plan.fields.rhythm?.subkeyProvenance?.subdivision?.source).toBe('local');
    });

    it('再次合并组字段时保留候选已有的子键来源', () => {
        const scan = emptyScan('摇摆一点 八分音符', {
            rhythm: rec({ feel: 'swing' }, {
                evidence: '摇摆一点',
                span: { start: 0, end: 4 },
            }),
        });
        scan.segments = [
            segment('seg-0', { kind: 'firstN', count: 8 }, {
                rhythm: rec({ syncopation: 'heavy' }),
            }),
        ];

        const plan = resolveImprovPlan({
            scan,
            base: { numMeasures: 8 },
            ai: {
                rhythm: {
                    value: { subdivision: 'eighth' },
                    evidence: '八分音符',
                },
            },
        });
        const merged = plan.segments[0]?.effectiveFields.rhythm;

        expect(merged?.value).toEqual({
            feel: 'swing',
            subdivision: 'eighth',
            syncopation: 'heavy',
        });
        expect(merged?.subkeyProvenance?.feel?.source).toBe('local');
        expect(merged?.subkeyProvenance?.subdivision?.source).toBe('ai');
        expect(merged?.subkeyProvenance?.syncopation?.source).toBe('local');
    });
});

describe('resolveImprovPlan — 四级优先级', () => {
    it('local 显式 > ai 显式', () => {
        const scan = emptyScan('blues scale', {
            scaleType: rec('Dorian', { evidence: 'blues scale', span: { start: 0, end: 11 } }),
        });

        const plan = resolveImprovPlan({
            scan,
            ai: { scaleType: { value: 'Blues', evidence: 'blues scale' } },
        });

        expect(plan.fields.scaleType?.value).toBe('Dorian');
    });

    it('ai 显式 > local 派生', () => {
        const scan = emptyScan('C调 blues', {
            key: rec('C', { evidence: 'C调', span: { start: 0, end: 2 } }),
            scaleType: rec('Major (Ionian)', {
                source: 'derived',
                evidence: 'C调',
                span: { start: 0, end: 2 },
                derivedFrom: ['key'],
            }),
        });

        const plan = resolveImprovPlan({
            scan,
            ai: { scaleType: { value: 'Blues', evidence: 'blues' } },
        });

        expect(plan.fields.scaleType?.value).toBe('Blues');
    });

    it('local 派生 > ui', () => {
        const scan = emptyScan('C调', {
            scaleType: rec('Major (Ionian)', {
                source: 'derived',
                evidence: 'C调',
                span: { start: 0, end: 2 },
                derivedFrom: ['key'],
            }),
        });

        const plan = resolveImprovPlan({
            scan,
            base: { scaleType: 'Dorian' },
        });

        expect(plan.fields.scaleType?.value).toBe('Major (Ionian)');
        expect(plan.fields.scaleType?.provenance.source).toBe('derived');
    });

    it('没有本地/AI 时回落到 ui', () => {
        const plan = resolveImprovPlan({
            scan: emptyScan('随便'),
            base: { style: 'Rock', density: '低' },
        });

        expect(plan.fields.style?.value).toBe('Rock');
        expect(plan.fields.style?.provenance.source).toBe('ui');
        expect(plan.fields.density?.value).toBe('低');
    });
});

describe('resolveImprovPlan — 分段', () => {
    it('分段字段覆盖全局，plan.fields 保留全局值', () => {
        const scan = emptyScan('jazz rock', {
            style: rec('Jazz', { evidence: 'jazz', span: { start: 0, end: 4 } }),
        });
        scan.segments = [
            segment('seg-0', { kind: 'firstN', count: 4 }, {
                style: rec('Rock', { evidence: 'rock', span: { start: 5, end: 9 } }),
            }),
        ];

        const plan = resolveImprovPlan({ scan });

        expect(plan.fields.style?.value).toBe('Jazz');
        expect(plan.segments).toHaveLength(1);
        expect(plan.segments[0].startMeasure).toBe(0);
        expect(plan.segments[0].endMeasure).toBe(4);
        expect(plan.segments[0].effectiveFields.style?.value).toBe('Rock');
    });

    it('重叠段后写覆盖先写，并记录冲突与 measureOwners', () => {
        const scan = emptyScan('jazz rock', {
            style: rec('Jazz'),
        });
        scan.segments = [
            segment('seg-0', { kind: 'firstN', count: 4 }, { style: rec('Jazz') }),
            segment('seg-1', { kind: 'firstN', count: 3 }, { style: rec('Rock') }),
        ];

        const plan = resolveImprovPlan({ scan });

        expect(plan.conflicts).toEqual([
            {
                winnerId: 'seg-1',
                loserId: 'seg-0',
                startMeasure: 0,
                endMeasure: 3,
            },
        ]);
        expect(plan.measureOwners).toEqual(['seg-1', 'seg-1', 'seg-1', 'seg-0']);
    });

    it('reset 段清空继承值', () => {
        const scan = emptyScan('jazz free', {
            style: rec('Jazz'),
        });
        scan.segments = [
            segment('seg-0', { kind: 'afterPrevious' }, {}, true),
        ];

        const plan = resolveImprovPlan({ scan, base: { numMeasures: 8 } });

        expect(plan.segments[0]).toMatchObject({
            startMeasure: 0,
            endMeasure: 8,
            reset: true,
            inheritsGlobal: false,
        });
        expect(plan.segments[0].effectiveFields.style).toBeUndefined();
        expect(plan.fields.style?.value).toBe('Jazz');
    });

    it('非 reset 段继承全局字段', () => {
        const scan = emptyScan('jazz', {
            style: rec('Jazz'),
        });
        scan.segments = [
            segment('seg-0', { kind: 'afterPrevious' }, { density: rec('低') }),
        ];

        const plan = resolveImprovPlan({ scan, base: { numMeasures: 4 } });

        expect(plan.segments[0].inheritsGlobal).toBe(true);
        expect(plan.segments[0].effectiveFields.style?.value).toBe('Jazz');
        expect(plan.segments[0].effectiveFields.density?.value).toBe('低');
    });

    it('越界段丢弃并记录 warning，部分越界夹取', () => {
        const scan = emptyScan('rock');
        scan.segments = [
            segment('seg-0', { kind: 'measure', measure: 10 }, { style: rec('Rock') }),
            segment('seg-1', { kind: 'measureRange', start: 2, end: 10 }, {
                style: rec('Jazz'),
            }),
        ];

        const plan = resolveImprovPlan({ scan, base: { numMeasures: 4 } });

        expect(plan.segments).toHaveLength(1);
        expect(plan.segments[0].id).toBe('seg-1');
        expect(plan.segments[0].startMeasure).toBe(1);
        expect(plan.segments[0].endMeasure).toBe(4);
        expect(plan.warnings.map(warning => warning.code)).toEqual(
            expect.arrayContaining(['segmentOutOfRange', 'segmentClamped']),
        );
    });

    it('前10小节在4小节谱面上夹取并记录 segmentClamped', () => {
        const scan = emptyScan('rock');
        scan.segments = [
            segment('seg-0', { kind: 'firstN', count: 10 }, { style: rec('Rock') }),
            segment('seg-1', { kind: 'lastN', count: 10 }, { style: rec('Jazz') }),
        ];

        const plan = resolveImprovPlan({ scan, base: { numMeasures: 4 } });

        expect(plan.segments.map(item => [item.startMeasure, item.endMeasure]))
            .toEqual([[0, 4], [0, 4]]);
        expect(plan.warnings.map(warning => warning.code))
            .toEqual(['segmentClamped', 'segmentClamped']);
    });
});

describe('resolveImprovPlan — AI 校验', () => {
    it('证据不是原文子串的 AI 字段被丢弃', () => {
        const plan = resolveImprovPlan({
            scan: emptyScan('八分音符'),
            ai: { rhythm: { value: { feel: 'swing' }, evidence: '摇摆' } },
        });

        expect(plan.fields.rhythm).toBeUndefined();
        expect(plan.warnings.map(warning => warning.code)).toContain('aiEvidenceDropped');
    });

    it('证据落在已消费区（本地命中词）时丢弃', () => {
        const scan = emptyScan('swing 16小节', {}, [
            { text: '16小节', span: { start: 6, end: 10 }, segmentId: null },
        ]);
        const plan = resolveImprovPlan({
            scan,
            ai: { rhythm: { value: { feel: 'swing' }, evidence: 'swing' } },
        });

        expect(plan.fields.rhythm).toBeUndefined();
        expect(plan.warnings.map(warning => warning.code)).toContain('aiEvidenceDropped');
        expect(plan.warnings[0].messageKey).toBe('improv.plan.aiEvidenceDropped');
    });

    it('残差证据按空白归一化定位', () => {
        const scan = emptyScan('八分  摇摆', {}, [
            { text: '八分  摇摆', span: { start: 0, end: 6 }, segmentId: null },
        ]);
        const plan = resolveImprovPlan({
            scan,
            ai: { rhythm: { value: { feel: 'swing' }, evidence: '八分 摇摆' } },
        });

        expect(plan.fields.rhythm?.value.feel).toBe('swing');
        expect(plan.fields.rhythm?.provenance.evidence).toBe('八分  摇摆');
    });

    it('分段残差里的 AI 字段只影响该段，其余段不继承', () => {
        const scan = scanImprovDescription('前4小节 那种律动，后面爵士');
        const plan = resolveImprovPlan({
            scan,
            base: { numMeasures: 8 },
            ai: {
                rhythm: {
                    value: { feel: 'swing' },
                    evidence: '那种律动',
                },
            },
        });

        expect(plan.fields.rhythm).toBeUndefined();
        expect(plan.segments[0].fields.rhythm?.value.feel).toBe('swing');
        expect(plan.segments[0].fields.rhythm?.provenance.segmentId).toBe('seg-0');
        expect(plan.segments[0].effectiveFields.rhythm?.value.feel).toBe('swing');
        expect(plan.segments[1].fields.rhythm).toBeUndefined();
        expect(plan.segments[1].effectiveFields.rhythm).toBeUndefined();
    });

    it('分段残差里的 piece-level AI 字段丢弃并记 warning', () => {
        const scan = scanImprovDescription('前4小节 后面 转调');
        const plan = resolveImprovPlan({
            scan,
            base: { numMeasures: 8 },
            ai: { key: { value: 'C', evidence: '转调' } },
        });

        expect(plan.fields.key).toBeUndefined();
        expect(plan.segments[1].fields.key).toBeUndefined();
        expect(plan.warnings.find(
            warning => warning.code === 'aiSegmentFieldUnsupported',
        )).toMatchObject({
            segmentId: 'seg-1',
            messageKey: 'improv.plan.aiSegmentFieldUnsupported',
        });
    });
});

describe('buildGenerationOptions — dropped 精确性', () => {
    it('只消费 v1 字段，意图组与分段进入 extensions/segments/dropped', () => {
        const scan = emptyScan('swing arch long', {
            numMeasures: rec(4),
            rhythm: rec({ feel: 'swing', subdivision: 'eighth' }),
            phrase: rec({ contour: 'arch' }),
            chordsPerMeasure: rec(1),
        });
        scan.segments = [
            segment('seg-0', { kind: 'firstN', count: 2 }, {
                phrase: rec({ ending: 'long' }),
            }),
        ];

        const plan = resolveImprovPlan({ scan });
        const built = buildGenerationOptions({ plan, seed: 7 });

        expect(built.options.numMeasures).toBe(4);
        expect(built.options.seed).toBe(7);
        expect(built.extensions.rhythm?.value).toEqual({
            feel: 'swing',
            subdivision: 'eighth',
        });
        expect(built.segments).toHaveLength(1);
        expect(built.dropped.map(field => field.path).sort()).toEqual([
            'chordsPerMeasure',
            'phrase.contour',
            'rhythm.feel',
            'rhythm.subdivision',
            'segments[seg-0].phrase.ending',
        ]);
    });

    it('组内 dropped.source 取子键来源', () => {
        const scan = emptyScan('八分音符 摇摆一点', {
            rhythm: rec({ subdivision: 'eighth' }, { source: 'local' }),
        });

        const plan = resolveImprovPlan({
            scan,
            ai: {
                rhythm: {
                    value: { feel: 'swing' },
                    evidence: '摇摆一点',
                },
            },
        });
        const built = buildGenerationOptions({ plan });
        const sources = Object.fromEntries(
            built.dropped.map(field => [field.path, field.source]),
        );

        expect(sources['rhythm.subdivision']).toBe('local');
        expect(sources['rhythm.feel']).toBe('ai');
    });

    it('每小节多和弦生成 chordChart 后不再进 dropped', () => {
        const scan = emptyScan('2-5-1', {
            numMeasures: rec(4),
            progression: rec([1, 4, 5, 1] as const),
            chordsPerMeasure: rec(2),
        });

        const plan = resolveImprovPlan({ scan });
        const built = buildGenerationOptions({ plan });

        expect(built.options.progression).toEqual([1, 4, 5, 1]);
        expect(built.options.chordChart).toHaveLength(8);
        expect(built.dropped.map(field => field.path)).not.toContain('chordsPerMeasure');
    });

    it('描述「每小节 2 个和弦」按 [1] 展开且不产生 dropped', () => {
        const plan = resolveImprovPlan({
            scan: scanImprovDescription('每小节 2 个和弦'),
            base: { numMeasures: 4 },
        });
        const built = buildGenerationOptions({ plan });

        expect(built.options.chordChart).toHaveLength(8);
        expect(built.options.chordChart?.every(event => event.chord === 1)).toBe(true);
        expect(built.dropped.map(field => field.path)).not.toContain('chordsPerMeasure');
    });

    it('小节写法覆盖 AI progression 时，被覆盖字段进 dropped', () => {
        const text = '| C G | 用 1-5-6-4 的感觉';
        const scan = emptyScan(text);
        const plan = resolveImprovPlan({
            scan,
            ai: {
                progression: {
                    value: [1, 5, 6, 4] as const,
                    evidence: '用 1-5-6-4 的感觉',
                },
            },
        });
        const built = buildGenerationOptions({ plan });

        expect(built.descriptionChartExpanded).toBe(true);
        const dropped = built.dropped.find(field => field.path === 'progression');
        expect(dropped?.source).toBe('ai');
        expect(built.options.progression).not.toEqual([1, 5, 6, 4]);
    });

    it('小节写法与「每小节 N 个和弦」并存时，后者也进 dropped', () => {
        const text = '| C | 每小节 2 个和弦';
        const plan = resolveImprovPlan({
            scan: scanImprovDescription(text),
        });
        const built = buildGenerationOptions({ plan });

        expect(built.descriptionChartExpanded).toBe(true);
        const dropped = built.dropped.find(field => field.path === 'chordsPerMeasure');
        expect(dropped?.source).toBe('local');
    });

    it('分段内的 key/timeSignature 只进 dropped，小节写法不生成 progression', () => {
        const scan = scanImprovDescription(
            '前4小节 | C G | 后面 3/4 拍 D大调',
        );
        const plan = resolveImprovPlan({ scan, base: { numMeasures: 8 } });
        const built = buildGenerationOptions({ plan });
        const paths = built.dropped.map(field => field.path);

        expect(built.options.key).toBeUndefined();
        expect(built.options.timeSignature).toBeUndefined();
        expect(built.options.progression).toBeUndefined();
        expect(paths).not.toContain('segments[seg-0].progression');
        expect(paths).toContain('segments[seg-1].timeSignature');
        expect(paths).toContain('segments[seg-1].key');
    });
});
