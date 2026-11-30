/**
 * generationOptions — scan/plan → 生成选项的等价性回归。
 *
 * 期望值是旧本地面板 `readLocalOptions` 的行为口径（硬编码），不是调用
 * 旧解析函数算出来的；用于锁住 Phase 2B 迁移后的输出。
 *
 * 分段、斜杠乐句长度、英文词边界属于已知有意差异，单独列在最后。
 */

import { describe, it, expect } from 'vitest';
import type { ImprovBriefOptions } from '../../../../core/types/improv/index.ts';
import { STANDARD_TUNING } from '../../../../core/types/index.ts';
import { scanImprovDescription } from '../../../../core/utils/improv/descriptionScan.ts';
import { resolveImprovPlan } from '../../../../core/utils/improv/resolveIntent.ts';
import { buildGenerationOptions } from '../../../../core/utils/improv/resolveIntent.ts';
import { matchDescriptionPractice } from '../../../../core/utils/improv/description.ts';

const BASE: ImprovBriefOptions = {
    numMeasures: 8,
    key: 'C',
    scaleType: 'Major (Ionian)',
    style: 'Rock',
    density: '中',
    timeSignature: '4/4',
};

function build(
    description: string,
    base: ImprovBriefOptions = BASE,
    seed = 42,
) {
    const scan = scanImprovDescription(description);
    const plan = resolveImprovPlan({ scan, base });
    return buildGenerationOptions({
        plan,
        scan,
        score: { key: 'C', tuning: { ...STANDARD_TUNING } },
        seed,
        practice: matchDescriptionPractice(description)?.value,
    });
}

const tuning = { ...STANDARD_TUNING };

