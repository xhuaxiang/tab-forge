/**
 * AudioEngine - 音频引擎
 * 负责:
 * 1. 播放六线谱 (Web Audio API 合成)
 * 2. 录音已拆到 recorder.ts
 */

import type { TabScore, Note, Tuning, Measure, PlaybackState } from '../../../core/types/index.ts';
import { STANDARD_TUNING } from '../../../core/types/index.ts';
import { KARPLUS_ARTICULATION } from '../../../core/config.ts';
import { resolvePlayDuration } from '../../../core/utils/playbackDuration.ts';
import { canSourceTechnique, isConnectingTarget } from '../../../core/utils/technique.ts';
import { semitonesToRate } from '../../../core/utils/frequency.ts';
import { clampPlaybackRateScale } from '../../../core/utils/karplusTiming.ts';
import { resolveNoteFrequency } from '../../../core/utils/noteFrequency.ts';
import { findLastIndexAtOrBefore } from '../../../core/utils/search.ts';
import { GuitarEngine } from './guitarEngine.ts';
import {
    buildSchedule,
    computeForceRepluck,
    computeTechniqueChainInfo,
    naturalSoundEndMs,
} from './scheduling.ts';

/** 播放回调 */
export interface PlaybackCallbacks {
    onPositionChange?: (measureIndex: number, positionInMeasure: number) => void;
    onStateChange?: (state: PlaybackState) => void;
    onComplete?: () => void;
}

export class AudioEngine {
    private guitar: GuitarEngine = new GuitarEngine();
    private state: PlaybackState = 'idle';
    private startTime: number = 0;
    private bpm: number = 120;
    private tuning: Tuning = { ...STANDARD_TUNING };
    private callbacks: PlaybackCallbacks = {};
    private timerId: ReturnType<typeof setTimeout> | null = null;
    /**
     * 已排期的播放事件与自动停止计时器。
     *
     * stop/pause 必须清掉：旧一轮的 setTimeout 只检查 state，重播时 state 又变回
     * 'playing'，上一轮的幽灵音符会与新的一轮重叠，听感就是节奏完全错乱。
     */
    private eventTimers: Array<ReturnType<typeof setTimeout>> = [];
    /** 播放代次：每次 play/stop/pause 递增，让上一代已排期的回调失效 */
    private runId = 0;
    /** 暂停时已播放的毫秒数；继续时据此跳过已播事件并从原位置计时 */
    private pausedElapsedMs = 0;
    private measures: Measure[] = [];
    /** 记录每个弦上最后一个活跃的 noteId，用于击弦/勾弦/滑弦 */
    private stringNoteMap: Map<number, symbol | null> = new Map();
    /** 该弦上最后一个音能否作为连接基础（palmMute/断音/制音为 false） */
    private stringConnectable: Map<number, boolean> = new Map();

    /** 获取当前状态 */
    getState(): PlaybackState {
        return this.state;
    }

    /** 设置播放参数 */
    setScore(score: TabScore): void {
        this.bpm = score.bpm || 120;
        this.tuning = score.tuning;
        this.measures = score.measures;
    }

    /** 注册回调 */
    setCallbacks(callbacks: PlaybackCallbacks): void {
        this.callbacks = callbacks;
    }

