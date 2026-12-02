/**
 * findLastIndexAtOrBefore 单元测试
 *
 * 播放位置 → 小节号依赖这个二分：反复时同一个小节会出现多次，
 * 必须落在最后一个起点不晚于当前位置的条目上。
 */

import { describe, it, expect } from 'vitest';
import { findLastIndexAtOrBefore } from '../../../core/utils/search.ts';

describe('findLastIndexAtOrBefore', () => {
    it('空数组返回 -1', () => {
        expect(findLastIndexAtOrBefore([], 0)).toBe(-1);
    });

    it('早于首项时落在第一个条目', () => {
        expect(findLastIndexAtOrBefore([100, 200, 300], 0)).toBe(0);
    });

    it('恰在边界上返回该条目', () => {
        expect(findLastIndexAtOrBefore([100, 200, 300], 200)).toBe(1);
    });

    it('落在两项之间返回前一项', () => {
        expect(findLastIndexAtOrBefore([100, 200, 300], 250)).toBe(1);
    });

    it('晚于末项返回最后一项', () => {
        expect(findLastIndexAtOrBefore([100, 200, 300], 999)).toBe(2);
    });

    it('重复值返回最后一个下标', () => {
        expect(findLastIndexAtOrBefore([0, 100, 100, 100, 200], 100)).toBe(3);
    });
});
