/**
 * scoreAdapter — TabScore → alphaTab Score 映射（纯函数，无 DOM / audio）
 *
 * 把应用内存模型（TabScore）转成 alphaTab 的 model.Score，
 * 供 SoundFont 播放（alphaTabPlayer）以及将来可能的渲染 / 导出复用。
 * 本文件是独立适配层，不触碰任何功能块。
 *
 * 只做「按结构 1:1 映射」；技法/延音那类需要跨槽回看的二次修改在
 * techniqueAdapter.ts（本文件在结尾把 flatten 列表交给它）。
 */

import * as alphaTab from '@coderline/alphatab';
import type { TabScore, Measure } from '../../core/types/index.ts';
import { forEachSlot, createEmptyMeasure } from '../../core/utils/measureUtils.ts';
import {
    noteNameToMidi,
    appDurationToAlpha,
    appStringToAlphaString,
    appHarmonicToAlpha,
    deltaFretToHarmonicValue,
} from '../../core/utils/scoreMapping.ts';
import {
    STRUM_INTERVAL_MS,
    ARPEGGIO_INTERVAL_MS,
    ALPHATAB_DEFAULT_VOLUME,
    ALPHATAB_DEFAULT_BALANCE,
    DEFAULT_TRACK_NAME,
    DEFAULT_TRACK_NAME_SHORT,
    DEFAULT_HARMONIC_FRET,
    REPEAT_MAX_COUNT,
    REPEAT_MAX_ENDING,
} from '../../core/config.ts';
import { applyTechniques, type FlatEntry } from './techniqueAdapter.ts';

/**
 * 把 TabScore 转换为 alphaTab Score。
 *
 * 结构：Score → 1 Track → 1 Staff（6 弦）→ 每小节一个 MasterBar + Bar + Voice，
 * 每个拍位（chordGroup 分组）一个 Beat，每音符一个 Note。
 */