    /**
     * 播放音符 (使用 GuitarEngine，支持技法连接)
     *
     * @param ringSec 该音作为源音需要保持发声的最短时长（秒），
     *                供后续同弦击/勾/滑目标音延续
     * @param forceRepluck 调度层判定该技法目标被静默隔开，必须重新拨弦
     * @param chainPlaybackRateScale 该音作为源音时，后续同弦技法链上最高
     *                目标倍率（≥1）。缓冲区要按它预拉长，否则链上目标把
     *                playbackRate 抬高后缓冲会提前放完、尾部静音。
     */
    private playNote(
        note: Note,
        duration: number,
        volume?: number,
        dynamics?: Note['dynamics'],
        ringSec?: number,
        forceRepluck = false,
        chainPlaybackRateScale = 1,
    ): symbol | null {
        if (!note.string) return null;
        const str = note.string;
        // 频率解析（含泛音换算）与调度层共用 core/utils，避免两套公式漂移
        const frequency = resolveNoteFrequency(this.tuning, note);
        if (!frequency) return null;

        // 奏法对发声时值/音量的修正（记谱时值仍用于技法释放的时机）
        const effectiveDuration = resolvePlayDuration(note, duration);
        // 后续同弦技法目标音复用这段缓冲，源音至少要撑到最后一个目标结束
        const ringDuration = Math.max(effectiveDuration, ringSec ?? 0);
        let effectiveVolume = volume ?? 0.5;
        if (note.palmMute) {
            effectiveVolume *= KARPLUS_ARTICULATION.palmMuteVolumeFactor;
        }
        if (note.deadNote) {
            effectiveVolume *= KARPLUS_ARTICULATION.deadNoteVolumeFactor;
        }
        if (note.harmonic) effectiveVolume *= KARPLUS_ARTICULATION.harmonicVolumeFactor;

        // 获取该弦上当前的活跃音符
        const lastNoteId = this.stringNoteMap.get(str) ?? null;

        // 推弦/揉弦作用于技法音符**自己**：先拨响它，再在它的声音上加调制。
        // 旧实现借用上一个同弦音，前一个音不在同弦或已停止时技法就完全消失；
        // 即便借用成功，响的也是上一个音，与谱面写的音符对不上。
        if ((note.technique === 'bend' || note.technique === 'vibrato')
            && !note.deadNote && !note.harmonic) {
            if (lastNoteId) this.guitar.stopNote(lastNoteId);
            // bendAmount 以全音为单位（1 全音 = 2 个半音）
            const bendSemitones = (note.bendAmount ?? 1) * 2;
            const noteId = this.guitar.playNote({
                frequency,
                duration: ringDuration,
                volume: effectiveVolume,
                string: str,
                mute: false,
                palmMute: !!note.palmMute,
                dynamics,
                fret: note.fret ?? 0,
                // 推弦会把播放速率抬到目标音高的倍率；缓冲区要按时长预拉长，
                // 否则音高上弯的同时时值变短、衰减变快。链上目标可能比本音
                // 推弦更高，取两者最大值。
                playbackRateScale: clampPlaybackRateScale(Math.max(
                    note.technique === 'bend' ? semitonesToRate(bendSemitones) : 1,
                    chainPlaybackRateScale,
                )),
            });
            if (note.technique === 'bend') {
                this.guitar.bendNote(
                    noteId,
                    bendSemitones,
                    effectiveDuration,
                    !!note.bendRelease,
                );
            } else {
                this.guitar.vibrato(
                    noteId,
                    KARPLUS_ARTICULATION.vibratoDepth,
                    KARPLUS_ARTICULATION.vibratoRate,
                    KARPLUS_ARTICULATION.vibratoStartSec,
                    effectiveDuration,
                );
            }
            return this.finishTechniqueNote(
                noteId,
                note,
                effectiveDuration,
                str,
                canSourceTechnique(note),
            );
        }

        // 击弦/勾弦/滑弦：目标音不新建音符、不吃目标音音量，靠前一个同弦音的
        // 技法连接发声。击/勾弦会在目标点叠一次短促激励（复用源缓冲瞬态），
        // 滑弦保持连续音高变化、不叠瞬态。
        // 制音/泛音必须重新发声；palmMute/断音/制音的源音衰减包络不适合复用。
        // 调度层判定被静默隔开（forceRepluck）时同样回落到重新拨弦。
        // 注意：复用模型下目标音的调度音量/力度不生效，增益只来自源音的 baseVolume × 技法系数。
        if (lastNoteId && isConnectingTarget(note) && !forceRepluck
            && this.stringConnectable.get(str) === true
            && this.guitar.isNoteActive(lastNoteId)) {
            // 目标音自己带 palmMute/断音时会把复用中的缓冲压短，之后不能再连接
            const connectableAfter = canSourceTechnique(note);
            switch (note.technique) {
                case 'hammerOn':
                    this.guitar.hammerOn(frequency, lastNoteId);
                    return this.finishTechniqueNote(
                        lastNoteId, note, effectiveDuration, str, connectableAfter,
                    );
                case 'pullOff':
                    this.guitar.pullOff(frequency, lastNoteId);
                    return this.finishTechniqueNote(
                        lastNoteId, note, effectiveDuration, str, connectableAfter,
                    );
                case 'slide':
                    this.guitar.slideTo(
                        frequency,
                        Math.min(
                            KARPLUS_ARTICULATION.slideSec,
                            Math.max(KARPLUS_ARTICULATION.slideMinSec, effectiveDuration),
                        ),
                        lastNoteId,
                    );
                    return this.finishTechniqueNote(
                        lastNoteId, note, effectiveDuration, str, connectableAfter,
                    );
            }
        }

        // 普通拨弦（或技法但无前一个活跃音符）
        // 先停止同弦上一个活跃音符，避免与旧音叠加
        if (lastNoteId) {
            this.guitar.stopNote(lastNoteId);
        }
        const noteId = this.guitar.playNote({
            frequency,
            duration: ringDuration,
            volume: effectiveVolume,
            string: str,
            mute: !!note.deadNote,
            palmMute: !!note.palmMute,
            dynamics,
            fret: note.fret ?? 0,
            // 后续同弦技法目标复用这段缓冲，按链上最高倍率预拉长
            playbackRateScale: clampPlaybackRateScale(chainPlaybackRateScale),
        });
        this.stringNoteMap.set(str, noteId);
        this.stringConnectable.set(str, canSourceTechnique(note));
        return noteId;
    }

