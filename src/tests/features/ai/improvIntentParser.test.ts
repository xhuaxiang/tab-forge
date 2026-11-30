/**
 * improvIntentParser — AI「意图解析」响应的逐字段白名单校验。
 *
 * AI 输出按不可信处理：坏字段/坏子键单独丢弃，只有 JSON 本身坏了才整包
 * 失败。证据这里只校验类型；是否真的来自残差由 resolveIntent 判断。
 */

import { describe, it, expect } from 'vitest';
import { LOCAL_IMPROV_CONFIG } from '../../../core/config.ts';
import { parseImprovIntentResponse } from '../../../features/ai/improvIntentParser.ts';

function parse(raw: unknown) {
    return parseImprovIntentResponse(
        typeof raw === 'string' ? raw : JSON.stringify(raw),
    );
}

describe('parseImprovIntentResponse — 正常解析', () => {
    it('完整字段一次通过，保留 value 与 evidence', () => {
        const result = parse({
            key: { value: 'C', evidence: 'C 调' },
            scaleType: { value: 'Major (Ionian)', evidence: '大调' },
            style: { value: 'Rock', evidence: '摇滚' },
            density: { value: '中', evidence: '中密度' },
            numMeasures: { value: 8, evidence: '8 小节' },
            timeSignature: { value: '4/4', evidence: '4/4 拍' },
            fingering: { value: 'La', evidence: 'La 指型' },
            fretRange: { value: { min: 5, max: 8 }, evidence: '5-8 品' },
            progression: { value: 'I-V-vi-IV', evidence: '1-5-6-4' },
            chordsPerMeasure: { value: 2, evidence: '每小节两个和弦' },
            rhythm: {
                value: { feel: 'swing', subdivision: 'eighth' },
                evidence: '摇摆八分',
            },
            dynamics: {
                value: { level: 'soft', accents: ['offbeats'] },
                evidence: '轻一点，重音在后半拍',
            },
            nonChordTones: { value: { policy: 'free' }, evidence: '自由一点' },
            phrase: {
                value: { lengthMeasures: 4, contour: 'arch' },
                evidence: '四小节一句，拱形',
            },
            practice: { value: 'fretboard', evidence: '熟悉指板' },
            unsupported: ['三连音'],
            rationale: '用户要求在 C 的 La 指型内练习。',
        });

        expect(result.error).toBeUndefined();
        expect(result.fields.key).toEqual({ value: 'C', evidence: 'C 调' });
        expect(result.fields.scaleType?.value).toBe('Major (Ionian)');
        expect(result.fields.style?.value).toBe('Rock');
        expect(result.fields.density?.value).toBe('中');
        expect(result.fields.numMeasures?.value).toBe(8);
        expect(result.fields.timeSignature?.value).toBe('4/4');
        expect(result.fields.fingering?.value).toBe('La');
        expect(result.fields.fretRange?.value).toEqual({ min: 5, max: 8 });
        expect(result.fields.progression?.value).toEqual([1, 5, 6, 4]);
        expect(result.fields.chordsPerMeasure?.value).toBe(2);
        expect(result.fields.rhythm?.value).toEqual({
            feel: 'swing',
            subdivision: 'eighth',
        });
        expect(result.fields.dynamics?.value).toEqual({
            level: 'soft',
            accents: ['offbeats'],
        });
        expect(result.fields.nonChordTones?.value).toEqual({ policy: 'free' });
        expect(result.fields.phrase?.value).toEqual({
            lengthMeasures: 4,
            contour: 'arch',
        });
        expect(result.practice).toEqual({ value: 'fretboard', evidence: '熟悉指板' });
        expect(result.unsupported).toEqual(['三连音']);
        expect(result.rationale).toBe('用户要求在 C 的 La 指型内练习。');
    });

    it('接受小调写法与和弦名进行的转换', () => {
        const result = parse({
            key: { value: 'Am', evidence: 'Am' },
            progression: { value: 'C G Am F', evidence: 'C G Am F' },
            practice: null,
        });

        expect(result.error).toBeUndefined();
        expect(result.fields.key?.value).toBe('Am');
        expect(result.fields.progression?.value).toEqual([
            { rootPitchClass: 0, quality: 'major' },
            { rootPitchClass: 7, quality: 'major' },
            { rootPitchClass: 9, quality: 'minor' },
            { rootPitchClass: 5, quality: 'major' },
        ]);
        expect(result.practice).toBeNull();
    });

    it('markdown 代码块与前后解释文字都能提取 JSON', () => {
        const result = parse(
            '好的，解析如下：\n```json\n{"key":{"value":"D","evidence":"D 调"},"practice":{"value":"ear","evidence":"练耳"}}\n```',
        );

        expect(result.error).toBeUndefined();
        expect(result.fields.key?.value).toBe('D');
        expect(result.practice).toEqual({ value: 'ear', evidence: '练耳' });
    });

    it('证据缺失不是解析错误，字段仍保留', () => {
        const result = parse({ key: { value: 'D' } });

        expect(result.error).toBeUndefined();
        expect(result.fields.key).toEqual({ value: 'D' });
    });

    it('证据不是字符串时按缺失处理', () => {
        const result = parse({ key: { value: 'D', evidence: 42 } });

        expect(result.fields.key).toEqual({ value: 'D' });
    });
});

