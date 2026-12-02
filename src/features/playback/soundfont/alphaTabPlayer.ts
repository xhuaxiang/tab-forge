/**
 * alphaTabPlayer — SoundFont 播放封装（懒加载单例）
 *
 * 实现与 AudioEngine 相同的 PlaybackCallbacks 契约，
 * 供 eventHandlers 在「SoundFont」引擎下直接替换使用。
 *
 * 设计要点：
 * - 顶层不 import '@coderline/alphatab'（只在首次 play 时动态加载），
 *   避免弹窗无谓加载渲染/合成大包。
 * - 直接走 alphaTab 主线程合成器（AlphaSynth + MidiFileGenerator），
 *   不创建渲染 worker / audio worklet / DOM 容器。
 * - 适配层独立在 scoreAdapter.ts，本文件只做播放生命周期。
 */

import type { PlaybackCallbacks, PlaybackState } from '../karplus/index.ts';
import type { TabScore } from '../../../core/types/index.ts';
import { t } from '../../../core/i18n/index.ts';
import { tabScoreToAlphaTabScore } from '../../alphaTab/scoreAdapter.ts';
import { findLastIndexAtOrBefore } from '../../../core/utils/search.ts';
import { createAlphaTabWorkletOutput } from './alphaTabOutput.ts';
import soundfontUrl from '@coderline/alphatab/soundfont/sonivox.sf3?url';

/** 我们用到的 AlphaSynth 子集 */
interface AlphaSynthHandle {
    play(): void;
    pause(): void;
    stop(): void;
    destroy(): void;
    loadSoundFont(data: Uint8Array, append: boolean): void;
    loadMidiFile(midi: unknown): void;
    isReadyForPlayback: boolean;
    stateChanged: { on(handler: (e: { state: number; stopped: boolean }) => void): void };
    positionChanged: { on(handler: (e: { currentTick: number }) => void): void };
    finished: { on(handler: () => void): void };
}

type AlphaTabModule = typeof import('@coderline/alphatab');

class AlphaTabPlayer {
    private mod: AlphaTabModule | null = null;
    private synth: AlphaSynthHandle | null = null;
    private callbacks: PlaybackCallbacks = {};
    private state: PlaybackState = 'idle';
    /** 每次实际演奏（含反复）的小节起始 tick */
    private measureStarts: number[] = [];
    /** 与 measureStarts 一一对应的源乐谱小节下标（反复时同一小节出现多次） */
    private measureOrder: number[] = [];
    private lastMeasure = -1;
    private initializing: Promise<void> | null = null;
    private broken = false;

    setCallbacks(callbacks: PlaybackCallbacks): void {
        this.callbacks = callbacks;
    }

    /** 当前播放状态（供切引擎时判断是否需要先停掉本引擎） */
    getState(): PlaybackState {
        return this.state;
    }

    async play(score: TabScore): Promise<void> {
        if (this.broken) throw new Error(t('playback.error.playerUnavailable'));
        // 暂停中再次播放 = 继续；绝不能重新 loadMidiFile，否则会从曲首重播
        if (this.state === 'paused') {
            this.resume();
            return;
        }
        if (this.state === 'playing') return;

        await this.ensureInitialized();
        if (!this.synth || !this.mod) throw new Error(t('playback.error.playerNotInitialized'));

        const mod = this.mod;
        const atScore = tabScoreToAlphaTabScore(score);
        const midi = new mod.midi.MidiFile();
        const generator = new mod.midi.MidiFileGenerator(
            atScore,
            null,
            new mod.midi.AlphaSynthMidiFileHandler(midi),
        );
        generator.generate();

        // 每遍实际演奏的小节起始 tick + 源小节号，用于 currentTick → 小节号。
        // 反复会让同一个小节出现多次，不能直接用演奏序号当小节号。
        this.measureStarts = generator.tickLookup.masterBars.map((mb) => mb.start);
        this.measureOrder = generator.tickLookup.masterBars.map((mb) => mb.masterBar.index);
        this.lastMeasure = -1;

        this.synth.loadMidiFile(midi);
        await this.waitReady();
        this.synth.play();
    }

    stop(): void {
        if (this.synth) this.synth.stop();
        this.state = 'stopped';
        this.lastMeasure = -1;
        this.callbacks.onPositionChange?.(0, 0);
    }

    pause(): void {
        this.synth?.pause();
    }

    /** 从暂停位置继续（不重新加载 MIDI） */
    private resume(): void {
        if (this.state !== 'paused' || !this.synth) return;
        this.synth.play();
    }

    dispose(): void {
        this.synth?.destroy();
        this.synth = null;
        this.mod = null;
        this.state = 'idle';
        this.measureStarts = [];
        this.measureOrder = [];
    }

    private async ensureInitialized(): Promise<void> {
        if (this.synth) return;
        if (this.initializing) {
            await this.initializing;
            return;
        }
        this.initializing = this.init();
        try {
            await this.initializing;
        } catch (e) {
            this.broken = true;
            this.synth = null;
            this.mod = null;
            throw e;
        } finally {
            this.initializing = null;
        }
    }

    private async init(): Promise<void> {
        const mod = await import('@coderline/alphatab');
        this.mod = mod;

        const output = createAlphaTabWorkletOutput(mod);
        const synth = new mod.synth.AlphaSynth(output, 100) as unknown as AlphaSynthHandle;

        synth.stateChanged.on((e) => {
            const playing = mod.synth.PlayerState.Playing;
            const paused = mod.synth.PlayerState.Paused;
            if (e.state === playing) {
                this.emitState('playing');
            } else if (e.state === paused) {
                this.emitState(e.stopped ? 'stopped' : 'paused');
            }
        });
        synth.positionChanged.on((e) => {
            const index = this.measureIndexAt(e.currentTick);
            if (index !== this.lastMeasure) {
                this.lastMeasure = index;
                this.callbacks.onPositionChange?.(index, 0);
            }
        });
        synth.finished.on(() => {
            this.emitState('stopped');
            this.callbacks.onComplete?.();
        });

        const res = await fetch(soundfontUrl);
        if (!res.ok) throw new Error(t('playback.error.soundfontLoadFailed', { status: res.status }));
        const data = new Uint8Array(await res.arrayBuffer());
        synth.loadSoundFont(data, false);

        this.synth = synth;
    }

    private emitState(state: PlaybackState): void {
        this.state = state;
        this.callbacks.onStateChange?.(state);
    }

    /** currentTick → 源乐谱小节号（按演奏起点二分，再回查源下标） */
    private measureIndexAt(tick: number): number {
        const position = findLastIndexAtOrBefore(this.measureStarts, tick);
        return this.measureOrder[position] ?? 0;
    }

    /** 等待合成器就绪（SoundFont + Midi 加载 + 缓冲建立），避免 play() 空转 */
    private waitReady(): Promise<void> {
        const synth = this.synth;
        if (!synth || synth.isReadyForPlayback) return Promise.resolve();
        return new Promise((resolve) => {
            const started = performance.now();
            const timer = setInterval(() => {
                if (synth.isReadyForPlayback || performance.now() - started > 3000) {
                    clearInterval(timer);
                    resolve();
                }
            }, 25);
        });
    }
}

export const alphaTabPlayer = new AlphaTabPlayer();
