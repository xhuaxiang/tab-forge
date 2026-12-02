/**
 * scoreStore — 乐谱数据状态管理
 *
 * 类似 Pinia store 的命名风格，
 * 集中管理 TabScore 及相关操作。
 */

import type { TabScore, Measure, Note, Tuning, EditCursor } from '../types/index.ts';
import { locateSlotAt, measureTotalBeats, measureCapacity, canAddToMeasure, createEmptyMeasure, parseTimeSignature } from '../utils/measureUtils.ts';
import { applyNoteChange, muteNoteGroup } from '../utils/measureEdit.ts';
import { groupFlatNotes, nextChordGroupId, validateNoteGroup } from '../utils/noteGroup.ts';
import { SCORE_DEFAULTS, REPEAT_DEFAULT_COUNT, REPEAT_MAX_ENDING } from '../config.ts';
import { t } from '../i18n/index.ts';

export const scoreStore = {
    /** 乐谱数据 */
    score: {
        title: '--',
        artist: '',
        tuning: { ...SCORE_DEFAULTS.tuning },
        bpm: SCORE_DEFAULTS.bpm,
        measures: [] as Measure[],
        key: SCORE_DEFAULTS.key,
        timeSignature: SCORE_DEFAULTS.timeSignature,
        remarks: '',
    } as TabScore,

    /** 当前选中的小节索引（null = 未选中；未选中时添加操作落到末尾小节） */
    selectedMeasure: null as number | null,
    /** 当前选中的弦号 (1-6) */
    selectedString: 1,
    /** 谱面只读光标（小节 × 拍位 × 弦）；null = 未定位 */
    editCursor: null as EditCursor | null,

    // ============================================================
    // 变更通知（集中触发渲染，eventHandlers 不再手动 render()）
    // ============================================================

    /** 数据变更回调（由 state 注入 render，整谱重渲染用） */
    onChange: null as (() => void) | null,
    /** 选中小节变化回调（轻量：仅刷新高亮/导航，不整谱重渲染） */
    onSelectChange: null as (() => void) | null,
    /** 批量静默深度：>0 时不触发通知，归零时通知一次 */
    _batchDepth: 0,

    /** 注入数据变更回调 */
    setOnChange(fn: () => void): void {
        this.onChange = fn;
    },

    /** 注入选中变化回调 */
    setOnSelectChange(fn: () => void): void {
        this.onSelectChange = fn;
    },

    /** 开始批量变更（如 AI 生成，期间不逐条渲染） */
    beginBatch(): void {
        this._batchDepth++;
    },

    /** 结束批量变更，归零时通知一次；未 beginBatch 时为空操作 */
    endBatch(): void {
        if (this._batchDepth === 0) return;
        this._batchDepth--;
        if (this._batchDepth === 0) this._notify();
    },

    /** 通知渲染（批量静默中不通知） */
    _notify(): void {
        if (this._batchDepth === 0) this.onChange?.();
    },

    // ============================================================
    // Actions
    // ============================================================

    /** 当前实际生效的活动小节索引（选中或末尾小节；空谱返回 0） */
    activeMeasureIndex(): number {
        const len = this.score.measures.length;
        if (len === 0) return 0;
        if (this.selectedMeasure === null) return len - 1;
        return Math.min(Math.max(this.selectedMeasure, 0), len - 1);
    },

    /**
     * 选中某一小节（null 取消选中）。选中变化走轻量 onSelectChange，不整谱重渲染。
     *
     * 光标只跟随同一个小节：改选到别的小节（或取消选中）时清空 `editCursor`，
     * 避免 HUD/覆盖层还停在上一个小节。同一小节内改选保留光标。
     * 选中与光标无论是否同时变化，都只通知一次。
     */
    selectMeasure(index: number | null): number | null {
        const len = this.score.measures.length;
        if (len === 0 || index === null) {
            const selectionChanged = this.selectedMeasure !== null;
            const cursorChanged = this.editCursor !== null;
            this.selectedMeasure = null;
            this.editCursor = null;
            if (selectionChanged || cursorChanged) this.onSelectChange?.();
            return null;
        }
        const clamped = Math.max(0, Math.min(index, len - 1));
        const selectionChanged = this.selectedMeasure !== clamped;
        // 光标属于另一个小节时随改选清空；同小节保持
        const cursorChanged = this.editCursor !== null && this.editCursor.measureIndex !== clamped;
        this.selectedMeasure = clamped;
        if (cursorChanged) this.editCursor = null;
        if (selectionChanged || cursorChanged) this.onSelectChange?.();
        return clamped;
    },

    /** 获取当前活动（选中或末尾）小节；空谱时自动创建第一个小节 */
    getActiveMeasure(): Measure {
        const { score } = this;
        if (score.measures.length === 0) {
            const m = createEmptyMeasure(0, score.timeSignature);
            score.measures.push(m);
            this.selectedMeasure = null;
            return m;
        }
        return score.measures[this.activeMeasureIndex()];
    },

    /** 添加新小节（追加到末尾；不自动选中，默认仍向末尾小节添加） */
    addMeasure(): number {
        const i = this.score.measures.length;
        const m = createEmptyMeasure(i, this.score.timeSignature);
        this.score.measures.push(m);
        this._notify();
        return i + 1;
    },

    /** 删除最后一个小节（选中越界时取消选中；光标随整谱缩短清空） */
    deleteLastMeasure(): boolean {
        if (this.score.measures.length === 0) {
            // 空谱没有可删的小节，但残留光标同样必须清掉（保持「无小节 = 无光标」）
            this.editCursor = null;
            return false;
        }
        this.score.measures.pop();
        this.editCursor = null;
        if (this.selectedMeasure !== null && this.selectedMeasure >= this.score.measures.length) {
            this.selectedMeasure = null;
        }
        this._notify();
        return true;
    },

    /**
     * 切换小节的反复开始记号（|:）。
     * @returns ok=false 表示小节不存在；active 为切换后的状态
     */
    toggleRepeatStart(measureIndex: number): { ok: boolean; active: boolean } {
        const measure = this.score.measures[measureIndex];
        if (!measure) return { ok: false, active: false };
        measure.repeatStart = !measure.repeatStart;
        this._notify();
        return { ok: true, active: !!measure.repeatStart };
    },

    /**
     * 切换小节的反复结束记号（:|，默认演奏两遍）。
     * @returns ok=false 表示小节不存在；active 为切换后的状态
     */
    toggleRepeatEnd(measureIndex: number): { ok: boolean; active: boolean } {
        const measure = this.score.measures[measureIndex];
        if (!measure) return { ok: false, active: false };
        if ((measure.repeatCount ?? 0) > 1) delete measure.repeatCount;
        else measure.repeatCount = REPEAT_DEFAULT_COUNT;
        this._notify();
        return { ok: true, active: (measure.repeatCount ?? 0) > 1 };
    },

    /**
     * 切换小节的第一/第二遍跳跃号（1./2. 结尾）。
     * 再点同一个结尾号会清除；点另一个则改到那个结尾。
     * @returns ok=false 表示小节不存在或结尾号非法；active 为切换后的状态
     */
    toggleRepeatEnding(measureIndex: number, ending: number): { ok: boolean; active: boolean } {
        const measure = this.score.measures[measureIndex];
        if (!measure) return { ok: false, active: false };
        const value = Math.floor(ending);
        if (!Number.isFinite(value) || value < 1 || value > REPEAT_MAX_ENDING) {
            return { ok: false, active: false };
        }
        if (measure.repeatEnding === value) delete measure.repeatEnding;
        else measure.repeatEnding = value;
        this._notify();
        return { ok: true, active: measure.repeatEnding === value };
    },

    /** 清空所有小节 */
    clear(): void {
        this.score.measures = [];
        this.selectedMeasure = null;
        this.editCursor = null;
        this._notify();
    },

    /**
     * 设置谱面只读光标（null = 清空）。
     *
     * 只做 clamp + 同步 selectedMeasure，走轻量 onSelectChange，不触发整谱重渲染。
     * 空谱时忽略光标。
     */
    setEditCursor(cursor: EditCursor | null): void {
        const len = this.score.measures.length;
        if (cursor === null || len === 0) {
            if (this.editCursor === null) return;
            this.editCursor = null;
            this.onSelectChange?.();
            return;
        }

        const rawMeasure = Number.isFinite(cursor.measureIndex) ? Math.round(cursor.measureIndex) : 0;
        const measureIndex = Math.max(0, Math.min(rawMeasure, len - 1));
        const measure = this.score.measures[measureIndex];
        const maxBeat = measureTotalBeats(measure);
        const rawBeat = Number.isFinite(cursor.beatOffset) ? cursor.beatOffset : 0;
        const beatOffset = Math.max(0, Math.min(rawBeat, maxBeat));
        // 当前应用按 6 弦吉他建模（应用弦号固定 1..6）；多弦支持是另一项扩展。
        const rawString = Number.isFinite(cursor.string) ? Math.round(cursor.string) : 1;
        const string = Math.max(1, Math.min(rawString, 6));

        const prev = this.editCursor;
        const unchanged = prev !== null
            && prev.measureIndex === measureIndex
            && Math.abs(prev.beatOffset - beatOffset) < 1e-6
            && prev.string === string
            && this.selectedMeasure === measureIndex;
        if (unchanged) return;

        this.editCursor = { measureIndex, beatOffset, string };
        this.selectedMeasure = measureIndex;
        this.onSelectChange?.();
    },

    /** 添加音符到当前小节（单音/休止符/和弦音符统一走此方法） */
    addNote(note: Note): void {
        const measure = this.getActiveMeasure();
        measure.notes.push(note);
        this._notify();
    },

    /**
     * 批量添加同一拍位的多个音符（多弦录入/和弦）。
     *
     * 与逐条 addNote 的区别：只触发一次渲染。与 insertNotesAt 共用
     * validateNoteGroup（非空 / 弦号齐全 / 同弦不重复），非法整组不写。
     */
    addNotes(notes: Note[]): { ok: boolean; reason?: string } {
        const error = validateNoteGroup(notes);
        if (error) return { ok: false, reason: error };
        const measure = this.getActiveMeasure();
        measure.notes.push(...notes);
        this._notify();
        return { ok: true };
    },

    /**
     * 用拍平音符重建整谱（AI 生成 / Prompt 调试结果导入）。
     * 按 chordGroup 分组成拍位，按拍号容量填满切小节，末尾补足到 minMeasures 小节。
     * @returns 实际写入的音符数
     */
    loadNotes(notes: Note[], minMeasures: number): number {
        this.beginBatch();
        this.clear();
        if (this.score.measures.length === 0) this.addMeasure();

        // 按 chordGroup 分组成拍位：和弦整体进一小节，不被切开，容量按拍位计
        const slots = groupFlatNotes(notes);

        let written = 0;
        for (const slot of slots) {
            const dur = slot[0].duration || 0.25;
            let measure = this.getActiveMeasure();
            if (!canAddToMeasure(measure, dur)) {
                this.addMeasure();
                measure = this.getActiveMeasure();
            }
            if (slot[0].isRest) {
                this.addRest(dur);
                written++;
                continue;
            }
            // 和弦内同弦去重（避免同一 X 上音符重叠），其余按序写入
            const seenStrings = new Set<number>();
            for (const n of slot) {
                if (n.isRest || n.string === undefined) continue;
                if (seenStrings.has(n.string)) continue;
                seenStrings.add(n.string);
                this.addNote(n);
                written++;
            }
        }

        // 补足小节数（AI 按拍容量重排后可能少于配置数）
        while (this.score.measures.length < minMeasures) {
            this.addMeasure();
        }
        this.endBatch(); // 批量结束，统一渲染一次
        return written;
    },

    /** 添加休止符到当前小节 */
    addRest(duration: number): void {
        const measure = this.getActiveMeasure();
        if (!measure.notes) measure.notes = [];
        measure.notes.push({ isRest: true, duration } as Note);
        this._notify();
    },

    /** 在指定小节、指定拍偏移处插入音符（供 alphaTab 点击编辑） */
    insertNoteAt(measureIndex: number, beatOffset: number, note: Note): { ok: boolean; reason?: string } {
        return this.insertNotesAt(measureIndex, beatOffset, [note]);
    },

    /**
     * 在指定小节、指定拍偏移处插入同一拍位的多个音符。
     *
     * 原子操作：先完成全部校验再写入，任一根弦冲突/容量不足则整组不写。
     * 目标拍是休止符 → 整组替换；已有音符 → 合并成同一 chordGroup（时值对齐原拍）。
     */
    insertNotesAt(measureIndex: number, beatOffset: number, notes: Note[]): { ok: boolean; reason?: string } {
        const error = validateNoteGroup(notes);
        if (error) return { ok: false, reason: error };
        const measure = this.score.measures[measureIndex];
        if (!measure) return { ok: false, reason: t('core.measureMissing') };

        const all = measure.notes;
        const loc = locateSlotAt(measure, beatOffset);

        // 目标拍是休止 → 整组替换（「空白拍」场景）
        if (loc.kind === 'slot' || loc.kind === 'inside') {
            const slot = loc.slot;
            if (slot[0].isRest) {
                const first = slot[0];
                const replaceIndex = loc.kind === 'slot' ? loc.index : loc.afterIndex - 1;
                const cap = measureCapacity(measure);
                const total = measureTotalBeats(measure);
                if (total - first.duration + notes[0].duration > cap + 0.001) {
                    return { ok: false, reason: t('core.slotOverflow') };
                }
                const group = notes.length > 1 ? nextChordGroupId(this.score.measures) : undefined;
                all.splice(replaceIndex, 1, ...normalizeGroup(notes, group));
                this._notify();
                return { ok: true };
            }

            // 已有音符 → 合并进该 slot（单音变和弦 / 和弦追加）
            if (notes.some(n => slot.some(s => s.string === n.string))) {
                return { ok: false, reason: t('core.stringOccupied') };
            }
            const group = slot[0].chordGroup ?? nextChordGroupId(this.score.measures);
            for (const s of slot) s.chordGroup = group;
            const at = loc.kind === 'slot' ? loc.index + slot.length : loc.afterIndex;
            const inserted = normalizeGroup(notes, group, slot[0].duration).map(withoutGroupMeta);
            all.splice(at, 0, ...inserted);
            this._notify();
            return { ok: true };
        }

        // 超出所有内容（空小节隐式全音符休止 / 尾部）
        if (!canAddToMeasure(measure, notes[0].duration)) return { ok: false, reason: t('core.beatFull') };
        const group = notes.length > 1 ? nextChordGroupId(this.score.measures) : undefined;
        all.push(...normalizeGroup(notes, group));
        this._notify();
        return { ok: true };
    },

    /** 原位修改某小节的音符（单音拍整拍替换 / 和弦内单弦替换，保留原拍时值） */
    updateNoteAt(measureIndex: number, noteIndex: number, note: Note): { ok: boolean; reason?: string } {
        const measure = this.score.measures[measureIndex];
        if (!measure) return { ok: false, reason: t('core.measureMissing') };
        const r = applyNoteChange(measure, noteIndex, note);
        if (!r.ok || !r.notes) return { ok: false, reason: r.reason ?? t('core.updateFailed') };
        measure.notes = r.notes;
        this._notify();
        return { ok: true };
    },

    /** 把某小节的整拍（单音/和弦）静音为休止符，保留时值 */
    muteNoteAt(measureIndex: number, noteIndex: number): { ok: boolean; reason?: string } {
        const measure = this.score.measures[measureIndex];
        if (!measure) return { ok: false, reason: t('core.measureMissing') };
        const r = muteNoteGroup(measure, noteIndex);
        if (!r.ok || !r.notes) return { ok: false, reason: r.reason ?? t('core.deleteFailed') };
        measure.notes = r.notes;
        this._notify();
        return { ok: true };
    },

    /** 设置调弦 */
    setTuning(tuning: Tuning): void {
        this.score.tuning = { ...tuning };
        this._notify();
    },

    /** 设置单根弦的调弦 */
    setStringTuning(stringNum: number, noteName: string): void {
        const key = `string${stringNum}` as keyof Tuning;
        this.score.tuning[key] = noteName;
        this._notify();
    },

    /** 设置 BPM */
    setBpm(bpm: number): void {
        this.score.bpm = Math.max(20, Math.min(300, bpm));
        this._notify();
    },

    /** 设置调性 */
    setKey(key: string): void {
        this.score.key = key;
        this._notify();
    },

    /** 设置全局拍号并同步到所有小节 */
    setTimeSignature(sig: string): void {
        this.score.timeSignature = sig;
        const { numerator, denominator } = parseTimeSignature(sig);
        for (const m of this.score.measures) {
            m.timeSignatureNumerator = numerator;
            m.timeSignatureDenominator = denominator;
        }
        this._notify();
    },
};

/**
 * 统一组内时值与 chordGroup，返回副本（不修改入参）。
 * groupId 为 undefined 时清除分组标记（单弦不应带 chordGroup）。
 */
function normalizeGroup(notes: Note[], groupId: number | undefined, duration = notes[0].duration): Note[] {
    return notes.map(n => {
        const copy: Note = { ...n, duration };
        if (groupId === undefined) delete copy.chordGroup;
        else copy.chordGroup = groupId;
        return copy;
    });
}

/** 和弦内新成员不携带组首装饰字段（chordName/arpeggio/strum 只属于原组首） */
function withoutGroupMeta(note: Note): Note {
    const copy = { ...note };
    delete copy.chordName;
    delete copy.arpeggio;
    delete copy.strum;
    return copy;
}
