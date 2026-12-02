/**
 * expandRepeatOrder 单元测试
 *
 * 反复语义与 alphaTab MidiPlaybackController 对齐：
 * |: … :| 两遍、第一/第二结尾、无开始记号的隐式组、异常遍数保护。
 */

import { describe, it, expect } from 'vitest';
import type { Measure } from '../../../core/types/index.ts';
import { expandRepeatOrder } from '../../../core/utils/repeat.ts';

function measure(partial: Partial<Measure> = {}): Measure {
    return {
        index: 0,
        notes: [],
        timeSignatureNumerator: 4,
        timeSignatureDenominator: 4,
        ...partial,
    };
}

describe('expandRepeatOrder', () => {
    it('空谱返回空顺序', () => {
        expect(expandRepeatOrder([])).toEqual([]);
    });

    it('没有反复记号时按原顺序', () => {
        expect(expandRepeatOrder([measure(), measure(), measure()])).toEqual([0, 1, 2]);
    });

    it('|: … :| 两遍：整段重复一次', () => {
        const measures = [
            measure({ repeatStart: true }),
            measure(),
            measure({ repeatCount: 2 }),
        ];
        expect(expandRepeatOrder(measures)).toEqual([0, 1, 2, 0, 1, 2]);
    });

    it('没有开始记号但出现反复结束时，从谱首隐式成组', () => {
        const measures = [measure(), measure({ repeatCount: 2 })];
        expect(expandRepeatOrder(measures)).toEqual([0, 1, 0, 1]);
    });

    it('第一/第二结尾：第二遍跳过第一结尾，接第二结尾', () => {
        const measures = [
            measure({ repeatStart: true }),
            measure(),
            measure({ repeatCount: 2, repeatEnding: 1 }),
            measure({ repeatEnding: 2 }),
        ];
        expect(expandRepeatOrder(measures)).toEqual([0, 1, 2, 0, 1, 3]);
    });

    it('第二遍只演奏第二结尾', () => {
        const measures = [
            measure({ repeatStart: true }),
            measure({ repeatCount: 2, repeatEnding: 1 }),
            measure({ repeatEnding: 2 }),
        ];
        expect(expandRepeatOrder(measures)).toEqual([0, 1, 0, 2]);
    });

    it('异常大的反复遍数被夹到格式上限，不会无限展开', () => {
        const measures = [measure({ repeatStart: true }), measure({ repeatCount: 1e9 })];
        const order = expandRepeatOrder(measures);
        expect(order.length).toBe(510); // 255 遍 × 2 小节
        expect(order.slice(0, 4)).toEqual([0, 1, 0, 1]);
    });

    it('反复结束不在开始之后时也能收敛', () => {
        const measures = [measure({ repeatStart: true, repeatCount: 2 }), measure()];
        expect(expandRepeatOrder(measures)).toEqual([0, 0, 1]);
    });

    it('repeatCount=1 只登记结束、不回头', () => {
        const measures = [measure({ repeatStart: true }), measure({ repeatCount: 1 })];
        expect(expandRepeatOrder(measures)).toEqual([0, 1]);
    });

    it('嵌套反复：内层走完后外层再走一遍', () => {
        const measures = [
            measure({ repeatStart: true }),
            measure({ repeatStart: true }),
            measure(),
            measure({ repeatCount: 2 }),
            measure({ repeatCount: 2 }),
        ];
        expect(expandRepeatOrder(measures)).toEqual([
            0, 1, 2, 3, 1, 2, 3, 4,
            0, 1, 2, 3, 1, 2, 3, 4,
        ]);
    });

    it('隐式组结束后接显式组：不会多播外层片段', () => {
        // 回归：alphaTab 的 _properlyOpenedRepeatGroups 可减到负数，
        // 夹到 0 会让下面的显式组少算一层，:| 提前弹出外层。
        const measures = [
            measure({ repeatCount: 2 }),
            measure(),
            measure({ repeatStart: true }),
            measure(),
            measure({ repeatStart: true }),
            measure({ repeatCount: 2 }),
            measure({ repeatCount: 2 }),
        ];
        expect(expandRepeatOrder(measures)).toEqual([
            0, 0, 1,
            2, 3,
            4, 5, 4, 5, 6,
            4, 5, 4, 5, 6,
        ]);
    });
});
