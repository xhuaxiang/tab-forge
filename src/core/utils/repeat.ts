/**
 * repeat — 反复记号 → 实际演奏的小节顺序（纯函数，无副作用）
 *
 * 与 alphaTab 的 `MidiPlaybackController` 保持同一套语义：
 * - `repeatStart` 显式开启反复组；没有开始记号时从谱首（或上一组结束处）隐式成组；
 * - `repeatCount` 写在组内某小节 = 反复结束，总演奏遍数（2 = 两遍）；
 * - `repeatEnding` 为第 N 遍跳跃号，只在第 N 遍演奏该小节（1 = 第一遍）。
 *
 * 输出是「源乐谱小节下标」的播放顺序，同一个下标会在反复时出现多次。
 * 渲染 / GP 导出由 alphaTab 自己处理；这里只服务 Karplus 的线性调度。
 */

import type { Measure } from '../types/index.ts';
import { REPEAT_MAX_COUNT, REPEAT_MAX_ENDING } from '../config.ts';

/**
 * 播放顺序长度上限（嵌套反复的安全阀）。
 * 只有程序化构造的极端数据会触发；触发时 Karplus 截断，渲染/SoundFont 不截断。
 */
const MAX_PLAYED_MEASURES = 4096;

interface RepeatGroup {
    /** 组内第一小节的源下标 */
    opening: number;
    /** 组内所有反复结束小节的源下标（按出现顺序） */
    closings: number[];
    /** 组内至少有一个反复结束 */
    isClosed: boolean;
}

interface RepeatState {
    group: RepeatGroup;
    /** 每个结束点已经反复的遍数 */
    iterations: number[];
    /** 当前正在走的结束点 */
    closingIndex: number;
}

/**
 * 有效反复遍数（无结束 / 非法值返回 0）。
 *
 * 与 alphaTab 的 `MasterBar.repeatCount` 一致：`> 0` 就是反复结束，
 * `1` 是「结束但不回头」，构造反复组时同样要登记。
 */
function repeatCountOf(measure: Measure): number {
    const value = measure.repeatCount;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
    return Math.min(Math.floor(value), REPEAT_MAX_COUNT);
}

/** 反复结束后的额外遍数（alphaTab moveNext 的 `repeatCount - 1`） */
function extraRepeatCountOf(measure: Measure): number {
    return Math.max(0, repeatCountOf(measure) - 1);
}

/** 跳跃号 → alphaTab 的 alternateEndings 位掩码（第 N 遍 = 第 N-1 位） */
function endingMaskOf(measure: Measure): number {
    const value = measure.repeatEnding;
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    const ending = Math.floor(value);
    if (ending < 1 || ending > REPEAT_MAX_ENDING) return 0;
    return 1 << (ending - 1);
}

/**
 * 按 alphaTab 的规则建立反复组。
 *
 * 显式开始（`repeatStart`）会新开一组；没有显式开始的小节归入当前组，
 * 谱首没有当前组时隐式成组。反复结束标记归入当前组；若显式组出现嵌套，
 * 内层结束后回到外层。
 */
function buildRepeatGroups(measures: readonly Measure[]): {
    groupOf: Array<RepeatGroup | null>;
} {
    const groupOf: Array<RepeatGroup | null> = new Array(measures.length).fill(null);
    const opened: RepeatGroup[] = [];
    let current: RepeatGroup | null = null;
    let properlyOpened = 0;

    for (let i = 0; i < measures.length; i++) {
        const measure = measures[i];
        if (measure.repeatStart) {
            if (current?.isClosed) {
                // alphaTab 这里是有符号计数（可减到 -1），不能夹到 0：
                // 隐式组结束后再开显式组时，少算一层会让后续 :| 提前弹出外层组。
                opened.pop();
                properlyOpened--;
            }
            current = { opening: i, closings: [], isClosed: false };
            opened.push(current);
            properlyOpened++;
        } else if (!current) {
            current = { opening: i, closings: [], isClosed: false };
            opened.push(current);
        }

        groupOf[i] = current;
        if (repeatCountOf(measure) > 0) {
            current.closings.push(i);
            current.isClosed = true;
            // 还有外层组时才弹回外层；最外层结束后保留 current，
            // 让后续末尾小节仍归本组（alphaTab 的 `_properlyOpenedRepeatGroups > 1`）。
            if (properlyOpened > 1) {
                opened.pop();
                properlyOpened--;
                current = opened[opened.length - 1] ?? null;
            }
        }
    }

    return { groupOf };
}

/**
 * 计算实际演奏的小节顺序（源下标）。空谱返回空数组。
 *
 * 与 alphaTab 一致：无显式开始但出现反复结束的小节，按隐式反复组处理；
 * 跳跃号沿用前一小节的掩码，让多小节的第一/第二结尾都能被正确跳过。
 */
export function expandRepeatOrder(measures: readonly Measure[]): number[] {
    const length = measures.length;
    if (length === 0) return [];

    const { groupOf } = buildRepeatGroups(measures);
    const order: number[] = [];
    const stack: RepeatState[] = [];
    const onStack = new Set<RepeatGroup>();
    let previousEndings = 0;
    let index = 0;

    while (index < length && order.length < MAX_PLAYED_MEASURES) {
        const measure = measures[index];
        const group = groupOf[index];

        let endings = endingMaskOf(measure);
        if (endings === 0) endings = previousEndings;

        if (group && index === group.opening && group.isClosed && !onStack.has(group)) {
            stack.push({
                group,
                iterations: group.closings.map(() => 0),
                closingIndex: 0,
            });
            onStack.add(group);
            previousEndings = 0;
            endings = endingMaskOf(measure);
        }

        let shouldPlay = true;
        if (stack.length > 0 && endings !== 0) {
            const repeat = stack[stack.length - 1];
            const iteration = repeat.iterations[repeat.closingIndex] ?? 0;
            previousEndings = endings;
            shouldPlay = (endings & (1 << iteration)) !== 0;
        }
        if (shouldPlay) order.push(index);

        // 前进规则与 alphaTab MidiPlaybackController.moveNext 对齐：
        // 还有剩余遍数就跳回组首；否则切到下一个结束点，全部走完后弹出该组。
        const repeatsNeeded = extraRepeatCountOf(measure);
        if (stack.length > 0 && repeatsNeeded > 0) {
            const repeat = stack[stack.length - 1];
            const done = repeat.iterations[repeat.closingIndex] ?? 0;
            if (done < repeatsNeeded) {
                index = repeat.group.opening;
                repeat.iterations[repeat.closingIndex] = done + 1;
                for (let i = 0; i < repeat.closingIndex; i++) repeat.iterations[i] = 0;
                repeat.closingIndex = 0;
                previousEndings = 0;
            } else if (repeat.closingIndex < repeat.group.closings.length - 1) {
                repeat.closingIndex++;
                index++;
            } else {
                stack.pop();
                onStack.delete(repeat.group);
                index++;
            }
        } else {
            index++;
        }
    }

    return order;
}
