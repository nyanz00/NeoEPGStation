import { EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, Input, MATROSKA, MP4, Mp4OutputFormat, NullTarget, Output, UrlSource } from 'mediabunny';

function update(buffer: SourceBuffer, signal: AbortSignal, operation: () => void): Promise<void> {
    signal.throwIfAborted();
    return new Promise(resolve => {
        const finish = (): void => {
            signal.removeEventListener('abort', finish);
            buffer.removeEventListener('updateend', finish);
            resolve();
        };
        operation();
        signal.addEventListener('abort', finish);
        buffer.addEventListener('updateend', finish);
    });
}

// Keep original timestamps so the player, comments and captions share one timeline.
export async function streamRecording(
    media: MediaSource,
    element: HTMLVideoElement,
    url: string,
    index: number,
    position: number,
    signal: AbortSignal,
    fail: (error: unknown) => void,
): Promise<void> {
    signal.throwIfAborted();
    const input = new Input({
        formats: [MP4, MATROSKA],
        source: new UrlSource(url, { maxCacheSize: 32 * 1024 * 1024, getRetryDelay: n => (n < 2 ? 0.5 : null), handleUnhandledError: fail }),
    });
    signal.addEventListener('abort', () => input.dispose(), { once: true });
    const video = await input.getPrimaryVideoTrack();
    const audio = (await input.getAudioTracks())[index];
    if (!video || !audio) throw new Error('Recording track unavailable');
    const [vc, ac, videoConfig, audioConfig] = await Promise.all([video.getCodec(), audio.getCodec(), video.getDecoderConfig(), audio.getDecoderConfig()]);
    if (!vc || !ac || !videoConfig || !audioConfig) throw new Error('Unsupported recording codec');
    const mime = 'video/mp4; codecs="' + videoConfig.codec + ',' + audioConfig.codec + '"';
    if (!MediaSource.isTypeSupported(mime)) throw new Error('Unsupported MSE format: ' + mime);
    const duration = await video.getDurationFromMetadata();
    if (duration === null || !Number.isFinite(duration) || duration <= 0) throw new Error('Recording duration unavailable');
    signal.throwIfAborted();
    media.duration = duration;
    const buffer = media.addSourceBuffer(mime);
    buffer.addEventListener('error', () => fail(new Error('Recording fragment rejected')), { signal });
    const videos = new EncodedPacketSink(video);
    const audios = new EncodedPacketSink(audio);
    let generation = 0;
    let bufferedGeneration = 0;
    let pending = Promise.resolve();

    const pump = async (time: number, id: number): Promise<void> => {
        const stale = () => signal.aborted || generation !== id;
        if (stale()) return;
        if (buffer.buffered.length) {
            await update(buffer, signal, () => buffer.remove(0, Infinity));
            if (stale()) return;
        }
        if (media.readyState === 'open') buffer.abort();
        bufferedGeneration = id;
        const key = (await videos.getKeyPacket(time)) ?? (await videos.getFirstPacket());
        if (!key) throw new Error('Missing video keyframe');
        const first = (await audios.getPacket(key.timestamp)) ?? (await audios.getFirstPacket());
        if (!first) throw new Error('Missing audio packet');
        if (stale()) return;

        const boxes: Uint8Array[] = [];
        const collect = (box: Uint8Array) => boxes.push(box);
        const output = new Output({
            target: new NullTarget(),
            format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1, onFtyp: collect, onMoov: collect, onMoof: collect, onMdat: collect }),
        });
        const picture = new EncodedVideoPacketSource(vc);
        const sound = new EncodedAudioPacketSource(ac);
        output.addVideoTrack(picture);
        output.addAudioTrack(sound);
        const videoPackets = videos.packets(key);
        const audioPackets = audios.packets(first);
        const flush = async (): Promise<void> => {
            for (const box of boxes) {
                if (stale()) return;
                await update(buffer, signal, () => buffer.appendBuffer(box as Uint8Array<ArrayBuffer>));
            }
            boxes.length = 0;
        };
        try {
            await output.start();
            let v = await videoPackets.next();
            let a = await audioPackets.next();
            let videoMeta = true;
            let audioMeta = true;
            while (!v.done || !a.done) {
                if (stale()) return;
                if (!v.done && (a.done || v.value.timestamp <= a.value.timestamp)) {
                    await picture.add(v.value, videoMeta ? { decoderConfig: videoConfig } : undefined);
                    videoMeta = false;
                    v = await videoPackets.next();
                } else if (!a.done) {
                    await sound.add(a.value, audioMeta ? { decoderConfig: audioConfig } : undefined);
                    audioMeta = false;
                    a = await audioPackets.next();
                }
                if (!boxes.length) continue;
                await flush();
                if (stale()) return;
                const ranges = buffer.buffered;
                if (!ranges.length) continue;
                if (ranges.start(0) < element.currentTime - 30) {
                    await update(buffer, signal, () => buffer.remove(0, element.currentTime - 15));
                }
                while (!stale() && ranges.end(ranges.length - 1) > element.currentTime + 20) {
                    await new Promise(resolve => setTimeout(resolve, 200));
                }
            }
            if (stale()) return;
            await output.finalize();
            await flush();
            if (!stale()) media.endOfStream();
        } finally {
            await Promise.allSettled([videoPackets.return(), audioPackets.return()]);
            if (output.state === 'started') await output.cancel();
        }
    };

    // Serialize seeks so a superseded reader cannot append to the next segment.
    const start = (time: number): void => {
        const id = ++generation;
        pending = pending
            .then(() => pump(time, id))
            .catch(error => {
                if (generation === id && !signal.aborted) fail(error);
            });
    };
    let restoring = true;
    element.addEventListener(
        'seeking',
        () => {
            const time = element.currentTime;
            const initial = restoring && Math.abs(time - position) < 0.05;
            restoring = false;
            if (initial) return;
            // A queued seek will discard the old ranges even if the user seeks back immediately.
            if (bufferedGeneration === generation) {
                const ranges = buffer.buffered;
                for (let i = 0; i < ranges.length; i++) {
                    if (ranges.start(i) <= time && time < ranges.end(i)) return;
                }
            }
            start(time);
        },
        { signal },
    );
    start(position);
}
