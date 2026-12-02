/**
 * search — 有序数组查找（纯函数，无副作用）
 *
 * 播放位置 → 小节号会用到：反复时同一个小节出现多次，
 * 只能按「演奏起点」回查当前是第几个条目。
 */

/**
 * 在升序数组中查找最后一个 `<= value` 的下标。
 *
 * - 空数组返回 -1；
 * - `value` 早于首项时返回 0（落在第一个条目上）；
 * - 数组里允许重复值，返回最后一个满足条件的下标。
 */
export function findLastIndexAtOrBefore(sorted: readonly number[], value: number): number {
    if (sorted.length === 0) return -1;
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] <= value) lo = mid + 1;
        else hi = mid;
    }
    return Math.max(0, lo - 1);
}