describe('parseImprovIntentResponse — JSON 非法', () => {
    it('非 JSON 时报错并给出空字段', () => {
        const result = parseImprovIntentResponse('这不是 JSON');

        expect(result.error).toBe('AI 响应不是合法 JSON');
        expect(result.fields).toEqual({});
        expect(result.practice).toBeNull();
        expect(result.unsupported).toEqual([]);
        expect(result.rationale).toBe('');
    });

    it('顶层是数组时同样视为非法', () => {
        expect(parse([]).error).toBe('AI 响应不是合法 JSON');
    });
});

describe('parseImprovIntentResponse — 逐字段白名单', () => {
    it('非法字段逐项丢弃，不影响其他字段', () => {
        const result = parse({
            key: { value: 'H', evidence: 'H' },
            scaleType: { value: 'Techno', evidence: 'Techno' },
            style: { value: 'Metal', evidence: 'Metal' },
            density: { value: '极高', evidence: '极高' },
            timeSignature: { value: '11/16', evidence: '11/16' },
            fingering: { value: 'Do', evidence: 'Do' },
            progression: { value: '不是进行', evidence: '不是进行' },
            chordsPerMeasure: { value: 2.5, evidence: '两个半' },
            fretRange: { value: { min: '5', max: 8 }, evidence: '5-8 品' },
            numMeasures: { value: 8, evidence: '8 小节' },
        });

        expect(result.error).toBeUndefined();
        expect(result.fields).toEqual({ numMeasures: { value: 8, evidence: '8 小节' } });
    });

    it('小节数夹到配置范围，非整数直接丢弃', () => {
        expect(parse({ numMeasures: { value: 99 } }).fields.numMeasures?.value)
            .toBe(LOCAL_IMPROV_CONFIG.numMeasures.max);
        expect(parse({ numMeasures: { value: 1 } }).fields.numMeasures?.value)
            .toBe(LOCAL_IMPROV_CONFIG.numMeasures.min);
        expect(parse({ numMeasures: { value: 4.5 } }).fields.numMeasures)
            .toBeUndefined();
    });

    it('把位范围夹到可演奏范围并纠正反向区间', () => {
        expect(parse({ fretRange: { value: { min: -3, max: 30 } } })
            .fields.fretRange?.value).toEqual({
            min: LOCAL_IMPROV_CONFIG.playability.fretMin,
            max: LOCAL_IMPROV_CONFIG.playability.fretMax,
        });
        expect(parse({ fretRange: { value: { min: 10, max: 3 } } })
            .fields.fretRange?.value).toEqual({ min: 3, max: 10 });
        expect(parse({ fretRange: { value: { min: 5 } } }).fields.fretRange)
            .toBeUndefined();
        expect(parse({ fretRange: { value: { min: 4.6, max: 8.4 } } })
            .fields.fretRange?.value).toEqual({ min: 5, max: 8 });
        expect(parse({ fretRange: { value: { min: 9.7, max: 2.2 } } })
            .fields.fretRange?.value).toEqual({ min: 2, max: 10 });
    });

    it('每小节和弦数与本地扫描同为 1–16 整数', () => {
        expect(parse({ chordsPerMeasure: { value: 3 } })
            .fields.chordsPerMeasure?.value).toBe(3);
        expect(parse({ chordsPerMeasure: { value: 16 } })
            .fields.chordsPerMeasure?.value).toBe(16);
        expect(parse({ chordsPerMeasure: { value: 0 } })
            .fields.chordsPerMeasure).toBeUndefined();
        expect(parse({ chordsPerMeasure: { value: 17 } })
            .fields.chordsPerMeasure?.value).toBe(16);
        expect(parse({ chordsPerMeasure: { value: 2.5 } })
            .fields.chordsPerMeasure).toBeUndefined();
    });

    it('意图组逐子键白名单，非法子键单独丢弃', () => {
        const result = parse({
            rhythm: {
                value: { feel: 'swing', subdivision: 'triplet', bogus: 'x' },
                evidence: '摇摆',
            },
            dynamics: {
                value: { level: 'loud', accents: ['offbeats', 'everywhere'] },
                evidence: '重音在后半拍',
            },
            phrase: {
                value: { lengthMeasures: 3, contour: 'arch' },
                evidence: '拱形',
            },
        });

        expect(result.fields.rhythm?.value).toEqual({ feel: 'swing' });
        expect(result.fields.dynamics?.value).toEqual({ accents: ['offbeats'] });
        expect(result.fields.phrase?.value).toEqual({ contour: 'arch' });
    });

    it('意图组没有合法子键时整组丢弃', () => {
        const result = parse({
            rhythm: { value: { feel: 'bossa' }, evidence: 'bossa' },
            nonChordTones: { value: { policy: 'anything' }, evidence: '随便' },
        });

        expect(result.fields.rhythm).toBeUndefined();
        expect(result.fields.nonChordTones).toBeUndefined();
    });

    it('practice 不在白名单时置 null，缺省同样是 null', () => {
        expect(parse({ practice: { value: 'shred', evidence: '速弹' } }).practice)
            .toBeNull();
        expect(parse({}).practice).toBeNull();
        expect(parse({ practice: 'ear' }).practice).toBeNull();
    });

    it('unsupported 只留字符串、去空、最多 5 条，每条截到 200 字', () => {
        const result = parse({
            unsupported: [
                '一', '二', '三', '四', '五', '六',
                42,
                '   ',
                '长'.repeat(300),
            ],
        });

        expect(result.unsupported).toEqual(['一', '二', '三', '四', '五']);
    });

    it('rationale 非字符串置空，超长截到 300 字', () => {
        expect(parse({ rationale: 123 }).rationale).toBe('');
        expect(parse({ rationale: '理'.repeat(400) }).rationale)
            .toBe('理'.repeat(300));
    });
});