    /**
     * 技法音符的奏法收尾。
     * 击/勾/滑复用前一个同弦音；推/揉弦作用于自身新拨响的音。
     * 闷音/断音的时值与音色修正落到当前正在发声的音符上，避免被技法分支静默吞掉。
     *
     * `connectable` 表示当前发声的音符还能不能继续连接下一个技法：
     * 目标音自己带 palmMute/断音时，会把复用中的缓冲压短，后续也得重拨。
     */
    private finishTechniqueNote(
        noteId: symbol,
        note: Note,
        durationSec: number,
        str: number,
        connectable: boolean,
    ): symbol {
        this.stringNoteMap.set(str, noteId);
        this.stringConnectable.set(str, connectable);
        if (note.palmMute || note.staccato) {
            this.guitar.dampNote(
                noteId,
                durationSec,
                note.palmMute ? KARPLUS_ARTICULATION.palmMuteVolumeFactor : 1,
                !!note.palmMute,
            );
        }
        return noteId;
    }

    /** 开始播放 */
    async play(score?: TabScore): Promise<void> {
        if (score) {
            this.setScore(score);
        }

        if (this.state === 'playing') return;

        // 暂停后继续：保留已播放位置，只补排剩余事件；否则从头开始
        const resumeFrom = this.state === 'paused' ? this.pausedElapsedMs : 0;

        // 停掉上一代残留的排期：stop 后立刻重播时，旧 setTimeout 不能再发声
        this.clearEventTimers();
        const runId = ++this.runId;

        this.guitar.init();

        // 清空弦记录
        this.stringNoteMap.clear();
        this.stringConnectable.clear();

        // 构建播放调度（纯函数层：时值→秒、扫弦/琶音、音量补偿、空小节兜底）
        const { events, totalDurationMs, silenceSpansMs, measureStarts } = buildSchedule(this.measures, this.bpm);
        // 反复会让同一个小节出现多次，位置回调按「演奏起点」回查源小节号
        const measureStartMs = measureStarts.map((s) => s.startMs);
        // 源音要撑到后续同弦技法目标音的结尾，否则击/勾/滑只剩一点残余。
        // 休止/空小节会打断连接，避免把源音拉过整段静默。
        // 同一次扫描还给出链上最高播放倍率：目标音把 playbackRate 抬到
        // 自身音高/源音频率，缓冲必须预先拉长，否则会在实时时值前放完。
        const { ring: ringSecs, rateScales } = computeTechniqueChainInfo(
            events,
            silenceSpansMs,
            note => resolveNoteFrequency(this.tuning, note),
        );
        // 短静默内源音缓冲区可能还没过期，必须显式要求目标重拨
        const forceReplucks = computeForceRepluck(events, silenceSpansMs);

        // 自然收尾点：末音可能晚于谱面结束（琶音偏移/letRing/技法链延音），
        // 不能按 totalDurationMs 硬切。之后再用长淡出释放残余与共享混响。
        // 频率解析与播放层共用，保证「不会发声的事件」不拖长收尾。
        const soundEndMs = naturalSoundEndMs(
            events,
            ringSecs,
            totalDurationMs,
            note => resolveNoteFrequency(this.tuning, note),
        );
        const endFadeMs = KARPLUS_ARTICULATION.naturalEndFadeSec * 1000;
        // 续播点若已落在自然尾音/淡出区间，从续播时刻重新起一段完整淡出；
        // 否则 completion 仍固定在原 finish 点，淡出可能只剩几十毫秒。
        const fadeStartMs = Math.max(soundEndMs, resumeFrom);
        const finishMs = fadeStartMs + endFadeMs;

        const remainingMs = Math.max(0, finishMs - resumeFrom);
        if (remainingMs === 0) {
            // 暂停点已经在曲尾：直接收尾，不要先报 playing 再立刻 stopped
            this.stop();
            this.callbacks.onComplete?.();
            return;
        }

        this.state = 'playing';
        this.callbacks.onStateChange?.('playing');

        // 调度播放所有音符；代次校验同时挡住 stop/pause 后残留的旧回调。
        // 从暂停继续时，已经播过的偏移直接跳过。
        events.forEach((item, index) => {
            if (item.delayMs < resumeFrom) return;
            this.eventTimers.push(setTimeout(() => {
                if (this.runId !== runId || this.state !== 'playing') return;
                this.playNote(
                    item.note,
                    item.duration,
                    item.volume,
                    item.dynamics,
                    ringSecs[index],
                    forceReplucks[index],
                    rateScales[index],
                );
            }, item.delayMs - resumeFrom));
        });

        // 自然收尾：在最后一批音的实际发声终点开始长淡出。末音本身已按自己的
        // 包络衰减，这里主要收掉共享混响的尾音；不能等到 finishMs 才停，否则
        // 混响又被 stop() 的短淡出硬切。
        this.eventTimers.push(setTimeout(() => {
            if (this.runId !== runId || this.state !== 'playing') return;
            this.guitar.stopAll(KARPLUS_ARTICULATION.naturalEndFadeSec);
        }, Math.max(0, fadeStartMs - resumeFrom)));

        // 续播时把起点往回拨，位置回调仍按整曲绝对时间计算
        this.startTime = performance.now() - resumeFrom;

        // 轮询位置回调
        const updatePosition = () => {
            if (this.runId !== runId || this.state !== 'playing') return;
            const elapsed = performance.now() - this.startTime;
            const position = findLastIndexAtOrBefore(measureStartMs, elapsed);
            this.callbacks.onPositionChange?.(measureStarts[position]?.measureIndex ?? 0, 0);

            // 完成点包含自然收尾淡出，等尾音走完再报结束
            if (elapsed >= finishMs) {
                this.stop();
                this.callbacks.onComplete?.();
                return;
            }
            this.timerId = setTimeout(updatePosition, 50);
        };
        this.timerId = setTimeout(updatePosition, 100);

        // 定时自动停止（旧一轮的计时器不能掐断新一轮，代次校验 + stop 清空）
        this.eventTimers.push(setTimeout(() => {
            if (this.runId !== runId || this.state !== 'playing') return;
            this.stop();
            this.callbacks.onComplete?.();
        }, remainingMs + 200));
    }

    /** 清掉所有已排期的播放事件/自动停止计时器 */
    private clearEventTimers(): void {
        for (const id of this.eventTimers) clearTimeout(id);
        this.eventTimers = [];
    }

    /** 停止播放 */
    stop(): void {
        this.runId++;
        this.clearEventTimers();
        this.pausedElapsedMs = 0;
        this.state = 'stopped';
        this.guitar.stopAll();
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        this.callbacks.onStateChange?.('stopped');
        this.callbacks.onPositionChange?.(0, 0);
    }

    /** 暂停：停掉已排期事件并记录当前位置；再次 play 从该位置继续 */
    pause(): void {
        if (this.state !== 'playing') return;
        this.pausedElapsedMs = Math.max(0, performance.now() - this.startTime);
        this.runId++;
        this.clearEventTimers();
        this.state = 'paused';
        this.guitar.stopAll();
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        this.callbacks.onStateChange?.('paused');
    }

    /** 释放资源 */
    dispose(): void {
        this.stop();
        this.guitar.dispose();
    }
}

/** 全局单例 */
export const currentAudioEngine = new AudioEngine();