describe('buildGenerationOptions — 与旧本地面板等价', () => {
    it('风格 / 密度 / 小节数 / 拍号一次覆盖', () => {
        const built = build('爵士 16 小节 高密度 7/8');

        expect(built.options).toEqual({
            numMeasures: 16,
            key: 'C',
            scaleType: 'Major (Ionian)',
            style: 'Jazz',
            density: '高',
            timeSignature: '7/8',
            tuning,
            seed: 42,
        });
        expect(built.descriptionChartExpanded).toBe(false);
    });

    it('只写调性时派生大小调音阶', () => {
        const built = build('D 大调');

        expect(built.options).toMatchObject({
            key: 'D',
            scaleType: 'Major (Ionian)',
        });
    });

    it('显式音阶覆盖调性派生的默认音阶', () => {
        const built = build('dorian');

        expect(built.options).toMatchObject({
            key: 'C',
            scaleType: 'Dorian',
        });
    });

    it('指型前缀调性同时生效', () => {
        const built = build('C 的 La 指型');

        expect(built.options).toMatchObject({
            key: 'C',
            scaleType: 'Major (Ionian)',
            fingering: 'La',
        });
    });

    it('把位范围直接进入选项', () => {
        const built = build('7-10品');

        expect(built.options.fretRange).toEqual({ min: 7, max: 10 });
    });

    it('标签进行解析成和弦步骤', () => {
        const built = build('和弦进行：C G Am F');

        expect(built.options.progression).toEqual([
            { rootPitchClass: 0, quality: 'major' },
            { rootPitchClass: 7, quality: 'major' },
            { rootPitchClass: 9, quality: 'minor' },
            { rootPitchClass: 5, quality: 'major' },
        ]);
        expect(built.options.chordChart).toBeUndefined();
        expect(built.descriptionChartExpanded).toBe(false);
    });

    it('小节写法展开成 chordChart，progression 同步折平', () => {
        const built = build('| C G | Am F |', { ...BASE, numMeasures: 4 });

        expect(built.options.progression).toEqual([
            { rootPitchClass: 0, quality: 'major' },
            { rootPitchClass: 7, quality: 'major' },
            { rootPitchClass: 9, quality: 'minor' },
            { rootPitchClass: 5, quality: 'major' },
        ]);
        expect(built.options.chordChart).toEqual([
            { measure: 0, start: 0, chord: { rootPitchClass: 0, quality: 'major' } },
            { measure: 0, start: 0.5, chord: { rootPitchClass: 7, quality: 'major' } },
            { measure: 1, start: 0, chord: { rootPitchClass: 9, quality: 'minor' } },
            { measure: 1, start: 0.5, chord: { rootPitchClass: 5, quality: 'major' } },
            { measure: 2, start: 0, chord: { rootPitchClass: 0, quality: 'major' } },
            { measure: 2, start: 0.5, chord: { rootPitchClass: 7, quality: 'major' } },
            { measure: 3, start: 0, chord: { rootPitchClass: 9, quality: 'minor' } },
            { measure: 3, start: 0.5, chord: { rootPitchClass: 5, quality: 'major' } },
        ]);
        expect(built.descriptionChartExpanded).toBe(true);
    });

    it('每小节多和弦在没有进行预设时用 [1] 展开（旧面板兜底）', () => {
        const built = build('', {
            ...BASE,
            numMeasures: 2,
            chordsPerMeasure: 2,
        });

        expect(built.options.chordChart).toEqual([
            { measure: 0, start: 0, chord: 1 },
            { measure: 0, start: 0.5, chord: 1 },
            { measure: 1, start: 0, chord: 1 },
            { measure: 1, start: 0.5, chord: 1 },
        ]);
        expect(built.descriptionChartExpanded).toBe(false);
    });

    it('每小节多和弦按进行等分', () => {
        const built = build('和弦进行：1 5 6 4', {
            ...BASE,
            numMeasures: 2,
            chordsPerMeasure: 2,
        });

        expect(built.options.chordChart).toEqual([
            { measure: 0, start: 0, chord: 1 },
            { measure: 0, start: 0.5, chord: 5 },
            { measure: 1, start: 0, chord: 6 },
            { measure: 1, start: 0.5, chord: 4 },
        ]);
    });

    it('练习意图由调用方匹配后写入选项', () => {
        const built = build('练推弦和揉弦');

        expect(built.options.practice).toBe('technique');
    });

    it('英文组合与中文同一口径', () => {
        const built = build('jazz 12 bars, high density, 6/8, in D major');

        expect(built.options).toEqual({
            numMeasures: 12,
            key: 'D',
            scaleType: 'Major (Ionian)',
            style: 'Jazz',
            density: '高',
            timeSignature: '6/8',
            tuning,
            seed: 42,
        });
    });

    it('描述覆盖面板与谱面同名字段（描述 > UI）', () => {
        const built = build('爵士 4 小节 低密度 3/4 F#m', {
            ...BASE,
            numMeasures: 16,
            key: 'C',
            scaleType: 'Major (Ionian)',
            style: 'Rock',
            density: '高',
            timeSignature: '4/4',
        });

        expect(built.options).toMatchObject({
            numMeasures: 4,
            key: 'F#m',
            scaleType: 'Natural Minor (Aeolian)',
            style: 'Jazz',
            density: '低',
            timeSignature: '3/4',
        });
    });
});

describe('buildGenerationOptions — 已知有意差异（不并入等价集）', () => {
    it('分段字段只留在 segments，不提升为全局选项', () => {
        const built = build('前 4 小节 摇滚，后面 爵士', { numMeasures: 8 });

        expect(built.options).not.toHaveProperty('style');
        expect(built.segments).toHaveLength(2);
        expect(built.segments[0].fields.style?.value).toBe('Rock');
        expect(built.segments[1].fields.style?.value).toBe('Jazz');
    });

    it('「每 4 小节一句」是乐句长度，不是总小节数', () => {
        const built = build('每4小节一句', {});

        expect(built.options).not.toHaveProperty('numMeasures');
    });

    it('英文单词内部不误命中风格关键词', () => {
        const built = build('rocky', {});

        expect(built.options).not.toHaveProperty('style');
    });
});
