/**
 * measureRepeatBar — 选中小节的反复记号操作条
 *
 * 点击谱面/小节数字选中某小节后出现：|: 起始、:| 终止、1. / 2. 结尾。
 * 状态全部来自 scoreStore（数据变更走 store 动作），这里只做 DOM 显隐与高亮。
 * 渲染器无关；由 render.ts 的 renderHighlight 统一刷新。
 */

import { scoreStore } from '../../core/stores/scoreStore.ts';
import { $ } from '../dom.ts';
import { t } from '../../core/i18n/index.ts';

let inited = false;

/** 按钮 id → 点击动作（动作只改选中小节） */
const ACTIONS: ReadonlyArray<readonly [string, (measureIndex: number) => void]> = [
    ['repeatStartBtn', (index) => { scoreStore.toggleRepeatStart(index); }],
    ['repeatEndBtn', (index) => { scoreStore.toggleRepeatEnd(index); }],
    ['repeatEnding1Btn', (index) => { scoreStore.toggleRepeatEnding(index, 1); }],
    ['repeatEnding2Btn', (index) => { scoreStore.toggleRepeatEnding(index, 2); }],
];

function init(): void {
    if (inited) return;
    inited = true;
    for (const [id, action] of ACTIONS) {
        $(id)?.addEventListener('click', () => {
            const selected = scoreStore.selectedMeasure;
            if (selected === null) return;
            action(selected);
        });
    }
}

function setActive(id: string, active: boolean): void {
    $(id)?.classList.toggle('active', active);
}

/** 懒初始化 + 立即刷新（由 render.ts 的 renderHighlight 统一调用） */
export function syncMeasureRepeatBar(): void {
    init();
    const root = $('measureRepeatBar');
    if (!root) return;

    const selected = scoreStore.selectedMeasure;
    const measure = selected === null ? null : scoreStore.score.measures[selected];
    if (selected === null || !measure) {
        root.style.display = 'none';
        return;
    }

    root.style.display = '';
    const label = $('measureRepeatLabel');
    if (label) label.textContent = t('repeat.label', { measure: selected + 1 });
    setActive('repeatStartBtn', !!measure.repeatStart);
    setActive('repeatEndBtn', (measure.repeatCount ?? 0) > 1);
    setActive('repeatEnding1Btn', measure.repeatEnding === 1);
    setActive('repeatEnding2Btn', measure.repeatEnding === 2);
}
