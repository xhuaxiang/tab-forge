/**
 * improvService — 两段请求的 user prompt 构造（纯函数部分）。
 *
 * intent 只能看到「已消费位置参考 + 残差原文」，不能把整段原始描述当证据
 * 来源；patch 的拍位表一旦序列化偏差，AI 补丁会定位到错拍，所以这里钉住：
 * 休止占 slotIndex、和弦组与和弦名按小节编号、把位来源可见。
 */

import { describe, it, expect, vi } from 'vitest';
import { STANDARD_TUNING } from '../../../core/types/tuning/index.ts';
import type { Note, TabScore } from '../../../core/types/index.ts';
import type {
    ImprovBriefOptions,
    LocalImprovResult,
} from '../../../core/types/improv/index.ts';
import {
    generateLocalImprovisation,
    resolveLocalImprovOptions,
} from '../../../core/utils/improv/generate.ts';
import {
    resolveImprovPlan,
    scanImprovDescription,
} from '../../../core/utils/improv/index.ts';
import {
    buildIntentUserPrompt,
    buildPatchUserPrompt,
} from '../../../features/ai/improvService.ts';
import { LOCAL_IMPROV_CONFIG } from '../../../core/config.ts';

// 真实 aiService → systemPromptEditor 在模块顶层读 document，node 环境跑不了
vi.mock('../../../features/ai/aiService.ts', () => ({
    callDeepSeek: vi.fn(),
    getApiKey: vi.fn(async () => null),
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
    style: 'Folk',
    density: '中',
    timeSignature: '4/4',
};

function intentPrompt(extraPrompt: string, base: ImprovBriefOptions = BASE): string {
    const scan = scanImprovDescription(extraPrompt);
    const plan = resolveImprovPlan({ scan, base });
    return buildIntentUserPrompt({ score: SCORE, base, scan, plan });
}

describe('buildIntentUserPrompt', () => {
    it('包含乐谱、面板选项与本地已识别值', () => {
        const text = intentPrompt('主要在 C 的 La 指型上即兴，加点三连音');

        expect(text).toContain('## 当前乐谱');
        expect(text).toContain('- 调性：C');
        expect(text).toContain('- 拍号：4/4');
        expect(text).toContain('- 小节数：2');
        expect(text).toContain('"fingering": "La"');
        expect(text).toContain('## 全局残差（可解析）');
        expect(text).toContain('三连音');
        expect(text).toContain('只输出 JSON。所有 evidence 必须从上方残差原文逐字复制。');
    });

    it('已消费内容打成下划线，不把整段原文交给 AI 当证据来源', () => {
        const text = intentPrompt('主要在 C 的 La 指型上即兴，加点三连音');

        expect(text).toContain('## 描述位置参考');
        expect(text).toMatch(/_{2,}/);
        expect(text).not.toContain('主要在 C 的 La 指型上即兴');
    });

    it('本地已识别值只带 value，不带 provenance / evidence', () => {
        const text = intentPrompt('C 的 La 指型，后面三连音');

        expect(text).toContain('"fingering": "La"');
        expect(text).not.toContain('"provenance"');
        expect(text).not.toContain('"evidence"');
    });

    it('分段残差按段标出 id 与作用域，段内已识别值单独展示', () => {
        const text = intentPrompt('前4小节 爵士 后面 三连音');

        expect(text).toContain('### seg-1（后面）');
        expect(text).toContain('三连音');
        expect(text).toContain('- seg-0（前4小节）：');
        expect(text).toContain('"style":"Jazz"');
    });

    it('空要求显示占位', () => {
        const text = intentPrompt('   ');

        expect(text).toContain('（无）');
    });

    it('残差超限时按完整分片截断并提示', () => {
        const scan = scanImprovDescription('氛围慵懒一些');
        const parts = ['甲'.repeat(150), '乙'.repeat(150), '丙'.repeat(150), '尾部不应出现'];
        const longScan = {
            ...scan,
            residual: parts.map((text, index) => ({
                text,
                span: { start: index, end: index },
                segmentId: null,
            })),
        };
        const text = buildIntentUserPrompt({
            score: SCORE,
            base: BASE,
            scan: longScan,
            plan: resolveImprovPlan({ scan: longScan, base: BASE }),
        });

        expect(text).toContain('甲'.repeat(150));
        expect(text).toContain('乙'.repeat(150));
        expect(text).not.toContain('丙'.repeat(150));
        expect(text).not.toContain('尾部不应出现');
        expect(text).toContain('残差已截断');
    });
});

describe('buildPatchUserPrompt', () => {
    function localOf(notes: Note[], fretRange?: { min: number; max: number }): LocalImprovResult {
        return {
            notes,
            options: resolveLocalImprovOptions({
                key: 'C',
                scaleType: 'Major (Ionian)',
                style: 'Folk',
                density: '中',
                numMeasures: 1,
                timeSignature: '4/4',
                fretRange,
            }),
            harmony: [],
            phrases: [],
            maxLeapSemitones: 7,
        };
    }

    it('休止占 slotIndex，拍位表可见，标签为未处理残差', () => {
        const text = buildPatchUserPrompt({
            score: SCORE,
            local: localOf([
                { string: 4, fret: 2, duration: 0.5 },
                { duration: 0.5, isRest: true },
            ]),
            residualText: '这里轻一点',
        });

        // 休止占 1 号拍位，后面的 AI 补丁才能对准
        expect(text).toMatch(/"slotIndex":\s*1[\s\S]*"rest":\s*true/);
        expect(text).toContain('- （无和声信息）');
        expect(text).toContain('## 本地未处理的描述残差');
        expect(text).toContain('这里轻一点');
        expect(text).toContain('最多返回');
    });

    it('把位来源与和弦名写进 prompt', () => {
        const local = generateLocalImprovisation({
            key: 'C',
            scaleType: 'Major (Ionian)',
            style: 'Folk',
            density: '中',
            numMeasures: 1,
            timeSignature: '4/4',
            fretRange: { min: 5, max: 8 },
            seed: 3,
        });

        const text = buildPatchUserPrompt({
            score: SCORE,
            local,
            residualText: '',
        });

        expect(text).toContain('- 把位：5-8 品（来源：explicit）');
        expect(text).toContain('- 第 1 小节：');
        expect(text).toContain('"slotIndex": 0');
    });

    it('分段残差的作用域标签原样进入 prompt', () => {
        const text = buildPatchUserPrompt({
            score: SCORE,
            local: localOf([]),
            residualText: '',
            residualParts: ['[全曲] 轻一点', '[seg-0 前4小节] 收尾'],
        });

        expect(text).toContain('[全曲] 轻一点');
        expect(text).toContain('[seg-0 前4小节] 收尾');
    });

    it('残差按分片边界截断并提示', () => {
        const text = buildPatchUserPrompt({
            score: SCORE,
            local: localOf([]),
            residualText: '不会被采用的拼接文本',
            residualParts: [
                '甲'.repeat(150),
                '乙'.repeat(150),
                '丙'.repeat(150),
                '尾部不应出现',
            ],
        });

        expect(text).toContain('甲'.repeat(150));
        expect(text).toContain('乙'.repeat(150));
        expect(text).not.toContain('丙'.repeat(150));
        expect(text).not.toContain('尾部不应出现');
        expect(text).not.toContain('不会被采用的拼接文本');
        expect(text).toContain('残差已截断');
        expect(LOCAL_IMPROV_CONFIG.description.maxResidualChars).toBe(400);
    });
});
