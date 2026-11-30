/**
 * improvSummary — 状态栏摘要。
 *
 * 指型只有真正决定把位（或用户显式给了范围）时才按「已套用」显示；
 * 描述命中、溯源、残差、未消费意图、unsupported 与 plan 告警都以
 * `plan` 为唯一数据源。
 */

import { afterEach, describe, it, expect } from 'vitest';
import type { Note } from '../../../core/types/index.ts';
import type {
    ImprovPlan,
    LocalImprovResult,
} from '../../../core/types/improv/index.ts';
import { resolveLocalImprovOptions } from '../../../core/utils/improv/generate.ts';
import {
    matchGlobalPractice,
    scanImprovDescription,
} from '../../../core/utils/improv/descriptionScan.ts';
import {
    buildGenerationOptions,
    resolveImprovPlan,
} from '../../../core/utils/improv/resolveIntent.ts';
import { buildImprovSummary } from '../../../app/controls/improvSummary.ts';
import { setLocale } from '../../../core/i18n/index.ts';

afterEach(() => setLocale('zh-CN'));

const CJK = /[　-〿㐀-䶿一-鿿豈-﫿＀-￯]/;

function result(options: Parameters<typeof resolveLocalImprovOptions>[0]): LocalImprovResult {
    const notes: Note[] = [{ string: 1, fret: 5, duration: 0.25 }];
    return {
        notes,
        options: resolveLocalImprovOptions(options),
        harmony: [],
        phrases: [],
        maxLeapSemitones: 7,
    };
}

/** 与摘要同源的 plan；description 仅用于让摘要判断「已套用/未命中」 */
function planFrom(description: string, numMeasures = 8): ImprovPlan {
    return resolveImprovPlan({
        scan: scanImprovDescription(description),
        base: { numMeasures },
    });
}

function builtFrom(plan: ImprovPlan) {
    return buildGenerationOptions({
        plan,
        scan: plan.scan,
        practice: matchGlobalPractice(plan.scan)?.value,
    });
}

function summary(
    local: LocalImprovResult,
    plan: ImprovPlan = planFrom(''),
    description = '',
    extraWarnings: readonly string[] = [],
): string {
    return buildImprovSummary(local, 7, description, plan, builtFrom(plan), extraWarnings);
}

describe('buildImprovSummary — 指型', () => {
    it('指型生效时正常显示', () => {
        const text = summary(result({
            key: 'C',
            scaleType: 'Major (Ionian)',
            fingering: 'La',
        }));

        expect(text).toContain('指型 La');
        expect(text).not.toContain('未套用');
        expect(text).toContain('5-8 品');
    });

    it('指型换算失败时标注回退来源', () => {
        const text = summary(result({
            key: 'C',
            scaleType: 'Pentatonic Major',
            fingering: 'Si',
        }));

        expect(text).toContain('指型 Si（未套用，已回退风格把位）');
        expect(text).toContain('风格把位');
    });

    it('练习窗口兜底时同样标注', () => {
        const text = summary(result({
            key: 'C',
            scaleType: 'Pentatonic Major',
            fingering: 'Si',
            practice: 'fretboard',
        }));

        expect(text).toContain('指型 Si（未套用，已回退练习窗口）');
    });

    it('显式把位与指型并存时按已套用显示', () => {
        const text = summary(result({
            key: 'C',
            scaleType: 'Major (Ionian)',
            fingering: 'La',
            fretRange: { min: 5, max: 8 },
        }));

        expect(text).toContain('指型 La');
        expect(text).not.toContain('未套用');
        expect(text).toContain('把位来源 显式');
    });

    it('没有指型时不出现指型字样', () => {
        const text = summary(result({ key: 'C', scaleType: 'Major (Ionian)' }));

        expect(text).not.toContain('指型');
    });
});