export function tabScoreToAlphaTabScore(score: TabScore): alphaTab.model.Score {
    const at = alphaTab;
    const s = new at.model.Score();
    s.title = score.title ?? '';
    s.artist = score.artist ?? '';
    if (score.remarks) s.notices = score.remarks;

    // 空谱兜底：至少生成一个小节，避免 alphaTab 渲染/MIDI 对空谱（0 bar / 0 track）报错
    // （渲染器对空谱会走空状态提示而不调用本函数，这里兜底给播放等其他路径）
    // 拍号跟随乐谱自身的 timeSignature，不要在这里另写 4/4
    const measures: Measure[] = score.measures.length > 0
        ? score.measures
        : [createEmptyMeasure(0, score.timeSignature)];

    // 先加入所有 MasterBar（Staff.addBar 按 bars.length-1 关联同序 masterBar）
    for (const m of measures) {
        const mb = new at.model.MasterBar();
        mb.timeSignatureNumerator = m.timeSignatureNumerator;
        mb.timeSignatureDenominator = m.timeSignatureDenominator;

        // 反复记号：|: 在左端，:| 在右端；跳跃号用 alternateEndings 位掩码，
        // 第 N 遍 = 第 N-1 位（alphaTab 渲染 1./2. 标线，MIDI 生成与 GP 导出同源）
        if (m.repeatStart) mb.isRepeatStart = true;
        // 与 alphaTab 的 MasterBar.isRepeatEnd 一致：repeatCount > 0 即反复结束
        if (m.repeatCount !== undefined && m.repeatCount > 0) {
            mb.repeatCount = Math.min(Math.floor(m.repeatCount), REPEAT_MAX_COUNT);
        }
        if (m.repeatEnding !== undefined) {
            // 与 repeat.ts / scoreStore 同一口径：1..REPEAT_MAX_ENDING 有效，超出忽略
            const ending = Math.floor(m.repeatEnding);
            if (ending >= 1 && ending <= REPEAT_MAX_ENDING) {
                mb.alternateEndings = 1 << (ending - 1);
            }
        }

        s.addMasterBar(mb);
    }
    if (s.masterBars.length > 0) {
        // reference=2 → 缩放系数 1.0，value 即 BPM
        s.masterBars[0].tempoAutomations.push(
            at.model.Automation.buildTempoAutomation(false, 0, score.bpm, 2),
        );
    }

    const track = new at.model.Track();
    track.name = score.title || DEFAULT_TRACK_NAME;
    track.shortName = score.title ? score.title.slice(0, 2) : DEFAULT_TRACK_NAME_SHORT;
    const playback = new at.model.PlaybackInformation();
    playback.program = 25; // General MIDI: Acoustic Steel Guitar
    playback.primaryChannel = 0;
    playback.secondaryChannel = 1;
    playback.volume = ALPHATAB_DEFAULT_VOLUME;
    playback.balance = ALPHATAB_DEFAULT_BALANCE;
    track.playbackInfo = playback;

    const staff = new at.model.Staff();
    staff.stringTuning = new at.model.Tuning(undefined, [
        noteNameToMidi(score.tuning.string1),
        noteNameToMidi(score.tuning.string2),
        noteNameToMidi(score.tuning.string3),
        noteNameToMidi(score.tuning.string4),
        noteNameToMidi(score.tuning.string5),
        noteNameToMidi(score.tuning.string6),
    ], false);

    const flat: FlatEntry[] = [];

    for (const measure of measures) {
        const bar = new at.model.Bar();
        const voice = new at.model.Voice();
        let beatCount = 0;

        forEachSlot(measure, (slotNotes) => {
            const first = slotNotes[0];
            const beat = new at.model.Beat();
            beat.duration = appDurationToAlpha(first.duration);

            // 休止符：Beat 不加任何 Note（Beat.isRest 由 notes.length 推导）
            if (slotNotes.length === 1 && first.isRest) {
                voice.addBeat(beat);
                beatCount++;
                return;
            }

            // 力度：设在 Beat 上（addNote 会把它带给组内每个音符）。
            // 注意必须在 addNote 之前设——写完之后再改 note.dynamics 会被 alphaTab 的
            // finish() 按 Beat 的力度重置回默认，等于白设。
            if (first.dynamics === 'accent') beat.dynamics = at.model.DynamicValue.FF;
            else if (first.dynamics === 'soft') beat.dynamics = at.model.DynamicValue.P;

            // 扫弦/琶音方向 → BrushType（方向映射见实现说明；琶音与直觉相反，需听感验证）
            if (first.strum === 'down') beat.brushType = at.model.BrushType.BrushDown;
            else if (first.strum === 'up') beat.brushType = at.model.BrushType.BrushUp;
            else if (first.arpeggio === 'up') beat.brushType = at.model.BrushType.ArpeggioDown;
            else if (first.arpeggio === 'down') beat.brushType = at.model.BrushType.ArpeggioUp;

            if (beat.brushType !== at.model.BrushType.None) {
                const isArpeggio = beat.brushType === at.model.BrushType.ArpeggioUp
                    || beat.brushType === at.model.BrushType.ArpeggioDown;
                const ms = isArpeggio ? ARPEGGIO_INTERVAL_MS : STRUM_INTERVAL_MS;
                // MIDI 每四分音符 960 tick；(960*bpm/60000) = tick/ms
                beat.brushDuration = Math.max(
                    1,
                    Math.round((slotNotes.length - 1) * ms * (960 * score.bpm / 60000)),
                );
            }

            for (const n of slotNotes) {
                if (n.isRest || n.string === undefined) continue;
                const a = new at.model.Note();
                a.string = appStringToAlphaString(n.string);
                a.fret = n.fret ?? 0;

                // 奏法开关：音符级标记，beat 级聚合（isPalmMute/isLetRing）由 Beat.finish() 完成
                if (n.palmMute) a.isPalmMute = true;
                if (n.deadNote) a.isDead = true;
                if (n.letRing) a.isLetRing = true;
                if (n.staccato) a.isStaccato = true;

                // 泛音：natural 的节点就是 fret；artificial/pinch 用触弦点（品位差）
                if (n.harmonic) {
                    a.harmonicType = appHarmonicToAlpha(n.harmonic);
                    const deltaFret = n.harmonic === 'natural'
                        ? (n.fret ?? 0)
                        : (n.harmonicFret ?? DEFAULT_HARMONIC_FRET);
                    a.harmonicValue = deltaFretToHarmonicValue(deltaFret);
                }

                beat.addNote(a);
                // 力度必须在 addNote 之后设：addNote 会用 beat.dynamics 覆盖 note.dynamics
                flat.push({ appNote: n, alphaNote: a, alphaString: a.string });
            }

            voice.addBeat(beat);
            beatCount++;
        });

        // 空小节：放一个全音符休止 Beat，播放时由 alphaTab 补齐整小节
        if (beatCount === 0) {
            const restBeat = new at.model.Beat();
            restBeat.duration = at.model.Duration.Whole;
            voice.addBeat(restBeat);
        }

        bar.addVoice(voice);
        staff.addBar(bar);
    }

    track.addStaff(staff);
    s.addTrack(track);

    // 技法/延音后处理：需要在播放顺序里跨槽回看同弦前一个音符（见 techniqueAdapter.ts）
    applyTechniques(flat);

    s.finish(new at.Settings());
    return s;
}