describe('buildImprovSummary — plan 摘要', () => {
    it('描述命中时标记已套用并列出非 ui 来源', () => {
        const plan = planFrom('爵士 16 小节 7/8');
        const text = summary(result({ style: 'Jazz' }), plan, '爵士 16 小节 7/8');

        expect(text).toContain('描述已套用');
        expect(text).toContain('小节数=16（本地）');
        expect(text).toContain('风格=Jazz（本地）');
        expect(text).toContain('拍号=7/8（本地）');
    });

    it('描述没有命中可识别项时标记未命中', () => {
        const plan = planFrom('');
        const text = summary(result({}), plan, '随便弹点好听的');

        expect(text).toContain('描述未命中可识别项');
        expect(text).not.toContain('溯源');
    });

    it('溯源最多显示 5 项，多余项折叠', () => {
        const description = '爵士 16 小节 高密度 7/8 D大调 7-10品';
        const plan = planFrom(description);
        const text = summary(result({}), plan, description);

        expect(text.match(/=/g)).toHaveLength(5);
        expect(text).toContain('音符密度=高（本地）');
        expect(text).toContain('等');
        expect(text).not.toContain('拍号=7/8');
        expect(text).not.toContain('把位=7-10 品');
    });

    it('四组意图按组名展示，并提示 v1 未消费而不是已套用', () => {
        const description = '摇摆，强一点，加经过音，4小节一句';
        const plan = planFrom(description);
        const text = summary(result({}), plan, description);

        expect(text).not.toContain('描述已套用');
        expect(text).toContain('律动=swing（本地）');
        expect(text).toContain('力度=strong（本地）');
        expect(text).toContain('和弦外音=moderate（本地）');
        expect(text).toContain('乐句=4（本地）');
        expect(text).toContain('律动/力度/和弦外音/乐句已识别，v1 暂不参与生成');
        expect(text).toContain('已识别内容（分段或律动/力度/和弦外音/乐句）');
        expect(text).toContain('4 个已识别字段未参与生成');
    });

    it('只有分段字段时提示 v1 不消费，而不是笼统未命中', () => {
        const description = '前4小节 爵士';
        const plan = planFrom(description);
        const text = summary(result({}), plan, description);

        expect(text).not.toContain('描述已套用');
        expect(text).toContain('已识别内容（分段或律动/力度/和弦外音/乐句），v1 暂不参与生成');
        expect(text).not.toContain('描述未命中可识别项');
        expect(text).toContain('已识别 1 个分段');
    });

    it('practice 被回退为 none 时不按已套用展示', () => {
        const description = '熟悉指板';
        const plan = planFrom(description);
        const built = builtFrom(plan);
        expect(built.options.practice).toBe('fretboard');

        const text = buildImprovSummary(result({}), 7, description, plan, built);

        expect(text).not.toContain('描述已套用');
        expect(text).not.toContain('练习 熟悉指板');
        expect(text).toContain('已识别内容');
    });

    it('只有 chart 或 practice 时也算描述已套用', () => {
        const chartPlan = planFrom('| C G |');
        const chartText = summary(result({}), chartPlan, '| C G |');
        expect(chartText).toContain('描述已套用');

        const practicePlan = planFrom('熟悉指板');
        const practiceText = summary(
            result({ practice: 'fretboard' }),
            practicePlan,
            '熟悉指板',
        );
        expect(practiceText).toContain('描述已套用');
        expect(practiceText).toContain('练习 熟悉指板');
    });

    it('被生成选项丢弃的顶层字段不出现在溯源里', () => {
        const description = '| C G | 用 1-5-6-4 的感觉';
        const scan = scanImprovDescription(description);
        const plan = resolveImprovPlan({
            scan,
            ai: {
                progression: {
                    value: [1, 5, 6, 4] as const,
                    evidence: '用 1-5-6-4 的感觉',
                },
            },
        });
        const built = buildGenerationOptions({ plan, scan });
        const text = buildImprovSummary(result({}), 7, description, plan, built);

        expect(built.dropped.map(field => field.path)).toContain('progression');
        expect(text).not.toContain('和弦进行=');
        expect(text).toContain('1 个已识别字段未参与生成');
    });

    it('残差按原文展示，超长时按完整分片截断', () => {
        const description = '摇摆 随便弹点好听的';
        const plan = planFrom(description);
        const text = summary(result({}), plan, description);

        expect(text).toContain('残差：随便弹点好听的');

        const truncatedPlan = planFrom('');
        truncatedPlan.scan.residual = [
            { text: '甲'.repeat(250), span: { start: 0, end: 250 }, segmentId: null },
            { text: '乙'.repeat(150), span: { start: 250, end: 400 }, segmentId: null },
            { text: '丙', span: { start: 400, end: 401 }, segmentId: null },
        ];
        const longText = summary(result({}), truncatedPlan, '');

        expect(longText).toContain(`残差：${'甲'.repeat(250)}`);
        expect(longText).toContain('…（仅显示完整分片）');
        expect(longText).not.toContain('乙');
        expect(longText).not.toContain('丙');
    });

    it('unsupported 按 code 去重', () => {
        const plan = planFrom('');
        plan.scan.unsupported.push(
            { code: 'caged', key: 'improv.unsupported.caged' },
            { code: 'caged', key: 'improv.unsupported.caged' },
            { code: 'naturalNotes', key: 'improv.unsupported.naturalNotes' },
        );
        const text = summary(result({}), plan);

        expect(text.match(/CAGED/g)).toHaveLength(1);
        expect(text.match(/自然音/g)).toHaveLength(1);
    });

    it('AI 给出指型时抑制 CAGED 不支持提示', () => {
        const plan = planFrom('');
        plan.fields.fingering = {
            value: 'Mi',
            provenance: { source: 'ai' },
        };
        plan.scan.unsupported.push(
            { code: 'caged', key: 'improv.unsupported.caged' },
            { code: 'naturalNotes', key: 'improv.unsupported.naturalNotes' },
        );
        const text = summary(result({}), plan);

        expect(text).not.toContain('CAGED');
        expect(text).toContain('自然音');
    });

    it('plan 告警按 code 去重并只显示本地化文案', () => {
        const plan = planFrom('');
        plan.warnings.push(
            {
                code: 'segmentOutOfRange',
                messageKey: 'improv.plan.segmentOutOfRange',
                message: 'seg-0: out of range (total 8 measures)',
            },
            {
                code: 'segmentOutOfRange',
                messageKey: 'improv.plan.segmentOutOfRange',
                message: 'seg-1: out of range (total 8 measures)',
            },
        );
        const text = summary(result({}), plan);

        expect(text.match(/部分分段超出小节范围/g)).toHaveLength(1);
        expect(text).not.toContain('out of range');
        expect(text).not.toContain('{path}');
    });

    it('AI 原文告警追加在 plan 告警之后', () => {
        const plan = planFrom('');
        plan.warnings.push({
            code: 'aiFieldDropped',
            messageKey: 'improv.plan.aiFieldDropped',
            message: 'numMeasures: invalid AI value',
        });
        const text = summary(result({}), plan, '', ['AI 原文提示']);

        expect(text).toContain('部分 AI 字段取值不合法');
        expect(text.indexOf('部分 AI 字段取值不合法')).toBeLessThan(text.indexOf('AI 原文提示'));
    });
});

describe('buildImprovSummary — en', () => {
    it('英文摘要结构信息保留且无中文', () => {
        setLocale('en');
        const text = summary(result({
            key: 'C',
            scaleType: 'Major (Ionian)',
            fingering: 'La',
        }));

        expect(text).toContain('fingering La');
        expect(text).toContain('frets 5-8');
        expect(text).toContain('seed 7');
        expect(CJK.test(text)).toBe(false);
    });

    it('英文溯源与残差同样重建', () => {
        setLocale('en');
        const description = 'jazz 8 bars then 随便弹';
        const plan = planFrom(description);
        const text = summary(result({}), plan, description);

        expect(text).toContain('source:');
        expect(text).toContain('Style=Jazz (local)');
        expect(text).toContain('residual:');
        expect(text).toContain('description applied');
    });
});
